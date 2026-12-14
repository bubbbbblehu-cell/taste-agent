import { BackgroundToHarvestSchema, type HarvestPageMessage } from '@taste-agent/core';
import { serializeEntry, readRenderedPost } from './renderedPost';
import type { FinishReason, ItemResult, PlatformAdapter } from './types';

const MIN_PAUSE_MS = 1_500;
const MAX_PAUSE_MS = 3_500;
const MAX_IDLE_SCROLLS = 3;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

declare global {
  interface Window {
    __tasteAgentHarvestRegistered?: boolean;
  }
}

export function registerHarvest(adapter: PlatformAdapter): void {
  if (window.__tasteAgentHarvestRegistered) return;
  window.__tasteAgentHarvestRegistered = true;

  browser.runtime.onMessage.addListener((raw: unknown, sender: { id?: string }) => {
    if (sender.id !== browser.runtime.id || typeof raw !== 'object' || raw === null || !('type' in raw)) return;
    if (raw.type === 'harvest:run') {
      runHarvest(adapter);
      return Promise.resolve(true);
    }
    if (raw.type === 'capture:post') {
      return readRenderedPost(adapter).then((entry) => ({ entry })).catch((error: unknown) => ({
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  });
}

function runHarvest(adapter: PlatformAdapter): void {
  const port = browser.runtime.connect({ name: 'harvest' });
  let connected = true;
  let state: 'idle' | 'running' | 'paused' | 'stopped' = 'idle';
  let count = 0;
  let limit = 0;
  let skipKeywords: string[] = [];
  let ack: ((result: ItemResult) => void) | undefined;
  let frameAck: ((ok: boolean) => void) | undefined;

  const post = (message: HarvestPageMessage) => {
    if (connected) port.postMessage(message);
  };

  port.onMessage.addListener((raw: unknown) => {
    const parsed = BackgroundToHarvestSchema.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === 'start' && state === 'idle') {
      limit = message.limit;
      skipKeywords = (message.skipKeywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);
      state = 'running';
      void loop().catch((error: unknown) =>
        finish('blocked', error instanceof Error ? error.message.slice(0, 240) : '读取收藏页失败')
      );
    } else if (message.type === 'ack' && message.seq === count) {
      ack?.(message.result);
      ack = undefined;
    } else if (message.type === 'frame_ack' && message.seq === count) {
      frameAck?.(message.ok);
      frameAck = undefined;
    } else if (message.type === 'pause' && state === 'running') {
      state = 'paused';
    } else if (message.type === 'resume' && state === 'paused') {
      state = 'running';
    }
  });
  port.onDisconnect.addListener(() => {
    connected = false;
    state = 'stopped';
    ack?.('error');
    frameAck?.(false);
  });

  post({ type: 'ready', url: location.href });

  async function waitUntilVisible(): Promise<boolean> {
    while (state !== 'stopped' && (state === 'paused' || document.hidden)) await sleep(250);
    return state !== 'stopped';
  }

  function finish(reason: FinishReason, message?: string): void {
    post({ type: 'finished', reason, message });
    state = 'stopped';
  }

  async function loop(): Promise<void> {
    let idleScrolls = 0;
    let hasScrolled = false;
    const seen = new Set<string>();

    if (adapter.ensureCollectionReady && adapter.isCollectionReady && !adapter.isCollectionReady(document)) {
      const switched = await adapter.ensureCollectionReady(document);
      if (switched) {
        const waitCards = Date.now() + 2_000;
        while (Date.now() < waitCards && adapter.extract(document).length === 0) {
          await sleep(200);
        }
      }
    }

    while (await waitUntilVisible()) {
      const blocked = adapter.blockedReason(document, new URL(location.href));
      if (blocked) return finish('blocked', blocked);

      if (adapter.isCollectionReady && !adapter.isCollectionReady(document)) {
        return finish('blocked', '请先切换到个人主页的「收藏」标签');
      }
      const fresh = adapter.extract(document).filter(({ item }) => !seen.has(item.postId));
      let inspected = 0;
      for (const entry of fresh) {
        if (seen.has(entry.item.postId)) continue;
        if (!await waitUntilVisible()) return finish('stopped');
        const blocked = adapter.blockedReason(document, new URL(location.href));
        if (blocked) return finish('blocked', blocked);
        if (adapter.isCollectionReady && !adapter.isCollectionReady(document)) {
          return finish('blocked', '请先切换到个人主页的「收藏」标签');
        }

        const serialized = await serializeEntry(entry);
        if (!await waitUntilVisible()) return finish('stopped');
        seen.add(entry.item.postId);
        inspected++;
        count++;
        const hay = `${entry.item.title}\n${entry.item.text ?? ''}`.toLowerCase();
        const keywordSkipped = skipKeywords.some((kw) => hay.includes(kw));
        if (entry.item.mediaType === 'video' && !keywordSkipped && adapter.sampleVideo) {
          let frameIndex = 0;
          await adapter.sampleVideo(
            entry,
            (rect, viewport) =>
              new Promise<boolean>((resolve) => {
                frameAck = resolve;
                post({ type: 'video_frame', seq: count, frameIndex: frameIndex++, rect, viewport });
              }),
            () => state !== 'running' || document.hidden
          );
          if (entry.item.text) serialized.item.text = entry.item.text;
          if (!await waitUntilVisible()) return finish('stopped');
        }
        await new Promise<ItemResult>((resolve) => {
          ack = resolve;
          post({ type: 'item', seq: count, entry: serialized });
        });
        if (count >= limit) return finish('limit');
      }

      idleScrolls = inspected > 0 || !hasScrolled ? 0 : idleScrolls + 1;
      if (idleScrolls >= MAX_IDLE_SCROLLS) return finish('end', '连续 3 次检查没有新条目');
      if (!await waitUntilVisible()) break;
      hasScrolled = true;
      window.scrollBy({ top: Math.round(innerHeight * (0.6 + Math.random() * 0.25)), behavior: 'smooth' });
      await sleep(MIN_PAUSE_MS + Math.random() * (MAX_PAUSE_MS - MIN_PAUSE_MS));
    }
    finish('stopped');
  }
}
