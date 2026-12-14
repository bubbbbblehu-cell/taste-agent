import {
  HarvestEntrySchema,
  HarvestPageMessageSchema,
  HttpUrlSchema,
  canonicalPostUrl,
  detectSocialPlatform,
  matchHarvestSkipKeyword,
  parseSocialPostUrl,
  type HarvestCommand,
  type HarvestEntry,
  type HarvestPageMessage,
  type SocialPlatform,
} from '@taste-agent/core';
import { captureCurrentTab, getActivePage, localizeRenderedImage, type CurrentPage } from '../collectors/activeTab';
import { cropImageBlobToRect } from '../collectors/extractSocialPost';
import { enqueueLinks, type QueueLink } from '../collectors/queueEntries';
import { mediaRecord, saveCapture } from '../collectors/saveAsset';
import { runBookmarkQueue } from '../collectors/bookmarkQueue';
import { composeStoryboard } from '../collectors/videoStoryboard';
import { db, getHarvestFilterSettings } from '../storage/db';
import {
  navigateInstagramToSaved,
  navigateXiaohongshuToCollections,
  type NavigateCollectionResult,
} from './navigateToCollection';
import { collectionPlatform, PLATFORM_PAGES } from './platforms';
import { HARVEST_STATE_KEY, type BackgroundToHarvest, type HarvestState, type ItemResult } from './types';

type Port = Parameters<Parameters<typeof browser.runtime.onConnect.addListener>[0]>[0];

interface Run {
  page: CurrentPage;
  state: HarvestState;
  port?: Port;
  links: QueueLink[];
  videoFrames: Blob[];
  videoSeq?: number;
  processing: boolean;
  finishing: boolean;
  stopRequested: boolean;
}

let active: Run | undefined;

function publish(run: Run): Promise<void> {
  return browser.storage.session.set({ [HARVEST_STATE_KEY]: { ...run.state } });
}

function send(run: Run, message: BackgroundToHarvest): void {
  run.port?.postMessage(message);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isActiveStatus(status: HarvestState['status']): boolean {
  return status === 'starting' || status === 'running' || status === 'paused';
}

async function finish(run: Run, status: HarvestState['status'], message: string): Promise<void> {
  if (active !== run || run.finishing) return;
  run.finishing = true;
  run.state.status = status;
  run.state.message = message;
  run.port?.disconnect();
  try {
    if (run.links.length) {
      const { queued } = await enqueueLinks(run.links);
      run.state.linksQueued = queued;
      if (queued) void runBookmarkQueue();
    }
  } catch (error) {
    run.state.message += `。网站外链入队失败：${messageOf(error)}`;
  } finally {
    if (active === run) active = undefined;
    await publish(run);
  }
}

export function externalPostLinks(entry: HarvestEntry, sourceEntry = entry.item.platform): QueueLink[] {
  if (entry.item.skipReason) return [];
  const { platform, author, externalUrls, url } = entry.item;
  const handle = author?.match(/@[A-Za-z0-9_]+$/)?.[0] || author;
  const sourcePath = [platform === 'x' ? '推文外链' : '帖子外链', ...(handle ? [handle] : [])];
  return (externalUrls ?? []).filter((link) =>
    HttpUrlSchema.safeParse(link).success && link !== url && !detectSocialPlatform(link)
  ).map((url) => ({ url, sourceEntry, sourcePath }));
}

function validatePost(entry: HarvestEntry) {
  const { item } = entry;
  const parsed = parseSocialPostUrl(item.url);
  const canonicalUrl = canonicalPostUrl(item.platform, item.postId);
  if (!parsed || parsed.platform !== item.platform || !canonicalUrl
    || canonicalPostUrl(parsed.platform, parsed.postId) !== canonicalUrl) {
    throw new Error('社媒条目地址与帖子 ID 不一致');
  }
  return canonicalUrl;
}

export async function saveSocialImage(
  entry: HarvestEntry,
  page: CurrentPage,
  quick?: { userNote?: { likes?: string; dislikes?: string }; capsuleId?: string },
  videoFrames?: Blob[],
): Promise<{ result: ItemResult; assetId?: string }> {
  const { item } = entry;
  const canonicalUrl = validatePost(entry);
  if (item.skipReason) return { result: 'skipped' };
  if (!quick) {
    const filter = await getHarvestFilterSettings();
    if (matchHarvestSkipKeyword(`${item.title}\n${item.text ?? ''}`, filter)) {
      return { result: 'skipped' };
    }
  }
  const existing = await db.assets.where('canonicalUrl').equals(canonicalUrl).first();
  if (existing && !quick) {
    // Allow upgrading a previously cover-only video if we just captured a real multi-frame Storyboard!
    const upgradingVideo =
      existing.mediaType === 'video' &&
      (existing.localMedia.frameBlobKeys?.length ?? 0) < 2 &&
      (videoFrames?.length ?? 0) >= 2;
    if (!upgradingVideo) return { result: 'duplicate' };
  }
  if (!item.coverUrl && !entry.image && !entry.rect && !(videoFrames?.length)) return { result: 'skipped' };

  const id = existing?.id ?? crypto.randomUUID();
  const capturedAt = new Date().toISOString();
  const records = [];
  const needCover = !existing || existing.status === 'needs_manual';
  if (needCover) {
    const coverFrame =
      item.coverUrl || entry.image || entry.rect
        ? await localizeRenderedImage(entry, page, item.coverUrl)
        : await composeStoryboard([videoFrames![0]], 1);
    records.push(mediaRecord(id, coverFrame, 0));
  }
  if (item.mediaType === 'video' && videoFrames && videoFrames.length >= 2) {
    const storyboard = await composeStoryboard(videoFrames, 3);
    records.push(mediaRecord(id, storyboard, 1));
  }
  const replaceMedia = !!existing && existing.mediaType === 'video' && records.length > 0 && !needCover;
  if (replaceMedia && existing) {
    const coverKey = existing.localMedia.coverBlobKey ?? `${existing.id}:frame:0`;
    const boardRec = records[0];
    await db.transaction('rw', db.assets, db.blobs, async () => {
      await db.blobs.put({ ...boardRec, key: `${existing.id}:frame:1` });
      await db.assets.update(existing.id, {
        localMedia: { coverBlobKey: coverKey, frameBlobKeys: [coverKey, `${existing.id}:frame:1`] },
        analysis: existing.analysis ? { ...existing.analysis, limitedPrecision: undefined } : undefined,
      });
    });
    return { result: 'saved', assetId: existing.id };
  }
  const externalUrls = externalPostLinks(entry).map(({ url }) => url);
  const result = await saveCapture({
    id,
    sourcePlatform: item.platform,
    sourceEntry: quick ? 'quick_capture' : item.platform,
    sourcePath: quick
      ? [item.platform]
      : item.collectionName
        ? ['专辑', item.collectionName, ...(item.author ? [item.author] : [])]
        : ['收藏', ...(item.author ? [item.author] : [])],
    mediaType: item.mediaType,
    canonicalUrl,
    sourceUrl: item.url,
    postId: item.postId,
    title: item.title,
    text: item.text,
    author: item.author,
    userNote: quick?.userNote,
    externalUrls,
    capturedAt,
    localMedia: {},
    status: 'pending',
    capsuleIds: [],
  }, records, quick?.capsuleId, !!quick);
  return { result: result.duplicate ? 'duplicate' : 'saved', assetId: result.asset.id };
}

export async function injectSocialScript(page: CurrentPage, platform: HarvestState['platform']): Promise<void> {
  await browser.scripting.executeScript({
    target: { tabId: page.tabId },
    files: [PLATFORM_PAGES[platform].script],
    injectImmediately: true,
  });
}

async function onPageMessage(run: Run, msg: HarvestPageMessage): Promise<void> {
  if (active !== run || run.finishing) return;
  if (msg.type === 'ready' && run.state.status === 'starting' && msg.url === run.page.url) {
    run.state.status = 'running';
    run.state.message = '';
    await publish(run);
    const filter = await getHarvestFilterSettings();
    if (active === run && !run.finishing) {
      send(run, {
        type: 'start',
        limit: run.state.limit,
        skipKeywords: filter.enabled ? filter.keywords : [],
      });
    }
    return;
  }
  if (msg.type === 'video_frame' && !run.processing && !run.stopRequested && msg.seq === run.state.inspected + 1) {
    if (run.videoSeq !== msg.seq) {
      run.videoSeq = msg.seq;
      run.videoFrames = [];
    }
    let ok = false;
    try {
      const currentTab = await browser.tabs.get(run.page.tabId).catch(() => undefined);
      if (currentTab?.active && currentTab.url) {
        const shotDataUrl = await captureCurrentTab({ ...run.page, url: currentTab.url });
        const shotBlob = await (await fetch(shotDataUrl)).blob();
        const cropped = await cropImageBlobToRect(shotBlob, msg.rect, msg.viewport);
        run.videoFrames.push(cropped.blob);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (active === run && !run.finishing) {
      send(run, { type: 'frame_ack', seq: msg.seq, frameIndex: msg.frameIndex, ok });
    }
    return;
  }
  if (msg.type === 'finished' && !run.processing) {
    const status = msg.reason === 'blocked' ? 'blocked' : msg.reason === 'stopped' ? 'stopped' : 'done';
    await finish(run, status, msg.message ?? (status === 'stopped' ? '已终止收割' : '收割完成'));
    return;
  }
  if (msg.type !== 'item' || run.processing || run.stopRequested
    || msg.seq !== run.state.inspected + 1 || msg.seq > run.state.limit) return;
  const { entry } = msg;
  if (entry.item.platform !== run.state.platform) throw new Error('社媒采集平台不匹配');
  run.processing = true;
  let outcome: ItemResult = 'error';
  const framesForItem = run.videoSeq === msg.seq ? run.videoFrames : undefined;
  run.videoFrames = [];
  run.videoSeq = undefined;
  try {
    validatePost(entry);
    run.links.push(...externalPostLinks(entry));
    const result = await saveSocialImage(entry, run.page, undefined, framesForItem);
    outcome = result.result;
    if (outcome === 'saved') {
      run.state.saved++;
      if (result.assetId) run.state.recentAssetIds = [result.assetId, ...run.state.recentAssetIds].slice(0, 6);
    } else if (outcome === 'duplicate') run.state.duplicates++;
    else run.state.skipped++;
  } catch (error) {
    run.state.mediaFailed++;
    run.state.message = `有图片未能本地化：${messageOf(error)}`;
  } finally {
    run.state.inspected++;
    run.processing = false;
    if (run.stopRequested) await finish(run, 'stopped', '已终止收割');
    else if (!run.finishing) {
      await publish(run);
      send(run, { type: 'ack', seq: msg.seq, result: outcome });
    }
  }
}

export function connectHarvest(port: Port): void {
  if (port.name !== 'harvest') return;
  const run = active;
  if (!run || run.port || run.state.status !== 'starting' || port.sender?.tab?.id !== run.page.tabId
    || port.sender?.frameId !== 0 || port.sender?.url !== run.page.url) {
    port.disconnect();
    return;
  }
  run.port = port;
  run.page.documentId = (port.sender as typeof port.sender & { documentId?: string })?.documentId;
  port.onMessage.addListener((raw: unknown) => {
    const parsed = HarvestPageMessageSchema.safeParse(raw);
    if (!parsed.success) {
      void finish(run, 'error', '收到无效的收藏页数据');
      return;
    }
    void onPageMessage(run, parsed.data).catch((error: unknown) => {
      void finish(run, 'error', messageOf(error));
    });
  });
  port.onDisconnect.addListener(() => {
    if (!run.finishing) {
      run.port = undefined;
      if (run.processing) run.stopRequested = true;
      else void finish(run, 'stopped', '原收藏页已关闭或已离开');
    }
  });
}

export async function openSocialPlatformTab(platform: SocialPlatform, windowId?: number): Promise<void> {
  const tabs = await browser.tabs.query(windowId !== undefined ? { windowId } : {});
  const matches = tabs.filter((tab) => tab.id !== undefined && tab.url && detectSocialPlatform(tab.url) === platform);
  const preferred = matches.find((tab) => tab.url && collectionPlatform(tab.url) === platform) ?? matches[0];
  if (preferred?.id !== undefined) {
    await browser.tabs.update(preferred.id, { active: true });
    if (preferred.windowId !== undefined) {
      await browser.windows.update(preferred.windowId, { focused: true }).catch(() => undefined);
    }
    return;
  }
  await browser.tabs.create({
    url: PLATFORM_PAGES[platform].entryUrl,
    active: true,
    ...(windowId !== undefined ? { windowId } : {}),
  });
}

async function navigateToCollection(): Promise<{ message: string }> {
  const page = await getActivePage();
  const platform = page && detectSocialPlatform(page.url);
  if (!page || !platform) throw new Error('请先打开小红书、X 或 Instagram 页面');

  if (platform === 'x') {
    if (collectionPlatform(page.url) === 'x') return { message: '已在 X「书签」页' };
    await browser.tabs.update(page.tabId, { url: PLATFORM_PAGES.x.entryUrl });
    return { message: '正在打开 X「书签」页…' };
  }

  const func = platform === 'xiaohongshu' ? navigateXiaohongshuToCollections : navigateInstagramToSaved;
  const [injected] = await browser.scripting.executeScript({
    target: { tabId: page.tabId },
    func,
    injectImmediately: true,
  });
  const result = injected?.result as NavigateCollectionResult | undefined;
  if (!result) throw new Error('未能读取当前页面，请刷新后重试');
  if (result.targetUrl) {
    await browser.tabs.update(page.tabId, { url: result.targetUrl });
  }
  if (!result.ok) throw new Error(result.message);
  return { message: result.message };
}

export async function handleHarvestCommand(command: HarvestCommand): Promise<{ message?: string } | void> {
  if (command.type === 'harvest:navigate') {
    return navigateToCollection();
  }
  if (command.type === 'harvest:start') {
    if (active) throw new Error('已有一个收割任务');
    const page = await getActivePage();
    const platform = page && collectionPlatform(page.url);
    if (!page || !platform) throw new Error('请先打开已登录的收藏页');
    if (active) throw new Error('已有一个收割任务');
    const run: Run = {
      page,
      state: {
        runId: crypto.randomUUID(), tabId: page.tabId, platform, status: 'starting', limit: command.limit,
        inspected: 0, saved: 0, duplicates: 0, skipped: 0, mediaFailed: 0,
        message: '正在连接当前收藏页', recentAssetIds: [], linksQueued: 0,
      },
      links: [],
      videoFrames: [],
      processing: false,
      finishing: false,
      stopRequested: false,
    };
    active = run;
    await publish(run);
    try {
      await injectSocialScript(page, platform);
      if (active === run && !run.finishing) {
        await browser.tabs.sendMessage(page.tabId, { type: 'harvest:run' }, { frameId: 0 });
        setTimeout(() => {
          if (run.state.status === 'starting') void finish(run, 'error', '未能连接收藏页，请刷新后重试');
        }, 5_000);
      }
    } catch (error) {
      await finish(run, 'error', messageOf(error));
    }
    return;
  }
  const run = active;
  if (!run || run.finishing) return;
  if (command.type === 'harvest:stop') {
    run.stopRequested = true;
    if (!run.processing) await finish(run, 'stopped', '已终止收割');
  } else if (command.type === 'harvest:pause') {
    await pauseHarvest('已暂停');
  } else if (run.state.status === 'paused') {
    const page = await getActivePage();
    if (page?.tabId !== run.page.tabId || page.url !== run.page.url) throw new Error('请回到开始收割的收藏页');
    if (active !== run || run.finishing || run.state.status !== 'paused') return;
    run.state.status = 'running';
    run.state.message = '';
    send(run, { type: 'resume' });
    await publish(run);
  }
}

export async function pauseHarvest(message: string, pageFilter?: (page: CurrentPage) => boolean): Promise<void> {
  const run = active;
  if (!run || run.state.status !== 'running' || (pageFilter && !pageFilter(run.page))) return;
  run.state.status = 'paused';
  run.state.message = message;
  send(run, { type: 'pause' });
  await publish(run);
}

export async function resetInterruptedHarvest(): Promise<void> {
  const stored = (await browser.storage.session.get(HARVEST_STATE_KEY))[HARVEST_STATE_KEY] as HarvestState | undefined;
  if (!active && stored && isActiveStatus(stored.status)) {
    await browser.storage.session.set({
      [HARVEST_STATE_KEY]: { ...stored, status: 'stopped', message: '后台已重启，请重新开始收割' },
    });
  }
}

export function parseRenderedPost(value: unknown): HarvestEntry {
  if (typeof value === 'object' && value !== null && 'entry' in value) {
    return HarvestEntrySchema.parse(value.entry);
  }
  throw new Error(typeof value === 'object' && value !== null && 'error' in value
    ? String(value.error) : '未能读取图文详情');
}
