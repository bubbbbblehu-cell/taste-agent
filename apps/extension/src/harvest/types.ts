import type { HarvestItem, SocialPlatform } from '@taste-agent/core';
export type { BackgroundToHarvest, HarvestItem, ItemResult } from '@taste-agent/core';

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ExtractedEntry {
  item: HarvestItem;
  mediaElement: Element;
}

export interface PlatformAdapter {
  platform: SocialPlatform;
  extract(doc: Document): ExtractedEntry[];
  isCollectionReady?(doc: Document): boolean;
  ensureCollectionReady?(doc: Document): Promise<boolean>;
  blockedReason(doc: Document, url: URL): string | null;
}

export type FinishReason = 'limit' | 'end' | 'blocked' | 'stopped';

export type HarvestStatus = 'starting' | 'running' | 'paused' | 'done' | 'stopped' | 'blocked' | 'error';

export interface HarvestState {
  runId: string;
  tabId: number;
  platform: SocialPlatform;
  status: HarvestStatus;
  limit: 10 | 30 | 50 | 100;
  inspected: number;
  saved: number;
  duplicates: number;
  skipped: number;
  mediaFailed: number;
  message: string;
  recentAssetIds: string[];
  linksQueued: number;
}

export const HARVEST_LIMITS = [10, 30, 50, 100] as const;
export const DEFAULT_HARVEST_LIMIT = 30;
export const HARVEST_STATE_KEY = 'activeHarvest';
