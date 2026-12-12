import type { AssetItem } from '@taste-agent/core';
import { db, setQueuePaused } from '../storage/db';
import { kickBookmarkQueue } from '../messages';

async function removeAssetData(asset: AssetItem): Promise<void> {
  const keys = new Set<string>([
    ...(asset.localMedia.frameBlobKeys ?? []),
    ...(asset.localMedia.coverBlobKey ? [asset.localMedia.coverBlobKey] : []),
  ]);
  await db.transaction('rw', db.assets, db.blobs, async () => {
    await db.blobs.bulkDelete([...keys]);
    await db.assets.delete(asset.id);
  });
}

export async function deleteAsset(asset: AssetItem): Promise<void> {
  await removeAssetData(asset);
}

export async function recollectAsset(asset: AssetItem): Promise<void> {
  await removeAssetData(asset);
  await db.queue.put({
    id: crypto.randomUUID(),
    url: asset.canonicalUrl,
    canonicalUrl: asset.canonicalUrl,
    title: asset.title,
    status: 'queued',
    addedAt: new Date().toISOString(),
  });
  await setQueuePaused(false);
  await kickBookmarkQueue();
}
