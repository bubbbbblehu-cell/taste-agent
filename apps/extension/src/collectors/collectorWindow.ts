import { getCollectorWindowId, setCollectorWindowId } from '../storage/db';
import { compressToWebp, type CompressedImage } from './image';

export const COLLECTOR_WIDTH = 1280;
export const COLLECTOR_HEIGHT = 860;
const SETTLE_MS = 700;
const MAX_CAPTURE_RETRIES = 2;
const SCREENSHOT_TIMEOUT_MS = 10_000;

/**
 * `silent`: a minimized window driven through chrome.debugger, which can screenshot
 * a tab that is not on screen. `visible`: a focused window captured with
 * captureVisibleTab, used when the debugger is unavailable or returns blank frames.
 */
export type CollectorMode = 'silent' | 'visible';

export interface CollectorWindow {
  windowId: number;
  tabId: number;
  mode: CollectorMode;
}

export type CaptureResult = { ok: true; frame: CompressedImage } | { ok: false; reason: string };

export class CollectorClosedError extends Error {}

interface Debuggee {
  tabId: number;
}

interface DebuggerApi {
  attach(target: Debuggee, version: string): Promise<void>;
  detach(target: Debuggee): Promise<void>;
  sendCommand(target: Debuggee, method: string, params?: object): Promise<unknown>;
  onDetach: { addListener(cb: (source: Debuggee, reason: string) => void): void };
}

const debuggerApi = (globalThis as { chrome?: { debugger?: DebuggerApi } }).chrome?.debugger;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tabs whose debugging session the user dismissed from Chrome's "is debugging this browser" bar. */
const canceledByUser = new Set<number>();
debuggerApi?.onDetach.addListener((source, reason) => {
  if (reason === 'canceled_by_user') canceledByUser.add(source.tabId);
});

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function closeStaleCollectorWindow(): Promise<void> {
  const stale = await getCollectorWindowId();
  if (stale === undefined) return;
  await browser.windows.remove(stale).catch(() => undefined);
  await setCollectorWindowId(undefined);
}

async function attachSilently(tabId: number): Promise<boolean> {
  if (!debuggerApi) return false;
  try {
    await debuggerApi.attach({ tabId }, '1.3');
    await debuggerApi.sendCommand({ tabId }, 'Emulation.setDeviceMetricsOverride', {
      width: COLLECTOR_WIDTH,
      height: COLLECTOR_HEIGHT,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await debuggerApi.sendCommand({ tabId }, 'Emulation.setFocusEmulationEnabled', { enabled: true });
    return true;
  } catch (err) {
    console.warn('[collector] silent mode unavailable:', err);
    await debuggerApi.detach({ tabId }).catch(() => undefined);
    return false;
  }
}

export async function openCollectorWindow(): Promise<CollectorWindow> {
  await closeStaleCollectorWindow();
  const win = await browser.windows.create({ url: 'about:blank', type: 'normal', state: 'minimized', focused: false });
  const tabId = win.tabs?.[0]?.id;
  if (win.id === undefined || tabId === undefined) {
    throw new Error('Failed to create collector window');
  }
  await setCollectorWindowId(win.id);
  const collector: CollectorWindow = { windowId: win.id, tabId, mode: 'silent' };
  if (!(await attachSilently(tabId))) {
    await switchToVisible(collector);
    return collector;
  }
  // Chrome on macOS ignores `state: 'minimized'` at creation time.
  if (win.state !== 'minimized') {
    await browser.windows.update(win.id, { state: 'minimized' }).catch(() => undefined);
  }
  return collector;
}

/** Fallback: macOS does not paint covered windows, so the visible collector must stay in front. */
async function switchToVisible(collector: CollectorWindow): Promise<void> {
  if (collector.mode === 'silent') {
    await debuggerApi?.detach({ tabId: collector.tabId }).catch(() => undefined);
    collector.mode = 'visible';
  }
  await browser.windows.update(collector.windowId, {
    state: 'normal',
    focused: true,
    width: COLLECTOR_WIDTH,
    height: COLLECTOR_HEIGHT,
  });
  await sleep(SETTLE_MS);
}

export async function ensureCollectorAlive(collector: CollectorWindow): Promise<void> {
  try {
    await browser.tabs.get(collector.tabId);
  } catch {
    throw new CollectorClosedError('采集窗口已被关闭');
  }
  if (canceledByUser.delete(collector.tabId)) {
    throw new CollectorClosedError('后台采集已被取消');
  }
}

export async function isCollectorAlive(collector: CollectorWindow | null): Promise<boolean> {
  if (!collector) return false;
  try {
    await browser.tabs.get(collector.tabId);
    return true;
  } catch {
    return false;
  }
}

export async function closeCollectorWindow(collector: CollectorWindow): Promise<void> {
  if (collector.mode === 'silent') await debuggerApi?.detach({ tabId: collector.tabId }).catch(() => undefined);
  await browser.windows.remove(collector.windowId).catch(() => undefined);
  await setCollectorWindowId(undefined);
}

async function grabFrame(collector: CollectorWindow): Promise<string> {
  if (collector.mode === 'visible') {
    return browser.tabs.captureVisibleTab(collector.windowId, { format: 'jpeg', quality: 88 });
  }
  const shot = (await withTimeout(
    debuggerApi!.sendCommand({ tabId: collector.tabId }, 'Page.captureScreenshot', {
      format: 'jpeg',
      quality: 88,
      fromSurface: true,
    }),
    SCREENSHOT_TIMEOUT_MS,
    'screenshot timed out'
  )) as { data: string };
  return `data:image/jpeg;base64,${shot.data}`;
}

async function tryCapture(collector: CollectorWindow): Promise<CaptureResult> {
  let reason = '';
  for (let attempt = 0; attempt <= MAX_CAPTURE_RETRIES; attempt++) {
    if (attempt > 0) {
      await ensureCollectorAlive(collector);
      if (collector.mode === 'visible') {
        await browser.windows.update(collector.windowId, { focused: true, state: 'normal' });
      }
      await sleep(SETTLE_MS);
    }
    try {
      const frame = await compressToWebp(await grabFrame(collector));
      if (!frame.blank) return { ok: true, frame };
      reason = '采集窗口未绘制，截图空白';
    } catch (err) {
      await ensureCollectorAlive(collector);
      reason = `截图失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return { ok: false, reason };
}

/**
 * Captures the collector's current viewport. A blank frame or an error is retried;
 * if the silent path keeps failing, the collector falls back to a visible window
 * for the rest of the run.
 */
export async function captureViewport(collector: CollectorWindow): Promise<CaptureResult> {
  await ensureCollectorAlive(collector);
  const first = await tryCapture(collector);
  if (first.ok || collector.mode === 'visible') return first;
  console.warn('[collector] silent capture failed, switching to a visible window:', first.reason);
  await switchToVisible(collector);
  return tryCapture(collector);
}
