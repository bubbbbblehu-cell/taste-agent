import { AssetItemSchema, type AssetItem } from '@taste-agent/core';
import { enqueueAnalysis, needsAnalysis } from '../analysis/jobs';
import { kickAnalysisQueue } from '../messages';
import { db, getAutoAnalyze, type MediaBlobRecord } from '../storage/db';
import type { CompressedImage } from './image';

export function mediaRecord(assetId: string, frame: CompressedImage, index = 0): MediaBlobRecord {
  return {
    key: `${assetId}:frame:${index}`,
    mimeType: 'image/webp',
    blob: frame.blob,
    width: frame.width,
    height: frame.height,
    createdAt: new Date().toISOString(),
  };
}

export async function saveCapture(
  input: AssetItem,
  media: MediaBlobRecord[],
  capsuleId?: string,
  updateExisting = false,
  replaceMedia = false,
): Promise<{ asset: AssetItem; duplicate: boolean; refreshed?: boolean }> {
  const result = await db.transaction('rw', db.assets, db.blobs, db.capsules, async () => {
    const existing = await db.assets.where('canonicalUrl').equals(input.canonicalUrl).first();
    if (existing && !updateExisting && !replaceMedia) return { asset: existing, duplicate: true };
    const capsule = capsuleId ? await db.capsules.get(capsuleId) : undefined;
    if (capsuleId && !capsule) throw new Error('所选胶囊已删除，请重新选择');
    const refreshing = !!existing && replaceMedia && existing.status !== 'needs_manual';
    const replace = !existing || existing.status === 'needs_manual' || refreshing;
    const records = replace && existing
      ? media.map((record, index) => ({ ...record, key: `${existing.id}:frame:${index}` }))
      : media;
    const localMedia = replace ? {
      coverBlobKey: records[0]?.key,
      frameBlobKeys: records.map(({ key }) => key),
    } : existing.localMedia;
    const merged = refreshing
      ? {
          ...existing,
          title: input.title || existing.title,
          sourceUrl: input.sourceUrl ?? existing.sourceUrl,
          rawWebTokens: input.rawWebTokens ?? existing.rawWebTokens,
          capturedAt: input.capturedAt,
        }
      : replace
        ? { ...existing, ...input, id: existing?.id ?? input.id }
        : existing;
    const asset = AssetItemSchema.parse({
      ...merged,
      localMedia,
      userNote: input.userNote ?? existing?.userNote,
      capsuleIds: [...new Set([...(existing?.capsuleIds ?? []), ...(capsule ? [capsule.id] : [])])],
    });
    if (capsule && !capsule.assetIds.includes(asset.id)) {
      await db.capsules.update(capsule.id, {
        assetIds: [...capsule.assetIds, asset.id],
        updatedAt: new Date().toISOString(),
      });
    }
    if (refreshing) {
      await db.blobs.where('key').startsWith(`${existing.id}:frame:`).delete();
    }
    if (replace && records.length) await db.blobs.bulkPut(records);
    await db.assets.put(asset);
    return { asset, duplicate: !replace, refreshed: refreshing || undefined };
  });
  if (!result.duplicate) {
    try {
      if (await getAutoAnalyze() && needsAnalysis(result.asset)) {
        if (await enqueueAnalysis([result.asset])) await kickAnalysisQueue();
      }
    } catch (error) {
      console.warn('[taste-agent] Could not queue automatic analysis', error);
    }
  }
  return result;
}
