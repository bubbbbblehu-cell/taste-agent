import {
  AssetItemSchema,
  SOCIAL_PLATFORM_LABEL,
  canonicalPostUrl,
  canonicalizeUrl,
  detectSocialPlatform,
  parseSocialPostUrl,
  type AssetItem,
} from '@taste-agent/core';
import { db, getAutoAnalyze, isQueuePaused, setQueuePaused, type QueueItem } from '../storage/db';
import { downloadImage, readMediaDocument } from './activeTab';
import { cropImageBlobToRect, extractSocialPostInPage } from './extractSocialPost';
import { mediaRecord } from './saveAsset';
import { enqueueAnalysis } from '../analysis/jobs';
import { runAnalysisQueue } from '../analysis/analysisQueue';
import {
  captureViewport,
  closeCollectorWindow,
  closeStaleCollectorWindow,
  CollectorClosedError,
  ensureCollectorAlive,
  isCollectorAlive,
  openCollectorWindow,
  type CollectorWindow,
} from './collectorWindow';
import {
  extractWebTokens,
  readPageContentState,
  scrollPageTo,
  waitForViewportImages,
  type ExtractedPage,
} from './extractWebTokens';

const LOAD_TIMEOUT_MS = 12_000;
const HYDRATION_MS = 1_500;
const CONTENT_TIMEOUT_MS = 15_000;
const CONTENT_POLL_MS = 400;
const ANIMATION_SETTLE_MS = 800;
const MIN_CONTENT_TEXT = 40;
const SCROLL_SETTLE_MS = 850;
const MAX_VIEWPORTS = 3;

type Outcome =
  | { kind: 'done'; asset: AssetItem }
  | { kind: 'needs_manual'; reason: string }
  | { kind: 'skipped'; reason: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let running = false;

export const QUEUE_ALARM = 'bookmark-queue-watchdog';

async function waitForLoad(tabId: number): Promise<'complete' | 'timeout'> {
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  let seenLoading = false;
  const started = Date.now();
  while (Date.now() < deadline) {
    const tab = await browser.tabs.get(tabId);
    if (tab.status === 'loading') seenLoading = true;
    const settledWithoutLoading = !seenLoading && Date.now() - started > 2_000;
    if (tab.status === 'complete' && tab.url !== 'about:blank' && (seenLoading || settledWithoutLoading)) {
      return 'complete';
    }
    await sleep(300);
  }
  return 'timeout';
}

const INJECTION_TIMEOUT_MS = 8_000;

async function runInPage<T>(tabId: number, func: (...args: any[]) => T, args: unknown[] = []): Promise<T> {
  const injection = browser.scripting.executeScript({
    target: { tabId },
    func: func as () => void,
    args: args as never[],
    // A page that never reaches document_idle would otherwise stall the whole queue.
    injectImmediately: true,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('页面脚本执行超时')), INJECTION_TIMEOUT_MS);
  });
  try {
    const [result] = await Promise.race([injection, timeout]);
    return result?.result as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * `complete` fires long before a client-rendered page paints its content, so keep
 * polling until there is real text or media, no spinner, and two identical reads.
 * Pages that never get there are captured anyway and left to the noise check.
 */
async function waitForContent(tabId: number): Promise<void> {
  const deadline = Date.now() + CONTENT_TIMEOUT_MS;
  let previous = '';
  let stablePolls = 0;
  while (Date.now() < deadline) {
    const state = await runInPage(tabId, readPageContentState).catch(() => null);
    if (state) {
      const hasContent = state.textLength >= MIN_CONTENT_TEXT || state.mediaCount > 0;
      const ready = hasContent && !state.busy && state.pendingImages === 0 && state.fontsLoaded;
      if (ready && state.signature === previous) {
        stablePolls++;
        if (stablePolls >= 2) {
          await sleep(ANIMATION_SETTLE_MS);
          return;
        }
      } else {
        stablePolls = 0;
      }
      previous = state.signature;
    }
    await sleep(CONTENT_POLL_MS);
  }
}

/** The first viewport could not be captured even after bringing the collector window forward. */
class BlankCaptureError extends Error {}

async function captureFrames(collector: CollectorWindow, page: ExtractedPage, assetId: string): Promise<string[]> {
  const keys: string[] = [];
  const viewport = Math.max(1, page.viewportHeight);

  for (let i = 0; i < MAX_VIEWPORTS; i++) {
    const targetY = i * viewport;
    if (i > 0 && targetY >= page.scrollHeight - viewport * 0.25) break;

    await runInPage(collector.tabId, scrollPageTo, [targetY]);
    await runInPage(collector.tabId, waitForViewportImages).catch(() => undefined);
    await sleep(SCROLL_SETTLE_MS);

    const capture = await captureViewport(collector);
    if (!capture.ok) {
      if (i === 0) throw new BlankCaptureError(capture.reason);
      continue;
    }
    const { frame } = capture;

    const key = `${assetId}:frame:${i}`;
    await db.blobs.put({
      key,
      mimeType: 'image/webp',
      blob: frame.blob,
      width: frame.width,
      height: frame.height,
      createdAt: new Date().toISOString(),
    });
    keys.push(key);
  }

  await runInPage(collector.tabId, scrollPageTo, [0]).catch(() => undefined);
  return keys;
}

async function deleteFrames(assetId: string): Promise<void> {
  await db.blobs.where('key').startsWith(`${assetId}:frame:`).delete();
}

function sourceFields(
  item: QueueItem
): Pick<AssetItem, 'sourcePlatform' | 'sourceEntry' | 'sourcePath' | 'sourceUrl'> {
  const entry = item.sourceEntry ?? 'chrome_bookmark';
  return {
    sourcePlatform: entry === 'chrome_bookmark' ? 'chrome_bookmark' : 'web',
    sourceEntry: entry,
    sourcePath: item.sourcePath,
    sourceUrl: item.url,
  };
}

async function collectWebsite(collector: CollectorWindow, item: QueueItem): Promise<Outcome> {
  await ensureCollectorAlive(collector);
  await browser.tabs.update(collector.tabId, { url: item.url });

  const load = await waitForLoad(collector.tabId);
  await sleep(HYDRATION_MS);

  const tab = await browser.tabs.get(collector.tabId);
  if (!tab.url || !/^https?:/i.test(tab.url)) {
    return { kind: 'needs_manual', reason: load === 'timeout' ? '加载超时' : '页面加载失败' };
  }
  const socialPlatform = detectSocialPlatform(tab.url);
  if (socialPlatform) {
    // Never capture a social platform's own web UI shell or CSS tokens as a "website".
    await waitForContent(collector.tabId);
    const extracted = await runInPage(collector.tabId, extractSocialPostInPage, [socialPlatform]).catch(() => undefined);
    if (!extracted) {
      return { kind: 'needs_manual', reason: `未能读取${SOCIAL_PLATFORM_LABEL[socialPlatform]}帖子，请在已登录标签页收录` };
    }
    if (extracted.blocked) return { kind: 'needs_manual', reason: extracted.blocked };
    if (extracted.images.length === 0) {
      return {
        kind: 'needs_manual',
        reason: `未提取到${SOCIAL_PLATFORM_LABEL[socialPlatform]}帖子内的画面，请在已登录标签页用右键或侧边栏收录`,
      };
    }

    const assetId = item.id;
    await deleteFrames(assetId);
    const frameKeys: string[] = [];
    for (const candidate of extracted.images) {
      if (!candidate.url) continue;
      const downloaded = await downloadImage(candidate.url).catch(() => undefined);
      if (!downloaded) continue;
      const key = `${assetId}:frame:${frameKeys.length}`;
      await db.blobs.put({
        key,
        mimeType: 'image/webp',
        blob: downloaded.blob,
        width: downloaded.width,
        height: downloaded.height,
        createdAt: new Date().toISOString(),
      });
      frameKeys.push(key);
    }

    if (frameKeys.length === 0) {
      const visibleCandidate = extracted.images.find((c) => c.rect);
      if (visibleCandidate?.rect) {
        const shot = await captureViewport(collector);
        if (shot.ok) {
          try {
            const cropped = await cropImageBlobToRect(shot.frame.blob, visibleCandidate.rect, extracted.viewport);
            const key = `${assetId}:frame:0`;
            await db.blobs.put({
              key,
              mimeType: 'image/webp',
              blob: cropped.blob,
              width: cropped.width,
              height: cropped.height,
              createdAt: new Date().toISOString(),
            });
            frameKeys.push(key);
          } catch {
            // fall through to needs_manual below
          }
        }
      }
    }

    if (frameKeys.length === 0) {
      await deleteFrames(assetId);
      return {
        kind: 'needs_manual',
        reason: `无法保存${SOCIAL_PLATFORM_LABEL[socialPlatform]}帖子内的图片，请在已登录标签页用右键收录图片`,
      };
    }

    const post = parseSocialPostUrl(tab.url);
    const postCanonical = post ? canonicalPostUrl(post.platform, post.postId) : null;
    const entry = item.sourceEntry ?? 'chrome_bookmark';
    const asset = AssetItemSchema.parse({
      id: assetId,
      sourcePlatform: socialPlatform,
      sourceEntry: entry,
      sourcePath: item.sourcePath,
      sourceUrl: tab.url,
      postId: post?.postId,
      mediaType: extracted.isVideo ? 'video' : 'image',
      canonicalUrl: postCanonical ?? item.canonicalUrl,
      title: extracted.title || item.title || `${SOCIAL_PLATFORM_LABEL[socialPlatform]}${extracted.isVideo ? '视频' : '图文'}`,
      text: extracted.text,
      author: extracted.author,
      capturedAt: new Date().toISOString(),
      localMedia: { coverBlobKey: frameKeys[0], frameBlobKeys: frameKeys },
      status: 'pending',
      capsuleIds: [],
    } satisfies AssetItem);
    return { kind: 'done', asset };
  }
  const wasShortLink = new URL(item.url).hostname === 't.co' && item.sourceEntry === 'x';
  const canonicalUrl = (wasShortLink ? canonicalizeUrl(tab.url) : null) ?? item.canonicalUrl;
  if (item.sourceEntry === 'paste') {
    const contentType = await runInPage(collector.tabId, readMediaDocument).catch(() => '');
    if (contentType.startsWith('video/')) return { kind: 'skipped', reason: '本轮支持网站和静态图片' };
    if (contentType.startsWith('image/')) {
      const record = mediaRecord(item.id, await downloadImage(tab.url));
      await db.blobs.put(record);
      const asset = AssetItemSchema.parse({
        id: item.id,
        ...sourceFields(item),
        mediaType: 'image',
        canonicalUrl,
        title: item.title,
        capturedAt: record.createdAt,
        localMedia: { coverBlobKey: record.key, frameBlobKeys: [record.key] },
        status: 'pending',
        capsuleIds: [],
      });
      return { kind: 'done', asset };
    }
  }
  await waitForContent(collector.tabId);

  let page: ExtractedPage;
  try {
    page = await runInPage(collector.tabId, extractWebTokens);
  } catch (err) {
    return {
      kind: 'needs_manual',
      reason: `无法读取页面：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!page?.ok) return { kind: 'needs_manual', reason: '无法读取页面' };
  if (page.looksLikeLogin) return { kind: 'needs_manual', reason: '需要登录后手动补录' };

  // Reusing the queue item id lets a retry after an interrupted run overwrite its partial frames.
  const assetId = item.id;
  await deleteFrames(assetId);
  let frameKeys: string[];
  try {
    frameKeys = await captureFrames(collector, page, assetId);
  } catch (err) {
    await deleteFrames(assetId);
    if (err instanceof BlankCaptureError) return { kind: 'needs_manual', reason: err.message };
    throw err;
  }

  const asset = AssetItemSchema.parse({
    id: assetId,
    ...sourceFields(item),
    mediaType: 'website',
    canonicalUrl,
    title: page.title || item.title,
    capturedAt: new Date().toISOString(),
    localMedia: { coverBlobKey: frameKeys[0], frameBlobKeys: frameKeys },
    rawWebTokens: page.tokens,
    status: 'pending',
    capsuleIds: [],
  } satisfies AssetItem);

  return { kind: 'done', asset };
}

async function recordNeedsManual(item: QueueItem, reason: string): Promise<string> {
  await deleteFrames(item.id);
  const asset = AssetItemSchema.parse({
    id: item.id,
    ...sourceFields(item),
    mediaType: 'website',
    canonicalUrl: item.canonicalUrl,
    title: item.title || item.url,
    capturedAt: new Date().toISOString(),
    localMedia: {},
    status: 'needs_manual',
    capsuleIds: [],
  } satisfies AssetItem);
  return db.transaction('rw', db.assets, db.queue, async () => {
    const existing = await db.assets.where('canonicalUrl').equals(item.canonicalUrl).first();
    if (!existing) await db.assets.add(asset);
    const assetId = existing?.id ?? asset.id;
    await db.queue.update(item.id, {
      status: existing ? 'skipped' : 'needs_manual',
      message: existing ? '已收录过' : reason,
      assetId,
      finishedAt: new Date().toISOString(),
    });
    return assetId;
  });
}

async function nextQueued(): Promise<QueueItem | undefined> {
  const queued = await db.queue.where('status').equals('queued').sortBy('addedAt');
  return queued[0];
}

/**
 * Processes queued websites one at a time (concurrency = 1) inside a dedicated
 * collector window, minimized when the debugger path works. Safe to call
 * repeatedly; only one loop runs. Closing the collector window, or dismissing
 * Chrome's debugging bar, pauses the queue.
 *
 * While work remains, a periodic alarm keeps re-invoking this function so the
 * queue resumes even if Chrome terminates the service worker mid-run.
 */
export async function runBookmarkQueue(): Promise<void> {
  if (running) return;
  running = true;
  let collector: CollectorWindow | null = null;
  let analysisQueued = false;

  try {
    await db.queue.where('status').equals('running').modify({ status: 'queued' });
    const hasWork = (await db.queue.where('status').equals('queued').count()) > 0;
    if (!hasWork || (await isQueuePaused())) {
      await closeStaleCollectorWindow();
      return;
    }
    await browser.alarms.create(QUEUE_ALARM, { periodInMinutes: 1 });

    while (!(await isQueuePaused())) {
      const item = await nextQueued();
      if (!item) break;

      const existing = await db.assets.where('canonicalUrl').equals(item.canonicalUrl).first();
      if (existing) {
        await db.queue.update(item.id, {
          status: 'skipped',
          message: '已收录过',
          assetId: existing.id,
          finishedAt: new Date().toISOString(),
        });
        continue;
      }

      await db.queue.update(item.id, { status: 'running', message: undefined });

      try {
        collector ??= await openCollectorWindow();
        const outcome = await collectWebsite(collector, item);
        if (outcome.kind === 'done') {
          const duplicate = await db.transaction('rw', db.assets, async () => {
            const previous = await db.assets.where('canonicalUrl').equals(outcome.asset.canonicalUrl).first();
            if (!previous) await db.assets.add(outcome.asset);
            return previous;
          });
          if (duplicate) {
            await deleteFrames(item.id);
            await db.queue.update(item.id, { status: 'skipped', message: '已收录过', assetId: duplicate.id, finishedAt: new Date().toISOString() });
            continue;
          }
          await db.queue.update(item.id, {
            status: 'done',
            assetId: outcome.asset.id,
            finishedAt: new Date().toISOString(),
          });
          if (await getAutoAnalyze()) analysisQueued = (await enqueueAnalysis([outcome.asset])) > 0 || analysisQueued;
        } else if (outcome.kind === 'skipped') {
          await db.queue.update(item.id, { status: 'skipped', message: outcome.reason, finishedAt: new Date().toISOString() });
        } else {
          await recordNeedsManual(item, outcome.reason);
        }
      } catch (err) {
        if (err instanceof CollectorClosedError || !(await isCollectorAlive(collector))) {
          collector = null;
          await db.queue.update(item.id, { status: 'queued' });
          await setQueuePaused(true);
          break;
        }
        await recordNeedsManual(item, err instanceof Error ? err.message : String(err));
      }
    }
  } finally {
    if (collector) await closeCollectorWindow(collector);
    await browser.alarms.clear(QUEUE_ALARM);
    running = false;
    if (analysisQueued) void runAnalysisQueue();
  }
}
