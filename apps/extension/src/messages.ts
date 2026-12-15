import { SocialPlatformSchema, type SocialPlatform } from '@taste-agent/core';

export type RuntimeMessage =
  | { type: 'queue:kick' }
  | { type: 'analysis:kick' }
  | { type: 'curator:sync_badge' }
  | { type: 'social:open'; platform: SocialPlatform; windowId?: number }
  | { type: 'video:capture_keyframes'; assetId: string; windowId?: number };

export function isRuntimeMessage(value: unknown): value is RuntimeMessage {
  if (typeof value !== 'object' || value === null || !('type' in value)) return false;
  const type = (value as { type?: unknown }).type;
  if (type === 'queue:kick' || type === 'analysis:kick' || type === 'curator:sync_badge') return true;
  if (type === 'social:open') {
    const platform = (value as { platform?: unknown }).platform;
    return SocialPlatformSchema.safeParse(platform).success;
  }
  if (type === 'video:capture_keyframes') {
    return typeof (value as { assetId?: unknown }).assetId === 'string';
  }
  return false;
}

export function kickBookmarkQueue(): Promise<unknown> {
  const message: RuntimeMessage = { type: 'queue:kick' };
  return browser.runtime.sendMessage(message);
}

export function kickAnalysisQueue(): Promise<unknown> {
  const message: RuntimeMessage = { type: 'analysis:kick' };
  return browser.runtime.sendMessage(message);
}

export function syncCuratorBadgeMessage(): Promise<unknown> {
  const message: RuntimeMessage = { type: 'curator:sync_badge' };
  return browser.runtime.sendMessage(message);
}

export function openSocialHarvest(platform: SocialPlatform, windowId?: number): Promise<unknown> {
  const message: RuntimeMessage = { type: 'social:open', platform, windowId };
  return browser.runtime.sendMessage(message);
}

export async function requestVideoKeyframes(assetId: string, windowId?: number): Promise<{ frameCount: number }> {
  const message: RuntimeMessage = { type: 'video:capture_keyframes', assetId, windowId };
  const response = (await browser.runtime.sendMessage(message)) as
    | { ok: true; value: { frameCount: number } }
    | { ok: false; error: string }
    | undefined;
  if (!response) throw new Error('后台未响应，请刷新后重试');
  if (!response.ok) throw new Error(response.error);
  return response.value;
}
