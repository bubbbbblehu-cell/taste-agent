import Dexie, { type Table } from 'dexie';
import type { AssetItem, TasteCapsule } from '@taste-agent/core';

export interface MediaBlobRecord {
  key: string;
  mimeType: string;
  blob: Blob;
  createdAt: string;
}

export interface SettingRecord {
  key: string;
  value: unknown;
}

export class TasteAgentDB extends Dexie {
  assets!: Table<AssetItem, string>;
  capsules!: Table<TasteCapsule, string>;
  blobs!: Table<MediaBlobRecord, string>;
  settings!: Table<SettingRecord, string>;

  constructor() {
    super('taste-agent-local-db');
    this.version(1).stores({
      assets: 'id, sourcePlatform, mediaType, canonicalUrl, status, capturedAt, *capsuleIds',
      capsules: 'id, name, primaryMedia, updatedAt',
      blobs: 'key, createdAt',
      settings: 'key',
    });
  }
}

export const db = new TasteAgentDB();
