import { AssetItemSchema, type AssetItem } from '@taste-agent/core';
import { db, isQueuePaused, setQueuePaused, type QueueItem } from '../storage/db';
import { compressToWebp } from './image';
import { extractWebTokens, scrollPageTo, type ExtractedPage } from './extractWebTokens';

const LOAD_TIMEOUT_MS = 12_000;
const HYDRATION_MS = 1_500;
const SCROLL_SETTLE_MS = 700;
const MAX_VIEWPORTS = 3;
const COLLECTOR_WIDTH = 1280;
const COLLECTOR_HEIGHT = 860;

interface CollectorWindow {
  windowId: number;
  tabId: number;
  focused: boolean;
}

type Outcome =
  | { kind: 'done'; asset: AssetItem }
  | { kind: 'needs_manual'; reason: string };

class CollectorClosedError extends Error {}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let running = false;

async function openCollectorWindow(): Promise<CollectorWindow> {
  const win = await browser.windows.create({
    url: 'about:blank',
    focused: false,
    type: 'normal',
    width: COLLECTOR_WIDTH,
    height: COLLECTOR_HEIGHT,
  });
  const tabId = win.tabs?.[0]?.id;
  if (win.id === undefined || tabId === undefined) {
    throw new Error('Failed to create collector window');
  }
  return { windowId: win.id, tabId, focused: false };
}

async function ensureCollectorAlive(collector: CollectorWindow): Promise<void> {
  try {
    await browser.tabs.get(collector.tabId);
  } catch {
    throw new CollectorClosedError('采集窗口已被关闭');
  }
}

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

async function captureViewport(collector: CollectorWindow) {
  const dataUrl = await browser.tabs.captureVisibleTab(collector.windowId, { format: 'jpeg', quality: 88 });
  return compressToWebp(dataUrl);
}

async function captureFrames(collector: CollectorWindow, page: ExtractedPage, assetId: string): Promise<string[]> {
  const keys: string[] = [];
  const viewport = Math.max(1, page.viewportHeight);

  for (let i = 0; i < MAX_VIEWPORTS; i++) {
    const targetY = i * viewport;
    if (i > 0 && targetY >= page.scrollHeight - viewport * 0.25) break;

    await runInPage(collector.tabId, scrollPageTo, [targetY]);
    await sleep(SCROLL_SETTLE_MS);

    let frame = await captureViewport(collector);
    if (frame.blank && !collector.focused) {
      // Occluded windows on macOS may not paint; bring the collector forward once and retry.
      await browser.windows.update(collector.windowId, { focused: true });
      collector.focused = true;
      await sleep(SCROLL_SETTLE_MS);
      frame = await captureViewport(collector);
    }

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

async function collectWebsite(collector: CollectorWindow, item: QueueItem): Promise<Outcome> {
  await ensureCollectorAlive(collector);
  await browser.tabs.update(collector.tabId, { url: item.url });

  const load = await waitForLoad(collector.tabId);
  await sleep(HYDRATION_MS);

  const tab = await browser.tabs.get(collector.tabId);
  if (!tab.url || !/^https?:/i.test(tab.url)) {
    return { kind: 'needs_manual', reason: load === 'timeout' ? '加载超时' : '页面加载失败' };
  }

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

  const assetId = crypto.randomUUID();
  const frameKeys = await captureFrames(collector, page, assetId);

  const asset = AssetItemSchema.parse({
    id: assetId,
    sourcePlatform: 'chrome_bookmark',
    mediaType: 'website',
    canonicalUrl: item.canonicalUrl,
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
  const asset = AssetItemSchema.parse({
    id: crypto.randomUUID(),
    sourcePlatform: 'chrome_bookmark',
    mediaType: 'website',
    canonicalUrl: item.canonicalUrl,
    title: item.title || item.url,
    capturedAt: new Date().toISOString(),
    localMedia: {},
    status: 'needs_manual',
    capsuleIds: [],
  } satisfies AssetItem);
  await db.assets.put(asset);
  await db.queue.update(item.id, {
    status: 'needs_manual',
    message: reason,
    assetId: asset.id,
    finishedAt: new Date().toISOString(),
  });
  return asset.id;
}

async function nextQueued(): Promise<QueueItem | undefined> {
  const queued = await db.queue.where('status').equals('queued').sortBy('addedAt');
  return queued[0];
}

/**
 * Processes queued bookmarks one at a time (concurrency = 1) inside a dedicated,
 * unfocused collector window. Safe to call repeatedly; only one loop runs.
 * Closing the collector window pauses the queue.
 */
export async function runBookmarkQueue(): Promise<void> {
  if (running) return;
  running = true;
  let collector: CollectorWindow | null = null;

  try {
    await db.queue.where('status').equals('running').modify({ status: 'queued' });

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
          await db.assets.put(outcome.asset);
          await db.queue.update(item.id, {
            status: 'done',
            assetId: outcome.asset.id,
            finishedAt: new Date().toISOString(),
          });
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
    if (collector) {
      await browser.windows.remove(collector.windowId).catch(() => undefined);
    }
    running = false;
  }
}

async function isCollectorAlive(collector: CollectorWindow | null): Promise<boolean> {
  if (!collector) return false;
  try {
    await browser.tabs.get(collector.tabId);
    return true;
  } catch {
    return false;
  }
}
