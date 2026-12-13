import { SocialPlatformSchema, type SocialPlatform } from '@taste-agent/core';

export type RuntimeMessage =
  | { type: 'queue:kick' }
  | { type: 'analysis:kick' }
  | { type: 'social:open'; platform: SocialPlatform; windowId?: number };

export function isRuntimeMessage(value: unknown): value is RuntimeMessage {
  if (typeof value !== 'object' || value === null || !('type' in value)) return false;
  const type = (value as { type?: unknown }).type;
  if (type === 'queue:kick' || type === 'analysis:kick') return true;
  if (type === 'social:open') {
    const platform = (value as { platform?: unknown }).platform;
    return SocialPlatformSchema.safeParse(platform).success;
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

export function openSocialHarvest(platform: SocialPlatform, windowId?: number): Promise<unknown> {
  const message: RuntimeMessage = { type: 'social:open', platform, windowId };
  return browser.runtime.sendMessage(message);
}
