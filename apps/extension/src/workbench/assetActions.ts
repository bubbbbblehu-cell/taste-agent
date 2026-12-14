import { sourceEntryOf, type AssetItem } from '@taste-agent/core';
import { db, setQueuePaused } from '../storage/db';
import { kickAnalysisQueue, kickBookmarkQueue } from '../messages';
import { enqueueAnalysis } from '../analysis/jobs';

async function removeAssetData(asset: AssetItem): Promise<void> {
  const keys = new Set<string>([
    ...(asset.localMedia.frameBlobKeys ?? []),
    ...(asset.localMedia.coverBlobKey ? [asset.localMedia.coverBlobKey] : []),
  ]);
  await db.transaction('rw', [db.assets, db.blobs, db.capsules, db.analysis], async () => {
    await db.blobs.bulkDelete([...keys]);
    await db.assets.delete(asset.id);
    await db.analysis.delete(asset.id);
    await db.capsules
      .filter((c) => c.assetIds.includes(asset.id))
      .modify((c) => {
        c.assetIds = c.assetIds.filter((id) => id !== asset.id);
        c.distilledAssetIds = c.distilledAssetIds.filter((id) => id !== asset.id);
      });
  });
}

export async function deleteAsset(asset: AssetItem): Promise<void> {
  await removeAssetData(asset);
}

export async function deleteAssets(assets: AssetItem[]): Promise<void> {
  if (assets.length === 0) return;
  const ids = new Set(assets.map((a) => a.id));
  const blobKeys = new Set<string>();
  for (const asset of assets) {
    for (const k of asset.localMedia.frameBlobKeys ?? []) blobKeys.add(k);
    if (asset.localMedia.coverBlobKey) blobKeys.add(asset.localMedia.coverBlobKey);
  }
  await db.transaction('rw', [db.assets, db.blobs, db.capsules, db.analysis], async () => {
    if (blobKeys.size > 0) await db.blobs.bulkDelete([...blobKeys]);
    await db.assets.bulkDelete([...ids]);
    await db.analysis.bulkDelete([...ids]);
    await db.capsules
      .filter((c) => c.assetIds.some((id) => ids.has(id)))
      .modify((c) => {
        c.assetIds = c.assetIds.filter((id) => !ids.has(id));
        c.distilledAssetIds = c.distilledAssetIds.filter((id) => !ids.has(id));
      });
  });
}

export async function recollectAsset(asset: AssetItem): Promise<void> {
  await removeAssetData(asset);
  await db.queue.put({
    id: crypto.randomUUID(),
    url: asset.sourceUrl ?? asset.canonicalUrl,
    canonicalUrl: asset.canonicalUrl,
    title: asset.title,
    sourceEntry: sourceEntryOf(asset),
    sourcePath: asset.sourcePath,
    status: 'queued',
    addedAt: new Date().toISOString(),
  });
  await setQueuePaused(false);
  await kickBookmarkQueue();
}

export async function analyzeAssets(assets: AssetItem[]): Promise<number> {
  const count = await enqueueAnalysis(assets);
  if (count > 0) await kickAnalysisQueue();
  return count;
}

export async function restoreFromNoise(asset: AssetItem): Promise<void> {
  await db.assets.update(asset.id, { status: 'ready' });
}

export async function saveUserNote(asset: AssetItem, note: { likes?: string; dislikes?: string }): Promise<void> {
  const likes = note.likes?.trim() || undefined;
  const dislikes = note.dislikes?.trim() || undefined;
  await db.assets.update(asset.id, { userNote: likes || dislikes ? { likes, dislikes } : undefined });
}
