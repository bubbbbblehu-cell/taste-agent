import { HttpUrlSchema } from '@taste-agent/core';
import { db } from '../storage/db';
import { captureCurrentTab, type CurrentPage } from './activeTab';
import { cropImageBlobToRect } from './extractSocialPost';
import { composeStoryboard } from './videoStoryboard';

const TARGET_FRAMES = 6;
const INTERVAL_MS = 1_500;
const LOAD_TIMEOUT_MS = 12_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface VideoSampleState {
  visible: boolean;
  found: boolean;
  playing: boolean;
  currentTime: number;
  rect?: { x: number; y: number; width: number; height: number };
  viewport: { x: number; y: number; width: number; height: number };
}

/** Self-contained function injected on demand to inspect the active <video> and show a non-intrusive status pill. */
function inspectActiveVideo(bannerText: string): VideoSampleState {
  const BANNER_ID = '__taste_agent_video_banner__';
  let banner = document.getElementById(BANNER_ID);
  if (!banner) {
    banner = document.createElement('div');
    banner.id = BANNER_ID;
    banner.style.cssText =
      'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483647;' +
      'background:#1A1A1A;color:#FFFFFF;border:1px solid #1A1A1A;font:500 12px/1.4 ui-sans-serif,system-ui,"PingFang SC",sans-serif;' +
      'padding:7px 14px;border-radius:3px;box-shadow:none;pointer-events:none;white-space:nowrap;';
    document.documentElement.appendChild(banner);
  }
  banner.textContent = bannerText;

  const viewport = { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight };
  if (document.visibilityState !== 'visible') {
    return { visible: false, found: false, playing: false, currentTime: 0, viewport };
  }

  const videos = [...document.querySelectorAll<HTMLVideoElement>('video')]
    .map((v) => {
      const r = v.getBoundingClientRect();
      const x = Math.max(0, r.left);
      const y = Math.max(0, r.top);
      const right = Math.min(innerWidth, r.right);
      const bottom = Math.min(innerHeight, r.bottom);
      const width = right - x;
      const height = bottom - y;
      return { v, width, height, rect: width >= 80 && height >= 80 ? { x, y, width, height } : undefined };
    })
    .filter((entry) => entry.rect !== undefined)
    .sort((a, b) => b.width * b.height - a.width * a.height);

  const primary = videos[0];
  if (!primary) return { visible: true, found: false, playing: false, currentTime: 0, viewport };

  // Gently attempt playback if paused (muted so autoplay isn't blocked).
  if (primary.v.paused && !primary.v.ended) {
    primary.v.muted = true;
    void primary.v.play().catch(() => undefined);
  }

  return {
    visible: true,
    found: true,
    playing: !primary.v.paused && !primary.v.ended,
    currentTime: primary.v.currentTime,
    rect: primary.rect,
    viewport,
  };
}

function removeVideoBanner(): void {
  document.getElementById('__taste_agent_video_banner__')?.remove();
}

async function waitForTabComplete(tabId: number): Promise<void> {
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const tab = await browser.tabs.get(tabId).catch(() => undefined);
    if (!tab) throw new Error('原视频标签页已关闭');
    if (tab.status === 'complete' && tab.url && /^https?:/i.test(tab.url)) return;
    await sleep(300);
  }
}

export async function captureVideoKeyframes(
  assetId: string,
  workbenchWindowId?: number
): Promise<{ frameCount: number }> {
  const asset = await db.assets.get(assetId);
  if (!asset || asset.mediaType !== 'video') throw new Error('未找到对应的视频素材');
  const sourceUrl = asset.sourceUrl ?? asset.canonicalUrl;
  if (!HttpUrlSchema.safeParse(sourceUrl).success) throw new Error('该视频没有可打开的原帖链接');

  const tab = await browser.tabs.create({
    url: sourceUrl,
    active: true,
    ...(workbenchWindowId !== undefined ? { windowId: workbenchWindowId } : {}),
  });
  if (tab.id === undefined || tab.windowId === undefined) throw new Error('无法打开原视频标签页');
  const tabId = tab.id;
  const windowId = tab.windowId;

  let abortedReason: string | null = null;
  const onActivated = (info: { tabId: number; windowId: number }) => {
    if (info.windowId === windowId && info.tabId !== tabId) {
      abortedReason = '连拍期间离开了视频标签页，已取消补抓';
    }
  };
  const onRemoved = (removedId: number) => {
    if (removedId === tabId) abortedReason = '视频标签页已关闭，已取消补抓';
  };
  const onFocusChanged = (focusedId: number) => {
    if (focusedId !== browser.windows.WINDOW_ID_NONE && focusedId !== windowId) {
      abortedReason = '连拍期间切换了浏览器窗口，已取消补抓';
    }
  };

  browser.tabs.onActivated.addListener(onActivated);
  browser.tabs.onRemoved.addListener(onRemoved);
  browser.windows.onFocusChanged.addListener(onFocusChanged);

  try {
    await waitForTabComplete(tabId);
    await sleep(1_500);

    const frames: Blob[] = [];
    let lastTime = -1;
    let attempts = 0;

    while (frames.length < TARGET_FRAMES && attempts < TARGET_FRAMES + 4) {
      attempts++;
      if (abortedReason) throw new Error(abortedReason);

      const currentTab = await browser.tabs.get(tabId).catch(() => undefined);
      if (!currentTab?.active || !currentTab.url || !HttpUrlSchema.safeParse(currentTab.url).success) {
        throw new Error('连拍期间离开了视频标签页，已取消补抓');
      }

      const [inspected] = await browser.scripting.executeScript({
        target: { tabId },
        func: inspectActiveVideo,
        args: [`Taste Agent 正在采集视频关键帧 ${frames.length + 1}/${TARGET_FRAMES}，请保持停留在此页…`],
        injectImmediately: true,
      });
      const state = inspected?.result as VideoSampleState | undefined;
      if (!state?.visible) throw new Error('连拍期间离开了视频标签页，已取消补抓');
      if (!state.found || !state.rect) {
        if (attempts >= 3 && frames.length === 0) {
          throw new Error('未在当前页面找到播放中的视频画面（可能需要先登录）');
        }
        await sleep(INTERVAL_MS);
        continue;
      }

      const page: CurrentPage = { tabId, windowId, url: currentTab.url };
      if (frames.length === 0 || state.currentTime > lastTime + 0.1 || attempts > TARGET_FRAMES) {
        const shotDataUrl = await captureCurrentTab(page);
        if (abortedReason) throw new Error(abortedReason);
        const shotBlob = await (await fetch(shotDataUrl)).blob();
        const cropped = await cropImageBlobToRect(shotBlob, state.rect, state.viewport);
        frames.push(cropped.blob);
        lastTime = state.currentTime;
      }

      if (frames.length < TARGET_FRAMES) await sleep(INTERVAL_MS);
    }

    if (frames.length < 2) throw new Error('捕获的有效视频帧不足，请确认视频能正常播放后重试');

    const storyboard = await composeStoryboard(frames, 3);
    const latest = await db.assets.get(assetId);
    if (!latest) throw new Error('原素材已被删除');

    const coverKey = latest.localMedia.coverBlobKey ?? latest.localMedia.frameBlobKeys?.[0] ?? `${assetId}:frame:0`;
    const boardKey = `${assetId}:frame:1`;
    const now = new Date().toISOString();

    await db.transaction('rw', db.assets, db.blobs, async () => {
      if (!(await db.blobs.get(coverKey))) {
        const cover = await composeStoryboard([frames[0]], 1);
        await db.blobs.put({
          key: coverKey,
          mimeType: 'image/webp',
          blob: cover.blob,
          width: cover.width,
          height: cover.height,
          createdAt: now,
        });
      }
      await db.blobs.put({
        key: boardKey,
        mimeType: 'image/webp',
        blob: storyboard.blob,
        width: storyboard.width,
        height: storyboard.height,
        createdAt: now,
      });
      await db.assets.update(assetId, {
        localMedia: { coverBlobKey: coverKey, frameBlobKeys: [coverKey, boardKey] },
        analysis: latest.analysis ? { ...latest.analysis, limitedPrecision: undefined } : undefined,
      });
    });

    return { frameCount: frames.length };
  } finally {
    browser.tabs.onActivated.removeListener(onActivated);
    browser.tabs.onRemoved.removeListener(onRemoved);
    browser.windows.onFocusChanged.removeListener(onFocusChanged);
    await browser.scripting
      .executeScript({ target: { tabId }, func: removeVideoBanner, injectImmediately: true })
      .catch(() => undefined);
    // Bring user back to workbench after finishing cleanly.
    const workbenchUrl = browser.runtime.getURL('/workbench.html');
    const wbTab = (await browser.tabs.query({ windowId })).find((t) => t.url?.startsWith(workbenchUrl));
    if (wbTab?.id !== undefined) {
      await browser.tabs.update(wbTab.id, { active: true }).catch(() => undefined);
    }
  }
}
