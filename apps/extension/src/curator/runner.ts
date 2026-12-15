import {
  addUsage,
  canonicalizeUrl,
  coarsePrefilterCandidates,
  rerankCandidatesVisually,
  searchWebCandidatesWithGemini,
  selectOldGemsForResurface,
  ZERO_USAGE,
  type AssetItem,
  type CuratorCandidate,
  type CuratorFeedback,
  type RawFeedEntry,
  type TokenUsage,
  type VisualRerankItem,
} from '@taste-agent/core';
import { kickBookmarkQueue, syncCuratorBadgeMessage } from '../messages';
import {
  db,
  ensureDefaultCuratorSources,
  getCuratorSchedule,
  getModelSettings,
  getSeenCuratorUrls,
  markCuratorUrlsSeen,
  recordTokenUsage,
  saveCuratorSchedule,
  type QueueItem,
} from '../storage/db';
import { fetchAndCompressPreview, fetchCuratorSource, fetchOgImageFromPage, type CompressedPreview } from './feeds';

export interface CuratorProgress {
  stage: 'fetching' | 'prefiltering' | 'imaging' | 'reranking' | 'saving' | 'done';
  message: string;
}

export interface CuratorRunOutput {
  runId: string;
  fetchedSources: number;
  failedSources: number;
  webSearchCount: number;
  webSearchNote?: string;
  rawCount: number;
  prefilteredCount: number;
  pickedCount: number;
  resurfacedCount: number;
  emptyNotice?: string;
  usage: TokenUsage;
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/**
 * Executes the full local-first 2-stage Curator funnel:
 *   Stage 1 (0 vision tokens): Fetch enabled public design sources -> deduplicate -> coarse filter to <= 12
 *   Stage 2 (low-cost Flash): Compress previews to <= 512px WebP -> single batched VLM rerank -> Top 6-8 + 1-2 resurfaced local gems
 */
export async function runCuratorDiscovery(input: {
  mode?: 'capsule' | 'scene';
  capsuleId?: string;
  capsuleIds?: string[];
  sceneQuery?: string;
  includeResurface?: boolean;
  enableWebSearch?: boolean;
  maxPick?: number;
  onProgress?: (p: CuratorProgress) => void;
  signal?: AbortSignal;
}): Promise<CuratorRunOutput> {
  const settings = await getModelSettings();
  if (!settings.parse.apiKey.trim()) {
    throw new Error('请先在「设置」中配置第一层解析模型 API Key（或启用试用码），再运行 Discover。');
  }

  const allSources = await ensureDefaultCuratorSources();
  const enabledSources = allSources.filter((s) => s.enabled);
  const enableWebSearch = input.enableWebSearch ?? true;
  if (enabledSources.length === 0 && !enableWebSearch) {
    throw new Error('请至少启用一个公开设计信源或开启「联网搜索全网」。');
  }

  const [assets, capsules, feedback, seenUrls] = await Promise.all([
    db.assets.toArray(),
    db.capsules.toArray(),
    db.curatorFeedback.orderBy('createdAt').reverse().toArray(),
    getSeenCuratorUrls(),
  ]);

  const requestedIds = input.capsuleIds?.length
    ? input.capsuleIds
    : input.capsuleId
      ? [input.capsuleId]
      : [];
  const selectedCapsules = requestedIds
    .map((id) => capsules.find((c) => c.id === id))
    .filter((c): c is NonNullable<typeof c> => Boolean(c));
  const primaryCapsule = selectedCapsules[0];
  const trimmedQuery = input.sceneQuery?.trim() || undefined;
  const effectiveMode: 'capsule' | 'scene' = input.mode ?? (trimmedQuery ? 'scene' : 'capsule');
  const includeResurface = input.includeResurface ?? !trimmedQuery;
  const runId = `curate_${Date.now()}`;
  const now = new Date().toISOString();

  // Stage 1: Fetch public RSS sources + optional Gemini live Google Search concurrently
  input.onProgress?.({
    stage: 'fetching',
    message: enableWebSearch
      ? `正在联网搜索全网并拉取 ${enabledSources.length} 个数字设计公开源...`
      : `正在从 ${enabledSources.length} 个数字设计公开源拉取最新作品...`,
  });

  const rawEntries: RawFeedEntry[] = [];
  let fetchedSources = 0;
  let failedSources = 0;
  let webSearchCount = 0;
  let webSearchNote: string | undefined;
  let totalUsage: TokenUsage = ZERO_USAGE;

  const [sourceResults, webResult] = await Promise.all([
    Promise.allSettled(
      enabledSources.map(async (source) => {
        const entries = await fetchCuratorSource(source, input.signal);
        return { source, entries };
      })
    ),
    enableWebSearch
      ? searchWebCandidatesWithGemini({
          config: settings.parse,
          capsules: selectedCapsules,
          allCapsules: capsules,
          sceneQuery: trimmedQuery,
          recentDislikes: feedback,
          limit: 10,
          signal: input.signal,
        })
      : Promise.resolve({ entries: [], usage: ZERO_USAGE, supported: false, error: undefined as string | undefined }),
  ]);

  if (webResult.entries.length > 0) {
    webSearchCount = webResult.entries.length;
    rawEntries.push(...webResult.entries);
    totalUsage = addUsage(totalUsage, webResult.usage);
  } else if (enableWebSearch && webResult.error) {
    webSearchNote = webResult.error;
  }

  for (let i = 0; i < sourceResults.length; i++) {
    const source = enabledSources[i];
    const r = sourceResults[i];
    if (r.status === 'fulfilled') {
      fetchedSources++;
      rawEntries.push(...r.value.entries);
      await db.curatorSources.update(source.id, { lastFetchedAt: now, lastError: undefined });
    } else {
      failedSources++;
      const errMsg = r.reason instanceof Error ? r.reason.message : String(r.reason);
      await db.curatorSources.update(source.id, { lastError: errMsg.slice(0, 140) });
    }
  }

  // Stage 1b: Zero-token coarse prefilter & 14-day seen-URL dedupe
  input.onProgress?.({
    stage: 'prefiltering',
    message: `已拉取 ${rawEntries.length} 条候选，正在 14 天防重与初筛（0 视觉 Token）...`,
  });

  const existingUrls = new Set(assets.map((a) => a.canonicalUrl));
  const prefiltered = coarsePrefilterCandidates({
    entries: rawEntries,
    existingUrls,
    seenUrls,
    feedback,
    capsules: selectedCapsules,
    sceneQuery: trimmedQuery,
    limit: 12,
    maxPerSource: 4,
  });

  // Zero-waste guardrail: if no fresh unseen candidates remain, skip vision LLM call!
  if (prefiltered.length === 0) {
    if (totalUsage.inputTokens + totalUsage.outputTokens > 0) {
      await recordTokenUsage({
        operation: 'curate',
        label: 'Taste Feed 联网召回（无未曝光新候选）',
        config: settings.parse,
        usage: totalUsage,
        capsuleId: primaryCapsule?.id,
      });
    }
    input.onProgress?.({ stage: 'done', message: '暂无未曝光新内容' });
    return {
      runId,
      fetchedSources,
      failedSources,
      webSearchCount,
      webSearchNote,
      rawCount: rawEntries.length,
      prefilteredCount: 0,
      pickedCount: 0,
      resurfacedCount: 0,
      emptyNotice: '近 14 天内这批信源暂无未曝光的新作品，已跳过看图精排（0 视觉 Token 消耗）。你可以输入具体需求、开启联网搜索或添加新信源。',
      usage: totalUsage,
    };
  }

  // Stage 2a: Resolve missing og:image (for web search hits / Codrops) and compress to <= 512px WebP
  input.onProgress?.({
    stage: 'imaging',
    message: `正在抓取并压缩 ${prefiltered.length} 张候选封面图（≤512px WebP）...`,
  });

  const previews = await mapConcurrent(prefiltered, 4, async (cand) => {
    let imgUrl = cand.imageUrl;
    if (!imgUrl) {
      imgUrl = await fetchOgImageFromPage(cand.url, input.signal);
      if (imgUrl) cand.imageUrl = imgUrl;
    }
    if (!imgUrl) return null;
    return fetchAndCompressPreview(imgUrl, input.signal);
  });

  // Stage 2b: Single batched Flash VLM visual rerank
  let usage: TokenUsage = totalUsage;
  const newCandidates: CuratorCandidate[] = [];
  const blobsToSave: Array<{ key: string; preview: CompressedPreview }> = [];

  if (prefiltered.length > 0) {
    input.onProgress?.({
      stage: 'reranking',
      message: `正在用 ${settings.parse.model} 看图精筛最契合你审美的作品...`,
    });

    const rerankItems: VisualRerankItem[] = prefiltered.map((candidate, idx) => ({
      candidate,
      image: previews[idx]?.imagePart,
    }));

    const reranked = await rerankCandidatesVisually({
      config: settings.parse,
      items: rerankItems,
      capsules: selectedCapsules,
      allCapsules: capsules,
      sceneQuery: trimmedQuery,
      recentDislikes: feedback,
      maxPick: input.maxPick ?? 7,
      signal: input.signal,
    });
    usage = addUsage(totalUsage, reranked.usage);

    await recordTokenUsage({
      operation: 'curate',
      label: trimmedQuery
        ? `Taste Feed：${trimmedQuery.slice(0, 40)}`
        : selectedCapsules.length > 0
          ? `Taste Feed：${selectedCapsules.map((c) => c.name).join(' + ').slice(0, 40)}`
          : 'Taste Feed：综合品味',
      config: settings.parse,
      usage,
      capsuleId: primaryCapsule?.id,
    });

    for (const pick of reranked.picks) {
      const id = crypto.randomUUID();
      const idx = prefiltered.findIndex((c) => c.canonicalUrl === pick.candidate.canonicalUrl);
      const preview = idx >= 0 ? previews[idx] : null;
      const previewBlobKey = preview ? `curator:${id}:preview` : undefined;
      if (preview && previewBlobKey) blobsToSave.push({ key: previewBlobKey, preview });

      newCandidates.push({
        id,
        runId,
        mode: effectiveMode,
        targetCapsuleId: primaryCapsule?.id,
        sceneQuery: trimmedQuery,
        sourceId: pick.candidate.sourceId,
        sourceName: pick.candidate.sourceName,
        url: pick.candidate.url,
        canonicalUrl: pick.candidate.canonicalUrl,
        title: pick.candidate.title,
        summary: pick.candidate.summary,
        imageUrl: pick.candidate.imageUrl,
        previewBlobKey,
        tags: pick.candidate.tags ?? [],
        matchScore: pick.matchScore,
        reason: pick.reason,
        matchedPrinciples: pick.matchedPrinciples,
        surfaceArchetype: pick.surfaceArchetype,
        status: 'pending',
        createdAt: now,
      });
    }
  }

  // Mix in 1-2 resurfaced local gems ("旧藏唤醒") when checked
  let resurfacedCount = 0;
  if (includeResurface) {
    const gems = selectOldGemsForResurface(assets, {
      targetCapsuleId: primaryCapsule?.id,
      limit: 2,
    });
    for (const gem of gems) {
      const previewKey = gem.localMedia.coverBlobKey || gem.localMedia.frameBlobKeys?.[0];
      newCandidates.push({
        id: crypto.randomUUID(),
        runId,
        mode: 'resurface',
        targetCapsuleId: primaryCapsule?.id,
        sourceId: 'local_resurface',
        sourceName: '旧藏唤醒',
        url: gem.sourceUrl || gem.canonicalUrl,
        canonicalUrl: gem.canonicalUrl,
        title: gem.title,
        summary: gem.dna?.summary,
        previewBlobKey: previewKey,
        resurfaceAssetId: gem.id,
        tags: gem.dna?.tags ?? [],
        matchScore: gem.dna?.aestheticScore ?? 8,
        reason:
          gem.capsuleIds.length === 0
            ? `你曾收藏的高分作品（${gem.dna?.aestheticScore ?? 8}/10），目前还没编入任何胶囊：${gem.dna?.aestheticAnchor || gem.dna?.summary || ''}`
            : `重温你早期的优质收藏：${gem.dna?.aestheticAnchor || gem.dna?.summary || ''}`,
        matchedPrinciples: gem.dna?.tags?.slice(0, 2) ?? [],
        surfaceArchetype: gem.dna?.surfaceArchetype,
        status: 'pending',
        createdAt: now,
      });
      resurfacedCount++;
    }
  }

  input.onProgress?.({ stage: 'saving', message: '正在写入本地策展结果...' });

  await db.transaction('rw', [db.curatorCandidates, db.blobs], async () => {
    // Clear old pending candidates (and their curator:* blobs), keeping saved history intact
    const oldPending = await db.curatorCandidates.where('status').equals('pending').toArray();
    const staleBlobKeys = oldPending
      .map((c) => c.previewBlobKey)
      .filter((k): k is string => Boolean(k && k.startsWith('curator:')));
    if (staleBlobKeys.length > 0) await db.blobs.bulkDelete(staleBlobKeys);
    if (oldPending.length > 0) {
      await db.curatorCandidates.bulkDelete(oldPending.map((c) => c.id));
    }

    for (const item of blobsToSave) {
      await db.blobs.put({
        key: item.key,
        mimeType: 'image/webp',
        blob: item.preview.blob,
        width: item.preview.width,
        height: item.preview.height,
        createdAt: now,
      });
    }
    if (newCandidates.length > 0) {
      await db.curatorCandidates.bulkPut(newCandidates);
    }
  });

  // Mark all surfaced external URLs as seen for 14 days so repeated clicks never waste tokens
  await markCuratorUrlsSeen(
    newCandidates.filter((c) => c.mode !== 'resurface').map((c) => c.canonicalUrl)
  ).catch(() => undefined);

  // Reset auto-scout cooldown when a general Taste Feed run succeeds
  if (!trimmedQuery) {
    const sched = await getCuratorSchedule();
    await saveCuratorSchedule({ ...sched, lastAutoRunAt: now, lastAutoError: undefined }).catch(() => undefined);
  }
  void syncCuratorBadgeMessage().catch(() => undefined);

  input.onProgress?.({ stage: 'done', message: '完成' });

  return {
    runId,
    fetchedSources,
    failedSources,
    webSearchCount,
    webSearchNote,
    rawCount: rawEntries.length,
    prefilteredCount: prefiltered.length,
    pickedCount: newCandidates.length - resurfacedCount,
    resurfacedCount,
    usage,
  };
}

/**
 * Saves a curated candidate into the user's local library (and optionally a target capsule).
 * For resurfaced local gems, adds it directly into the target capsule without duplicating the asset.
 * For external website candidates, saves the preview immediately and optionally enqueues a deep
 * website capture (full viewport + real CSS tokens).
 */
export async function saveCandidateToLibrary(
  candidate: CuratorCandidate,
  options: { capsuleId?: string; enqueueDeepCapture?: boolean } = {}
): Promise<{ assetId: string }> {
  const now = new Date().toISOString();

  // Case 1: Resurfaced existing local asset -> just assign to target capsule if selected
  if (candidate.mode === 'resurface' && candidate.resurfaceAssetId) {
    const existing = await db.assets.get(candidate.resurfaceAssetId);
    if (existing) {
      if (options.capsuleId && !existing.capsuleIds.includes(options.capsuleId)) {
        await db.transaction('rw', [db.assets, db.capsules], async () => {
          await db.assets.update(existing.id, {
            capsuleIds: [...existing.capsuleIds, options.capsuleId!],
          });
          const cap = await db.capsules.get(options.capsuleId!);
          if (cap && !cap.assetIds.includes(existing.id)) {
            await db.capsules.update(cap.id, {
              assetIds: [...cap.assetIds, existing.id],
              updatedAt: now,
            });
          }
        });
      }
      await db.curatorCandidates.update(candidate.id, {
        status: 'saved',
        savedAssetId: existing.id,
      });
      return { assetId: existing.id };
    }
  }

  // Case 2: New external discovery
  const canonicalUrl = canonicalizeUrl(candidate.url) ?? candidate.canonicalUrl;
  const existing = await db.assets.where('canonicalUrl').equals(canonicalUrl).first();
  if (existing) {
    await db.curatorCandidates.update(candidate.id, {
      status: 'saved',
      savedAssetId: existing.id,
    });
    return { assetId: existing.id };
  }

  const assetId = crypto.randomUUID();
  const isImageOnly = /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(candidate.url);
  const coverKey = `${assetId}:cover`;

  const previewBlob = candidate.previewBlobKey ? await db.blobs.get(candidate.previewBlobKey) : undefined;

  const asset: AssetItem = {
    id: assetId,
    sourcePlatform: 'web',
    sourceEntry: 'quick_capture',
    sourcePath: ['主动策展', candidate.sourceName],
    mediaType: isImageOnly ? 'image' : 'website',
    canonicalUrl,
    sourceUrl: candidate.url,
    title: candidate.title,
    text: candidate.summary,
    capturedAt: now,
    localMedia: previewBlob ? { coverBlobKey: coverKey, frameBlobKeys: [coverKey] } : {},
    userNote: {
      likes: candidate.reason ? `策展命中：${candidate.reason}` : undefined,
    },
    status: 'pending',
    capsuleIds: options.capsuleId ? [options.capsuleId] : [],
  };

  const feedback: CuratorFeedback = {
    id: crypto.randomUUID(),
    canonicalUrl,
    title: candidate.title,
    sourceName: candidate.sourceName,
    verdict: 'saved',
    capsuleId: options.capsuleId,
    tags: candidate.tags,
    createdAt: now,
  };

  await db.transaction('rw', [db.assets, db.blobs, db.capsules, db.curatorCandidates, db.curatorFeedback], async () => {
    if (previewBlob) {
      await db.blobs.put({
        ...previewBlob,
        key: coverKey,
        createdAt: now,
      });
    }
    await db.assets.put(asset);
    if (options.capsuleId) {
      const cap = await db.capsules.get(options.capsuleId);
      if (cap && !cap.assetIds.includes(assetId)) {
        await db.capsules.update(cap.id, {
          assetIds: [...cap.assetIds, assetId],
          updatedAt: now,
        });
      }
    }
    await db.curatorCandidates.update(candidate.id, {
      status: 'saved',
      savedAssetId: assetId,
    });
    await db.curatorFeedback.put(feedback);
  });

  // Optionally enqueue deep capture (real CSS tokens + multi-viewport screenshot) for websites
  if (options.enqueueDeepCapture && !isImageOnly) {
    const qItem: QueueItem = {
      id: crypto.randomUUID(),
      url: candidate.url,
      canonicalUrl,
      title: candidate.title,
      sourceEntry: 'quick_capture',
      sourcePath: ['Taste Feed', candidate.sourceName],
      status: 'queued',
      assetId,
      addedAt: now,
    };
    await db.queue.put(qItem);
    void kickBookmarkQueue().catch(() => undefined);
  }

  void syncCuratorBadgeMessage().catch(() => undefined);
  return { assetId };
}

/**
 * Records skip or dislike feedback so the candidate disappears immediately and future
 * Curator runs avoid similar aesthetics / never resurface the same URL.
 */
export async function dismissCandidate(
  candidate: CuratorCandidate,
  verdict: 'skipped' | 'disliked',
  reason?: string
): Promise<void> {
  const now = new Date().toISOString();
  const feedback: CuratorFeedback = {
    id: crypto.randomUUID(),
    canonicalUrl: candidate.canonicalUrl,
    title: candidate.title,
    sourceName: candidate.sourceName,
    verdict,
    reason: reason?.trim() || undefined,
    capsuleId: candidate.targetCapsuleId,
    tags: candidate.tags,
    createdAt: now,
  };

  await db.transaction('rw', [db.curatorCandidates, db.curatorFeedback], async () => {
    await db.curatorCandidates.update(candidate.id, { status: verdict });
    if (candidate.mode !== 'resurface') {
      await db.curatorFeedback.put(feedback);
    }
  });
  void syncCuratorBadgeMessage().catch(() => undefined);
}
