import type { SocialPlatform } from '@taste-agent/core';

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One saved post as read from the rendered collection page. */
export interface HarvestItem {
  platform: SocialPlatform;
  postId: string;
  /** Absolute link to the post as rendered (may carry share tokens). */
  url: string;
  title: string;
  text?: string;
  author?: string;
  mediaType: 'video' | 'image';
  coverUrl?: string;
  externalUrls?: string[];
  /** Set when the post carries no visual signal worth keeping. */
  skipReason?: 'text_only';
}

export interface ExtractedEntry {
  item: HarvestItem;
  /** Element whose on-screen box is used as the screenshot crop fallback. */
  mediaElement: Element;
}

export interface PlatformAdapter {
  platform: SocialPlatform;
  /** Rendered items currently intersecting the viewport. */
  extract(doc: Document): ExtractedEntry[];
  /** Login walls, captchas or rate-limit screens that must stop the harvest. */
  blockedReason(doc: Document, url: URL): string | null;
}

export type ItemResult = 'saved' | 'duplicate' | 'skipped' | 'error';
export type FinishReason = 'limit' | 'end' | 'blocked' | 'stopped';

export type HarvestToBackground =
  | { type: 'ready'; url: string }
  | {
      type: 'item';
      seq: number;
      /** Increments on every scroll; items sharing a screen can share one screenshot. */
      screen: number;
      viewport: { width: number; height: number };
      rect?: ViewportRect;
      item: HarvestItem;
    }
  | { type: 'finished'; reason: FinishReason; message?: string };

export type BackgroundToHarvest =
  | { type: 'start'; runId: string; limit: number }
  | { type: 'ack'; seq: number; result: ItemResult; saved: number }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'stop' };

export type HarvestStatus = 'starting' | 'running' | 'paused' | 'done' | 'stopped' | 'blocked' | 'error';

export interface HarvestState {
  runId: string;
  tabId: number;
  windowId: number;
  platform: SocialPlatform;
  status: HarvestStatus;
  limit: number;
  saved: number;
  duplicates: number;
  skipped: number;
  mediaFailed: number;
  message: string;
  startedAt: string;
  finishedAt?: string;
  recentAssetIds: string[];
  pendingLinks: string[];
  linksQueued: number;
}

export const HARVEST_LIMITS = [10, 30, 50, 100] as const;
export const DEFAULT_HARVEST_LIMIT = 30;
