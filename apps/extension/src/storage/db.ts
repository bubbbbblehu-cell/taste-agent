import Dexie, { type Table } from 'dexie';
import {
  CuratorScheduleSchema,
  DEFAULT_CURATOR_SCHEDULE,
  DEFAULT_CURATOR_SOURCES,
  DEFAULT_HARVEST_FILTER_SETTINGS,
  DEFAULT_MODEL_SETTINGS,
  HarvestFilterSettingsSchema,
  MAX_USAGE_LOG_ENTRIES,
  ModelSettingsSchema,
  TrialSettingsSchema,
  UsageLogEntrySchema,
  UsageTotalsSchema,
  estimateCostUsd,
  trialModelSettings,
  type AssetItem,
  type CalibrationSession,
  type CuratorCandidate,
  type CuratorFeedback,
  type CuratorSchedule,
  type CuratorSource,
  type HarvestFilterSettings,
  type ModelSettings,
  type ProviderConfig,
  type SourceEntry,
  type TasteCapsule,
  type TokenUsage,
  type TrialSettings,
  type UsageLogEntry,
  type UsageOperation,
  type UsageTotals,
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
  /** Carried onto the asset; absent on items queued before entries were tracked (= bookmark). */
  sourceEntry?: SourceEntry;
  sourcePath?: string[];
  status: QueueStatus;
  message?: string;
  assetId?: string;
  addedAt: string;
  finishedAt?: string;
}

export type AnalysisJobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface AnalysisJob {
  /** One job per asset; re-queuing an asset overwrites its previous job. */
  assetId: string;
  status: AnalysisJobStatus;
  /** Asset status to restore if the job is cancelled before it runs. */
  previousStatus: AssetItem['status'];
  message?: string;
  addedAt: string;
  finishedAt?: string;
}

export class TasteAgentDB extends Dexie {
  assets!: Table<AssetItem, string>;
  capsules!: Table<TasteCapsule, string>;
  blobs!: Table<MediaBlobRecord, string>;
  settings!: Table<SettingRecord, string>;
  queue!: Table<QueueItem, string>;
  analysis!: Table<AnalysisJob, string>;
  usageLog!: Table<UsageLogEntry, string>;
  curatorSources!: Table<CuratorSource, string>;
  curatorCandidates!: Table<CuratorCandidate, string>;
  curatorFeedback!: Table<CuratorFeedback, string>;
  calibrationSessions!: Table<CalibrationSession, string>;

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
    this.version(3).stores({
      analysis: 'assetId, status, addedAt',
    });
    this.version(4).stores({
      usageLog: 'id, at, operation, model',
    });
    this.version(5).stores({
      curatorSources: 'id, kind, enabled',
      curatorCandidates: 'id, runId, status, canonicalUrl, createdAt',
      curatorFeedback: 'id, &canonicalUrl, verdict, createdAt',
    });
    this.version(6).stores({
      calibrationSessions: 'id, capsuleId, createdAt',
    });
  }
}

const RETIRED_BUILTIN_SOURCE_IDS = [
  'src_godly',
  'src_siteinspire',
  'src_hoverstates',
  'src_itsnicethat',
  'src_minimalissimo',
  'src_designboom',
  'src_colossal',
  'src_bpando',
];

const CURATOR_SOURCES_VERSION_KEY = 'curatorSourcesVersion';
const CURRENT_CURATOR_SOURCES_VERSION = 2;

export async function ensureDefaultCuratorSources(): Promise<CuratorSource[]> {
  const [existing, verRecord] = await Promise.all([
    db.curatorSources.toArray(),
    db.settings.get(CURATOR_SOURCES_VERSION_KEY),
  ]);
  const version = typeof verRecord?.value === 'number' ? verRecord.value : 0;

  if (existing.length === 0) {
    await db.transaction('rw', [db.curatorSources, db.settings], async () => {
      await db.curatorSources.bulkPut(DEFAULT_CURATOR_SOURCES);
      await db.settings.put({ key: CURATOR_SOURCES_VERSION_KEY, value: CURRENT_CURATOR_SOURCES_VERSION });
    });
    return DEFAULT_CURATOR_SOURCES;
  }

  const hasBuiltins = existing.some((s) => s.builtin);
  if (hasBuiltins && version < CURRENT_CURATOR_SOURCES_VERSION) {
    const existingIds = new Set(existing.map((s) => s.id));
    const missingBuiltins = DEFAULT_CURATOR_SOURCES.filter((s) => !existingIds.has(s.id));
    await db.transaction('rw', [db.curatorSources, db.settings], async () => {
      await db.curatorSources.bulkDelete(RETIRED_BUILTIN_SOURCE_IDS);
      if (missingBuiltins.length > 0) await db.curatorSources.bulkPut(missingBuiltins);
      await db.settings.put({ key: CURATOR_SOURCES_VERSION_KEY, value: CURRENT_CURATOR_SOURCES_VERSION });
    });
    return db.curatorSources.toArray();
  }
  return existing;
}

const CURATOR_SEEN_KEY = 'curatorSeenUrls';
const SEEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export async function getSeenCuratorUrls(): Promise<Set<string>> {
  const record = await db.settings.get(CURATOR_SEEN_KEY);
  const map = (record?.value && typeof record.value === 'object' ? record.value : {}) as Record<string, number>;
  const cutoff = Date.now() - SEEN_TTL_MS;
  const active = new Set<string>();
  for (const [url, ts] of Object.entries(map)) {
    if (typeof ts === 'number' && ts >= cutoff) active.add(url);
  }
  return active;
}

export async function markCuratorUrlsSeen(urls: readonly string[]): Promise<void> {
  if (urls.length === 0) return;
  const record = await db.settings.get(CURATOR_SEEN_KEY);
  const existing = (record?.value && typeof record.value === 'object' ? record.value : {}) as Record<string, number>;
  const now = Date.now();
  const cutoff = now - SEEN_TTL_MS;
  const pruned: Record<string, number> = {};
  for (const [u, ts] of Object.entries(existing)) {
    if (typeof ts === 'number' && ts >= cutoff) pruned[u] = ts;
  }
  for (const u of urls) pruned[u] = now;
  await db.settings.put({ key: CURATOR_SEEN_KEY, value: pruned });
}

export const CURATOR_SCHEDULE_KEY = 'curatorSchedule';

export async function getCuratorSchedule(): Promise<CuratorSchedule> {
  const record = await db.settings.get(CURATOR_SCHEDULE_KEY);
  const parsed = CuratorScheduleSchema.safeParse(record?.value);
  return parsed.success ? parsed.data : DEFAULT_CURATOR_SCHEDULE;
}

export async function saveCuratorSchedule(value: CuratorSchedule): Promise<void> {
  await db.settings.put({ key: CURATOR_SCHEDULE_KEY, value: CuratorScheduleSchema.parse(value) });
}

export const db = new TasteAgentDB();

const MODEL_SETTINGS_KEY = 'modelSettings';
const TRIAL_SETTINGS_KEY = 'trialModelSettings';
export const QUEUE_PAUSED_KEY = 'bookmarkQueuePaused';

function ownModelSettings(value: unknown): ModelSettings {
  const parsed = ModelSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_MODEL_SETTINGS;
}

export async function getOwnModelSettings(): Promise<ModelSettings> {
  return ownModelSettings((await db.settings.get(MODEL_SETTINGS_KEY))?.value);
}

export async function getTrialSettings(): Promise<TrialSettings | undefined> {
  const parsed = TrialSettingsSchema.safeParse((await db.settings.get(TRIAL_SETTINGS_KEY))?.value);
  return parsed.success ? parsed.data : undefined;
}

export async function getModelSettings(): Promise<ModelSettings> {
  const [own, trial] = await db.settings.bulkGet([MODEL_SETTINGS_KEY, TRIAL_SETTINGS_KEY]);
  const parsed = TrialSettingsSchema.safeParse(trial?.value);
  return parsed.success && parsed.data.active ? trialModelSettings(parsed.data) : ownModelSettings(own?.value);
}

export async function saveModelSettings(value: ModelSettings): Promise<void> {
  await db.transaction('rw', db.settings, async () => {
    const trial = await getTrialSettings();
    await db.settings.put({ key: MODEL_SETTINGS_KEY, value: ModelSettingsSchema.parse(value) });
    if (trial?.active) await saveTrialSettings({ ...trial, active: false });
  });
}

export async function saveTrialSettings(value: TrialSettings): Promise<void> {
  await db.settings.put({ key: TRIAL_SETTINGS_KEY, value: TrialSettingsSchema.parse(value) });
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

export const ANALYSIS_PAUSED_KEY = 'analysisPaused';
export const AUTO_ANALYZE_KEY = 'autoAnalyze';
export const ANALYSIS_RUN_KEY = 'analysisRun';
export const HARVEST_FILTER_KEY = 'harvestFilterSettings';
export const USAGE_TOTALS_KEY = 'usageTotals';

export const ZERO_USAGE_TOTALS: UsageTotals = {
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  estimatedCostUsd: 0,
};

export async function getUsageTotals(): Promise<UsageTotals> {
  const record = await db.settings.get(USAGE_TOTALS_KEY);
  const parsed = UsageTotalsSchema.safeParse(record?.value);
  return parsed.success ? parsed.data : ZERO_USAGE_TOTALS;
}

export async function recordTokenUsage(input: {
  operation: UsageOperation;
  label: string;
  config: ProviderConfig;
  usage: TokenUsage;
  assetId?: string;
  capsuleId?: string;
}): Promise<void> {
  const usd = estimateCostUsd(input.config, input.usage);
  const entry = UsageLogEntrySchema.parse({
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    operation: input.operation,
    label: input.label.trim().slice(0, 240) || '未命名操作',
    provider: input.config.provider,
    model: input.config.model,
    inputTokens: Math.max(0, Math.round(input.usage.inputTokens)),
    outputTokens: Math.max(0, Math.round(input.usage.outputTokens)),
    estimatedCostUsd: usd !== null ? usd : undefined,
    assetId: input.assetId,
    capsuleId: input.capsuleId,
  });

  await db.transaction('rw', [db.usageLog, db.settings], async () => {
    await db.usageLog.put(entry);
    const current = await getUsageTotals();
    await db.settings.put({
      key: USAGE_TOTALS_KEY,
      value: UsageTotalsSchema.parse({
        calls: current.calls + 1,
        inputTokens: current.inputTokens + entry.inputTokens,
        outputTokens: current.outputTokens + entry.outputTokens,
        estimatedCostUsd: current.estimatedCostUsd + (entry.estimatedCostUsd ?? 0),
      }),
    });
    const count = await db.usageLog.count();
    if (count > MAX_USAGE_LOG_ENTRIES) {
      const stale = await db.usageLog.orderBy('at').limit(count - MAX_USAGE_LOG_ENTRIES).primaryKeys();
      if (stale.length > 0) await db.usageLog.bulkDelete(stale);
    }
  });
}

export async function clearTokenUsage(): Promise<void> {
  await db.transaction('rw', [db.usageLog, db.settings], async () => {
    await db.usageLog.clear();
    await db.settings.put({ key: USAGE_TOTALS_KEY, value: ZERO_USAGE_TOTALS });
  });
}

export async function getHarvestFilterSettings(): Promise<HarvestFilterSettings> {
  const record = await db.settings.get(HARVEST_FILTER_KEY);
  const parsed = HarvestFilterSettingsSchema.safeParse(record?.value);
  return parsed.success ? parsed.data : DEFAULT_HARVEST_FILTER_SETTINGS;
}

export async function saveHarvestFilterSettings(value: HarvestFilterSettings): Promise<void> {
  await db.settings.put({ key: HARVEST_FILTER_KEY, value: HarvestFilterSettingsSchema.parse(value) });
}

/** Why the analysis queue stopped on its own (e.g. a rejected API key); null when running or paused by the user. */
export interface AnalysisPause {
  paused: boolean;
  reason?: string;
}

export async function getAnalysisPause(): Promise<AnalysisPause> {
  const record = await db.settings.get(ANALYSIS_PAUSED_KEY);
  const value = record?.value as AnalysisPause | undefined;
  return value?.paused ? value : { paused: false };
}

export async function setAnalysisPause(value: AnalysisPause): Promise<void> {
  await db.settings.put({ key: ANALYSIS_PAUSED_KEY, value });
}

export async function getAutoAnalyze(): Promise<boolean> {
  return (await db.settings.get(AUTO_ANALYZE_KEY))?.value === true;
}

export async function setAutoAnalyze(enabled: boolean): Promise<void> {
  await db.settings.put({ key: AUTO_ANALYZE_KEY, value: enabled });
}

/** Totals for the current batch, shown in the progress bar. */
export interface AnalysisRun {
  startedAt: string;
  inputTokens: number;
  outputTokens: number;
  suggestAfterAnalysis?: true;
}
