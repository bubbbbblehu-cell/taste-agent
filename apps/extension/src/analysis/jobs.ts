import type { AssetItem } from '@taste-agent/core';
import { ANALYSIS_RUN_KEY, db, setAnalysisPause, type AnalysisRun } from '../storage/db';

/** Videos with only a cover image must capture a multi-frame Storyboard before analysis. */
export function needsVideoKeyframes(asset: AssetItem): boolean {
  return asset.mediaType === 'video' && (asset.localMedia.frameBlobKeys?.length ?? 0) < 2;
}

/** Assets that have sufficient media to look at and are not already being analyzed. */
export function canAnalyze(asset: AssetItem): boolean {
  if (asset.status === 'needs_manual' || asset.status === 'analyzing') return false;
  if (needsVideoKeyframes(asset)) return false;
  return !!(asset.localMedia.coverBlobKey || asset.localMedia.frameBlobKeys?.length);
}

/** Never analyzed or last attempt failed; what the "解析 N 条" button targets. */
export function needsAnalysis(asset: AssetItem): boolean {
  return canAnalyze(asset) && (asset.status === 'pending' || asset.status === 'failed');
}

/**
 * Queues assets for analysis. Shared by the workbench and the background; the
 * caller is responsible for kicking the background runner afterwards.
 */
export async function enqueueAnalysis(assets: AssetItem[]): Promise<number> {
  const eligible = assets.filter(canAnalyze);
  if (eligible.length === 0) return 0;
  const now = Date.now();
  await db.transaction('rw', db.analysis, db.settings, async () => {
    const active = await db.analysis.where('status').anyOf('queued', 'running').count();
    if (active === 0) {
      const run: AnalysisRun = {
        startedAt: new Date(now).toISOString(),
        inputTokens: 0,
        outputTokens: 0,
        suggestAfterAnalysis: true,
      };
      await db.settings.put({ key: ANALYSIS_RUN_KEY, value: run });
    }
    await db.analysis.bulkPut(
      eligible.map((asset, i) => ({
        assetId: asset.id,
        status: 'queued' as const,
        previousStatus: asset.status,
        addedAt: new Date(now + i).toISOString(),
      }))
    );
  });
  await setAnalysisPause({ paused: false });
  return eligible.length;
}

/** Drops jobs that have not started; running ones finish normally. */
export async function cancelQueuedAnalysis(): Promise<void> {
  await db.analysis.where('status').equals('queued').delete();
}

export async function clearFinishedAnalysis(): Promise<void> {
  await db.analysis.where('status').anyOf('done', 'failed').delete();
}
