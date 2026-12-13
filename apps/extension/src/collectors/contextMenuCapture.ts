import {
  HttpUrlSchema,
  canonicalizeUrl,
  detectSocialPlatform,
  type SourceEntry,
  type SourcePlatform,
} from '@taste-agent/core';
import { db } from '../storage/db';
import { downloadImage, localizeRenderedImage, type CurrentPage } from './activeTab';
import { quickCapture } from './quickCapture';
import { mediaRecord, saveCapture } from './saveAsset';

export const MENU_CAPTURE_IMAGE = 'taste-agent:capture-image';
export const MENU_CAPTURE_PAGE = 'taste-agent:capture-page';

interface LocatedImage {
  alt?: string;
  rect?: { x: number; y: number; width: number; height: number };
  viewport: { x: number; y: number; width: number; height: number };
}

/** Self-contained function injected on demand to locate a right-clicked image when direct fetch is blocked. */
function locateRenderedImage(targetSrc: string): LocatedImage {
  const viewport = { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight };
  const imgs = [...document.querySelectorAll<HTMLImageElement>('img')];
  const matched =
    imgs.find((img) => img.currentSrc === targetSrc || img.src === targetSrc) ??
    imgs.find((img) => {
      try {
        return new URL(img.currentSrc || img.src, location.href).href === targetSrc;
      } catch {
        return false;
      }
    });
  if (!matched) return { viewport };
  const r = matched.getBoundingClientRect();
  const x = Math.max(0, r.left);
  const y = Math.max(0, r.top);
  const right = Math.min(innerWidth, r.right);
  const bottom = Math.min(innerHeight, r.bottom);
  const width = right - x;
  const height = bottom - y;
  return {
    alt: matched.alt?.trim() || undefined,
    viewport,
    rect: width >= 40 && height >= 40 ? { x, y, width, height } : undefined,
  };
}

async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function flashBadge(tabId: number | undefined, text: string, color: string, clearAfterMs?: number): void {
  const action = browser.action;
  if (!action) return;
  void action.setBadgeBackgroundColor({ color, ...(tabId !== undefined ? { tabId } : {}) }).catch(() => undefined);
  void action.setBadgeText({ text, ...(tabId !== undefined ? { tabId } : {}) }).catch(() => undefined);
  if (clearAfterMs) {
    setTimeout(() => {
      void action.setBadgeText({ text: '', ...(tabId !== undefined ? { tabId } : {}) }).catch(() => undefined);
    }, clearAfterMs);
  }
}

async function captureContextImage(srcUrl: string, tab: { id: number; windowId: number; url: string; title?: string }): Promise<{ duplicate: boolean }> {
  const page: CurrentPage = { tabId: tab.id, windowId: tab.windowId, url: tab.url };
  const social = detectSocialPlatform(tab.url);

  let alt: string | undefined;
  let frame = await downloadImage(srcUrl).catch(() => undefined);

  if (!frame) {
    const [located] = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: locateRenderedImage,
      args: [srcUrl],
      injectImmediately: true,
    });
    const info = located?.result as LocatedImage | undefined;
    alt = info?.alt;
    if (!info?.rect) throw new Error('未能读取右键选中的图片，请确保图片在当前画面内');
    frame = await localizeRenderedImage({ rect: info.rect, viewport: info.viewport }, page);
  }

  const canonicalFromUrl = HttpUrlSchema.safeParse(srcUrl).success ? canonicalizeUrl(srcUrl) : null;
  const canonicalUrl = canonicalFromUrl ?? `local://image/${await sha256Hex(frame.blob)}`;
  const existing = await db.assets.where('canonicalUrl').equals(canonicalUrl).first();
  if (existing && existing.status !== 'needs_manual') {
    return { duplicate: true };
  }

  const id = existing?.id ?? crypto.randomUUID();
  const record = mediaRecord(id, frame);
  const host = new URL(tab.url).hostname.replace(/^www\./, '');
  const title = (alt || tab.title?.trim() || host).slice(0, 200);
  const sourcePlatform: SourcePlatform = social ?? 'web';
  const sourceEntry: SourceEntry = social ?? 'quick_capture';
  const sourcePath = social ? ['右键收录'] : [host];

  const saved = await saveCapture(
    {
      id,
      sourcePlatform,
      sourceEntry,
      sourcePath,
      mediaType: 'image',
      canonicalUrl,
      sourceUrl: tab.url,
      title,
      capturedAt: record.createdAt,
      localMedia: {},
      status: 'pending',
      capsuleIds: [],
    },
    [record],
    undefined,
    false
  );
  return { duplicate: saved.duplicate };
}

export function registerContextMenus(): void {
  const menus = (globalThis as {
    chrome?: {
      contextMenus?: {
        removeAll(cb?: () => void): void;
        create(props: Record<string, unknown>, cb?: () => void): void;
        onClicked: {
          addListener(
            fn: (
              info: { menuItemId: string | number; srcUrl?: string },
              tab?: { id?: number; windowId?: number; url?: string; title?: string }
            ) => void
          ): void;
        };
      };
    };
  }).chrome?.contextMenus;

  if (!menus) return;

  const ensureMenus = () => {
    menus.removeAll(() => {
      menus.create({
        id: MENU_CAPTURE_IMAGE,
        title: '收录此图片到 Taste Agent',
        contexts: ['image'],
        documentUrlPatterns: ['http://*/*', 'https://*/*'],
      });
      menus.create({
        id: MENU_CAPTURE_PAGE,
        title: '收录当前页面到 Taste Agent',
        contexts: ['page'],
        documentUrlPatterns: ['http://*/*', 'https://*/*'],
      });
    });
  };

  browser.runtime.onInstalled.addListener(ensureMenus);
  ensureMenus();

  menus.onClicked.addListener((info, tab) => {
    if (
      tab?.id === undefined ||
      tab.windowId === undefined ||
      !tab.url ||
      !HttpUrlSchema.safeParse(tab.url).success
    ) {
      return;
    }
    const targetTab = { id: tab.id, windowId: tab.windowId, url: tab.url, title: tab.title };
    flashBadge(targetTab.id, '…', '#6f6b66');

    const task =
      info.menuItemId === MENU_CAPTURE_IMAGE && info.srcUrl
        ? captureContextImage(info.srcUrl, targetTab)
        : info.menuItemId === MENU_CAPTURE_PAGE
          ? quickCapture({ type: 'capture:quick', tabId: targetTab.id, url: targetTab.url })
          : null;

    if (!task) return;
    void task.then(
      ({ duplicate }) => {
        flashBadge(targetTab.id, duplicate ? '已有' : '✓', duplicate ? '#6f6b66' : '#3f7d58', 2500);
      },
      (err: unknown) => {
        console.warn('[taste-agent] Context menu capture failed:', err);
        flashBadge(targetTab.id, '!', '#b4441c', 3500);
      }
    );
  });
}
