import { HttpUrlSchema, type HarvestEntry } from '@taste-agent/core';
import { compressToWebp, type CompressedImage } from './image';

export interface CurrentPage {
  tabId: number;
  windowId: number;
  url: string;
  documentId?: string;
}

export async function getActivePage(preferCurrentWindow = false): Promise<CurrentPage | undefined> {
  const [tab] = await browser.tabs.query(
    preferCurrentWindow ? { active: true, currentWindow: true } : { active: true, lastFocusedWindow: true }
  );
  if (tab?.id === undefined || tab.windowId === undefined || !tab.url || !HttpUrlSchema.safeParse(tab.url).success) return undefined;
  return { tabId: tab.id, windowId: tab.windowId, url: tab.url };
}

async function sameActivePage(page: CurrentPage): Promise<boolean> {
  const [tab, window] = await Promise.all([browser.tabs.get(page.tabId), browser.windows.get(page.windowId)]);
  return !!tab.active && tab.url === page.url && window.focused === true && window.state !== 'minimized';
}

let lastCapture = 0;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

export async function captureCurrentTab(page: CurrentPage): Promise<string> {
  let changed = false;
  const activated = ({ windowId }: { windowId: number }) => {
    if (windowId === page.windowId) changed = true;
  };
  const updated = (id: number, change: { status?: string; url?: string }) => {
    if (id === page.tabId && (change.status === 'loading' || change.url)) changed = true;
  };
  const focusChanged = (id: number) => {
    if (id !== page.windowId) changed = true;
  };
  browser.tabs.onActivated.addListener(activated);
  browser.tabs.onUpdated.addListener(updated);
  browser.windows.onFocusChanged.addListener(focusChanged);
  try {
    if (Date.now() - lastCapture < 550) throw new Error('截图太快，请稍后重试');
    if (!await sameActivePage(page) || changed) throw new Error('请回到原标签页再收录');
    lastCapture = Date.now();
    const screenshot = await browser.tabs.captureVisibleTab(page.windowId, { format: 'png' });
    if (changed || !await sameActivePage(page)) throw new Error('原标签页发生变化，请重试');
    return screenshot;
  } finally {
    browser.tabs.onActivated.removeListener(activated);
    browser.tabs.onUpdated.removeListener(updated);
    browser.windows.onFocusChanged.removeListener(focusChanged);
  }
}

export async function downloadImage(url: string): Promise<CompressedImage> {
  if (!HttpUrlSchema.safeParse(url).success) throw new Error('图片地址不可直接下载');
  const response = await fetch(url, {
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
    throw new Error('图片下载失败');
  }
  if (Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) throw new Error('图片超过 30 MB');
  const blob = await response.blob();
  if (blob.size > MAX_IMAGE_BYTES) throw new Error('图片超过 30 MB');
  return compressToWebp(blob);
}

export async function localizeRenderedImage(
  entry: Pick<HarvestEntry, 'rect' | 'viewport' | 'image'>,
  page: CurrentPage,
  coverUrl?: string,
): Promise<CompressedImage> {
  if (coverUrl) {
    const downloaded = await downloadImage(coverUrl).catch(() => undefined);
    if (downloaded) return downloaded;
  }
  if (entry.image) return compressToWebp(entry.image);
  if (!entry.rect) throw new Error('页面没有可见图片');
  const isCurrentViewport = async () => {
    const [result] = await browser.scripting.executeScript({
      target: page.documentId ? { tabId: page.tabId, documentIds: [page.documentId] } : { tabId: page.tabId },
      func: () => ({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY, visible: !document.hidden }),
      injectImmediately: true,
    });
    const view = result?.result as { width: number; height: number; x: number; y: number; visible: boolean } | undefined;
    return view?.visible && view.width === entry.viewport.width && view.height === entry.viewport.height
      && view.x === entry.viewport.x && view.y === entry.viewport.y;
  };
  if (!await isCurrentViewport()) throw new Error('图片已移出原视口');
  const shot = await captureCurrentTab(page);
  if (!await isCurrentViewport()) throw new Error('截图时视口发生变化');
  const bitmap = await createImageBitmap(await (await fetch(shot)).blob());
  try {
    const { rect, viewport } = entry;
    const sx = bitmap.width / viewport.width;
    const sy = bitmap.height / viewport.height;
    const x = Math.floor(rect.x * sx);
    const y = Math.floor(rect.y * sy);
    const width = Math.min(bitmap.width - x, Math.ceil(rect.width * sx));
    const height = Math.min(bitmap.height - y, Math.ceil(rect.height * sy));
    if (width < 1 || height < 1) throw new Error('图片已移出视口');
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法裁剪预览图');
    context.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
    return await compressToWebp(await canvas.convertToBlob());
  } finally {
    bitmap.close();
  }
}

export function readMediaDocument(): string {
  return document.contentType;
}
