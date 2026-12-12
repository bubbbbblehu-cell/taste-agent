import { visibleRect } from './dom';
import type {
  BackgroundToHarvest,
  FinishReason,
  HarvestItem,
  HarvestToBackground,
  ItemResult,
  PlatformAdapter,
} from './types';

const MIN_PAUSE_MS = 1_500;
const MAX_PAUSE_MS = 3_500;
const MAX_IDLE_SCROLLS = 3;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

declare global {
  interface Window {
    __tasteAgentHarvest?: boolean;
  }
}

/**
 * Page-side harvest loop. Injected only after the user presses "start" in the side
 * panel; reads what is rendered on screen, hands each post to the background
 * (which dedupes and writes to IndexedDB), then scrolls like a person would.
 */
export function runHarvest(adapter: PlatformAdapter): void {
  if (window.__tasteAgentHarvest) return;
  window.__tasteAgentHarvest = true;

  const port = browser.runtime.connect({ name: 'harvest' });
  let connected = true;
  const post = (msg: HarvestToBackground) => {
    if (connected) port.postMessage(msg);
  };
  const seen = new Set<string>();
  const acks = new Map<number, (result: ItemResult) => void>();
  let state: 'idle' | 'running' | 'paused' | 'stopped' = 'idle';
  let limit = 0;
  let saved = 0;
  let seq = 0;
  let screen = 0;

  port.onMessage.addListener((raw: unknown) => {
    const msg = raw as BackgroundToHarvest;
    if (msg.type === 'start' && state === 'idle') {
      limit = msg.limit;
      state = 'running';
      void loop();
    } else if (msg.type === 'ack') {
      saved = msg.saved;
      acks.get(msg.seq)?.(msg.result);
      acks.delete(msg.seq);
    } else if (msg.type === 'pause' && state === 'running') {
      state = 'paused';
    } else if (msg.type === 'resume' && state === 'paused') {
      state = 'running';
    } else if (msg.type === 'stop') {
      state = 'stopped';
    }
  });
  port.onDisconnect.addListener(() => {
    connected = false;
    state = 'stopped';
    window.__tasteAgentHarvest = false;
    for (const resolve of acks.values()) resolve('error');
  });

  post({ type: 'ready', url: location.href });

  // Read through a function: the port listener mutates `state` across awaits.
  const isStopped = () => state === 'stopped';

  async function waitWhilePaused(): Promise<void> {
    while (state === 'paused') await sleep(300);
  }

  function sendItem(item: HarvestItem, mediaElement: Element): Promise<ItemResult> {
    const id = ++seq;
    return new Promise((resolve) => {
      if (!connected) return resolve('error');
      acks.set(id, resolve);
      post({
        type: 'item',
        seq: id,
        screen,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        rect: visibleRect(mediaElement) ?? undefined,
        item,
      });
    });
  }

  function finish(reason: FinishReason, message?: string): void {
    post({ type: 'finished', reason, message });
    state = 'stopped';
    window.__tasteAgentHarvest = false;
    if (connected) {
      connected = false;
      port.disconnect();
    }
  }

  async function loop(): Promise<void> {
    let idleScrolls = 0;
    while (true) {
      await waitWhilePaused();
      if (isStopped()) return finish('stopped');

      const blocked = adapter.blockedReason(document, new URL(location.href));
      if (blocked) return finish('blocked', blocked);

      const fresh = adapter.extract(document).filter(({ item }) => !seen.has(item.postId));
      for (const { item, mediaElement } of fresh) {
        seen.add(item.postId);
        await waitWhilePaused();
        if (isStopped()) return finish('stopped');
        await sendItem(item, mediaElement);
        if (saved >= limit) return finish('limit');
      }

      idleScrolls = fresh.length > 0 ? 0 : idleScrolls + 1;
      if (idleScrolls >= MAX_IDLE_SCROLLS) return finish('end', '连续 3 次滚动都没有新条目，可能已到底');

      screen++;
      window.scrollBy({ top: Math.round(window.innerHeight * (0.6 + Math.random() * 0.25)), behavior: 'smooth' });
      await sleep(MIN_PAUSE_MS + Math.random() * (MAX_PAUSE_MS - MIN_PAUSE_MS));
    }
  }
}
