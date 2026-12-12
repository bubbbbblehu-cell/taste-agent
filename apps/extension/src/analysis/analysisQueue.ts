import {
  analyzeAsset,
  assignToCapsules,
  AssetItemSchema,
  MAX_ANALYSIS_IMAGES,
  ModelCallError,
  type AssetItem,
  type ImagePart,
  type ProviderConfig,
} from '@taste-agent/core';
import {
  ANALYSIS_RUN_KEY,
  db,
  getAnalysisPause,
  getModelSettings,
  setAnalysisPause,
  type AnalysisJob,
  type AnalysisRun,
} from '../storage/db';

export const ANALYSIS_ALARM = 'analysis-queue-watchdog';
const CONCURRENCY = 2;

let running = false;
/** A kick arrived mid-run; jobs queued after the workers drained would otherwise wait for the next kick. */
let rerunRequested = false;

async function blobToImagePart(blob: Blob): Promise<ImagePart> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return { mimeType: blob.type || 'image/webp', base64: btoa(binary) };
}

async function loadImages(asset: AssetItem): Promise<ImagePart[]> {
  const keys = asset.localMedia.frameBlobKeys?.length
    ? asset.localMedia.frameBlobKeys
    : asset.localMedia.coverBlobKey
      ? [asset.localMedia.coverBlobKey]
      : [];
  const records = await db.blobs.bulkGet(keys.slice(0, MAX_ANALYSIS_IMAGES));
  return Promise.all(records.filter((r) => r !== undefined).map((r) => blobToImagePart(r!.blob)));
}

async function addRunUsage(inputTokens: number, outputTokens: number): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const record = await db.settings.get(ANALYSIS_RUN_KEY);
    const run = (record?.value as AnalysisRun | undefined) ?? {
      startedAt: new Date().toISOString(),
      inputTokens: 0,
      outputTokens: 0,
    };
    await db.settings.put({
      key: ANALYSIS_RUN_KEY,
      value: { ...run, inputTokens: run.inputTokens + inputTokens, outputTokens: run.outputTokens + outputTokens },
    });
  });
}

class QueueStopped extends Error {}

async function analyzeOne(config: ProviderConfig, job: AnalysisJob): Promise<void> {
  const asset = await db.assets.get(job.assetId);
  if (!asset) {
    await db.analysis.delete(job.assetId);
    return;
  }
  await db.analysis.update(job.assetId, { status: 'running', message: undefined });
  await db.assets.update(asset.id, { status: 'analyzing' });

  try {
    const images = await loadImages(asset);
    if (images.length === 0) throw new Error('素材没有可用的截图');
    const result = await analyzeAsset(config, { asset, images });
    const latest = (await db.assets.get(asset.id)) ?? asset;
    await db.assets.put(
      AssetItemSchema.parse({
        ...latest,
        status: result.status,
        dna: result.dna,
        analysis: {
          provider: config.provider,
          model: config.model,
          analyzedAt: new Date().toISOString(),
          usage: result.usage,
          noiseReason: result.noiseReason,
          limitedPrecision: result.limitedPrecision || undefined,
        },
      } satisfies AssetItem)
    );
    await addRunUsage(result.usage.inputTokens, result.usage.outputTokens);
    await db.analysis.update(job.assetId, { status: 'done', finishedAt: new Date().toISOString() });
  } catch (err) {
    if (err instanceof ModelCallError && err.kind === 'auth') {
      // A rejected key fails every item the same way: stop instead of burning through the queue.
      await db.assets.update(asset.id, { status: job.previousStatus });
      await db.analysis.update(job.assetId, { status: 'queued' });
      await setAnalysisPause({ paused: true, reason: `模型拒绝了请求：${err.message}。请在设置页检查解析模型的 API Key。` });
      throw new QueueStopped();
    }
    const message = err instanceof Error ? err.message : String(err);
    const latest = (await db.assets.get(asset.id)) ?? asset;
    await db.assets.put({
      ...latest,
      status: 'failed',
      analysis: {
        provider: config.provider,
        model: config.model,
        analyzedAt: new Date().toISOString(),
        usage: { inputTokens: 0, outputTokens: 0 },
        ...(latest.analysis ?? {}),
        error: message,
      },
    });
    await db.analysis.update(job.assetId, { status: 'failed', message, finishedAt: new Date().toISOString() });
  }
}

/**
 * After a batch, suggest a home for newly analyzed assets that are not in any
 * capsule yet. Uses the cheap parse model and text only; failures are ignored.
 */
async function suggestCapsulesForNewAssets(config: ProviderConfig, assetIds: string[]): Promise<void> {
  const capsules = await db.capsules.toArray();
  if (capsules.length === 0 || assetIds.length === 0) return;
  const fresh = (await db.assets.bulkGet(assetIds)).filter(
    (a): a is AssetItem => !!a && a.status === 'ready' && a.capsuleIds.length === 0 && !a.capsuleSuggestion
  );
  if (fresh.length === 0) return;
  const allAssets = await db.assets.toArray();
  const byId = new Map(allAssets.map((a) => [a.id, a]));
  try {
    const { assignments } = await assignToCapsules(config, fresh, capsules, (c) =>
      c.assetIds.map((id) => byId.get(id)).filter((a): a is AssetItem => !!a)
    );
    for (const a of assignments) {
      await db.assets.update(a.assetId, { capsuleSuggestion: { capsuleId: a.capsuleId, reason: a.reason } });
    }
  } catch (err) {
    console.warn('[analysis] capsule suggestion skipped:', err);
  }
}

/**
 * Runs queued analysis jobs in the background (two at a time). Safe to call
 * repeatedly; a watchdog alarm resumes the queue if the service worker is
 * terminated mid-run.
 */
export async function runAnalysisQueue(): Promise<void> {
  if (running) {
    rerunRequested = true;
    return;
  }
  running = true;
  rerunRequested = false;
  const finished: string[] = [];
  try {
    await db.analysis.where('status').equals('running').modify({ status: 'queued' });
    const pending = await db.analysis.where('status').equals('queued').count();
    if (pending === 0 || (await getAnalysisPause()).paused) return;

    const config = (await getModelSettings()).parse;
    if (!config.apiKey.trim() || !config.model.trim()) {
      await setAnalysisPause({ paused: true, reason: '还没有配置解析模型，请先在设置页填写 API Key 和模型名。' });
      return;
    }
    await browser.alarms.create(ANALYSIS_ALARM, { periodInMinutes: 1 });

    const claimed = new Set<string>();
    let stopped = false;
    const nextJob = async (): Promise<AnalysisJob | undefined> => {
      const queued = await db.analysis.where('status').equals('queued').sortBy('addedAt');
      const job = queued.find((j) => !claimed.has(j.assetId));
      if (job) claimed.add(job.assetId);
      return job;
    };
    const worker = async () => {
      while (!stopped && !(await getAnalysisPause()).paused) {
        const job = await nextJob();
        if (!job) return;
        try {
          await analyzeOne(config, job);
          finished.push(job.assetId);
        } catch (err) {
          if (err instanceof QueueStopped) stopped = true;
          else throw err;
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    if (!stopped) await suggestCapsulesForNewAssets(config, finished);
  } finally {
    await browser.alarms.clear(ANALYSIS_ALARM);
    running = false;
    if (rerunRequested) void runAnalysisQueue();
  }
}
