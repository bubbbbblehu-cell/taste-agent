import Dexie, { type Table } from 'dexie';
import {
  DEFAULT_MODEL_SETTINGS,
  ModelSettingsSchema,
  type AssetItem,
  type ModelSettings,
  type TasteCapsule,
} from '@taste-agent/core';

export interface MediaBlobRecord {
  key: string;
  mimeType: string;
  blob: Blob;
  width: number;
  height: number;
  createdAt: string;
}

export interface SettingRecord {
  key: string;
  value: unknown;
}

export type QueueStatus = 'queued' | 'running' | 'done' | 'skipped' | 'needs_manual' | 'failed';

export interface QueueItem {
  id: string;
  url: string;
  canonicalUrl: string;
  title: string;
  status: QueueStatus;
  message?: string;
  assetId?: string;
  addedAt: string;
  finishedAt?: string;
}

export class TasteAgentDB extends Dexie {
  assets!: Table<AssetItem, string>;
  capsules!: Table<TasteCapsule, string>;
  blobs!: Table<MediaBlobRecord, string>;
  settings!: Table<SettingRecord, string>;
  queue!: Table<QueueItem, string>;

  constructor() {
    super('taste-agent-local-db');
    this.version(1).stores({
      assets: 'id, sourcePlatform, mediaType, canonicalUrl, status, capturedAt, *capsuleIds',
      capsules: 'id, name, primaryMedia, updatedAt',
      blobs: 'key, createdAt',
      settings: 'key',
    });
    this.version(2).stores({
      assets: 'id, sourcePlatform, mediaType, &canonicalUrl, status, capturedAt, *capsuleIds',
      queue: 'id, status, canonicalUrl, addedAt',
    });
  }
}

export const db = new TasteAgentDB();

const MODEL_SETTINGS_KEY = 'modelSettings';
export const QUEUE_PAUSED_KEY = 'bookmarkQueuePaused';

export async function getModelSettings(): Promise<ModelSettings> {
  const record = await db.settings.get(MODEL_SETTINGS_KEY);
  const parsed = ModelSettingsSchema.safeParse(record?.value);
  return parsed.success ? parsed.data : DEFAULT_MODEL_SETTINGS;
}

export async function saveModelSettings(value: ModelSettings): Promise<void> {
  await db.settings.put({ key: MODEL_SETTINGS_KEY, value: ModelSettingsSchema.parse(value) });
}

export async function isQueuePaused(): Promise<boolean> {
  const record = await db.settings.get(QUEUE_PAUSED_KEY);
  return record?.value === true;
}

export async function setQueuePaused(paused: boolean): Promise<void> {
  await db.settings.put({ key: QUEUE_PAUSED_KEY, value: paused });
}

const COLLECTOR_WINDOW_KEY = 'collectorWindowId';

/** Survives service worker restarts so a stale collector window can be closed on resume. */
export async function getCollectorWindowId(): Promise<number | undefined> {
  const record = await db.settings.get(COLLECTOR_WINDOW_KEY);
  return typeof record?.value === 'number' ? record.value : undefined;
}

export async function setCollectorWindowId(windowId: number | undefined): Promise<void> {
  if (windowId === undefined) await db.settings.delete(COLLECTOR_WINDOW_KEY);
  else await db.settings.put({ key: COLLECTOR_WINDOW_KEY, value: windowId });
}
