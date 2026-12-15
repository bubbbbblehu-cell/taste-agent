import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  DEFAULT_CURATOR_SCHEDULE,
  inferCuratorSource,
  type CuratorCandidate,
  type CuratorSchedule,
  type CuratorScheduleFrequency,
  type CuratorSource,
  type TasteCapsule,
} from '@taste-agent/core';
import {
  dismissCandidate,
  runCuratorDiscovery,
  saveCandidateToLibrary,
  type CuratorProgress,
  type CuratorRunOutput,
} from '../curator/runner';
import {
  db,
  ensureDefaultCuratorSources,
  getCuratorSchedule,
  saveCuratorSchedule,
} from '../storage/db';
import { CalibrationModal } from './CalibrationModal';
import { Button, formatTokens, hostOf, useBlobUrl } from './ui';

const SCHEDULE_OPTIONS: Array<{ value: CuratorScheduleFrequency; label: string }> = [
  { value: 'off', label: 'Auto: Off' },
  { value: 'daily', label: 'Auto: Daily' },
  { value: '3days', label: 'Auto: 3 Days' },
  { value: 'weekly', label: 'Auto: Weekly' },
];

const QUICK_DISLIKE_REASONS = ['太像通用模板', '太花哨杂乱', '配色不合', '风格不搭'];

const KIND_LABEL: Record<CuratorSource['kind'], string> = {
  rss: 'RSS',
  arena_channel: 'Are.na',
  gallery_html: '画廊',
};

const ARCHETYPE_LABEL: Record<string, string> = {
  showcase: '展示舞台',
  editorial: '编辑专刊',
  product_app: '工具应用',
  marketing: '品牌落地页',
  graphic: '平面视觉',
};

function CandidateCard({
  candidate,
  capsules,
  defaultCapsuleId,
  onSaved,
}: {
  candidate: CuratorCandidate;
  capsules: TasteCapsule[];
  defaultCapsuleId: string;
  onSaved: () => void;
}) {
  const blobUrl = useBlobUrl(candidate.previewBlobKey);
  const imgSrc = blobUrl || candidate.imageUrl;
  const [targetCapsuleId, setTargetCapsuleId] = useState(candidate.targetCapsuleId || defaultCapsuleId);
  const [deepCapture, setDeepCapture] = useState(candidate.mode !== 'resurface');
  const [saving, setSaving] = useState(false);
  const [dislikeOpen, setDislikeOpen] = useState(false);
  const [dislikeReason, setDislikeReason] = useState('');

  const isResurface = candidate.mode === 'resurface';
  const isSaved = candidate.status === 'saved';

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveCandidateToLibrary(candidate, {
        capsuleId: targetCapsuleId || undefined,
        enqueueDeepCapture: deepCapture && !isResurface,
      });
      onSaved();
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    await dismissCandidate(candidate, 'skipped');
  };

  const handleDislike = async (reasonText: string) => {
    await dismissCandidate(candidate, 'disliked', reasonText);
    setDislikeOpen(false);
    setDislikeReason('');
  };

  return (
    <article className="group flex flex-col border border-line bg-paper">
      <a
        href={candidate.url}
        target="_blank"
        rel="noopener noreferrer"
        className="relative block aspect-[16/10] w-full overflow-hidden border-b border-line bg-[#EAE8E3]"
      >
        {imgSrc ? (
          <img
            src={imgSrc}
            alt={candidate.title}
            loading="lazy"
            className="h-full w-full object-cover object-top transition-opacity duration-200 group-hover:opacity-90"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center px-6 text-center text-[13px] text-faint">
            {candidate.title}
          </div>
        )}
        <span
          className={[
            'absolute left-3 top-3 px-2 py-0.5 text-[11px] font-medium tracking-[0.02em]',
            isResurface ? 'bg-accent text-white' : 'bg-ink/85 text-white',
          ].join(' ')}
        >
          {isResurface ? '旧藏唤醒' : candidate.sourceName}
        </span>
        <span className="absolute right-3 top-3 bg-paper/95 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-ink">
          {candidate.matchScore.toFixed(1)}/10
        </span>
      </a>

      <div className="flex flex-1 flex-col gap-3 p-5">
        <div className="min-w-0">
          <div className="flex items-start justify-between gap-3">
            <a
              href={candidate.url}
              target="_blank"
              rel="noopener noreferrer"
              className="line-clamp-1 text-[15px] font-semibold leading-snug text-ink hover:underline"
              title={candidate.title}
            >
              {candidate.title}
            </a>
            <a
              href={candidate.url}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 text-[12px] text-faint hover:text-ink"
              title="在新标签页打开原出处"
            >
              ↗
            </a>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-faint">
            <span>{hostOf(candidate.url)}</span>
            {candidate.surfaceArchetype && (
              <>
                <span>·</span>
                <span>{ARCHETYPE_LABEL[candidate.surfaceArchetype] ?? candidate.surfaceArchetype}</span>
              </>
            )}
          </div>
        </div>

        <p className="text-[13px] leading-relaxed text-ink/85">{candidate.reason}</p>

        {candidate.matchedPrinciples.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {candidate.matchedPrinciples.map((p) => (
              <span
                key={p}
                className="border border-line bg-stage px-2 py-0.5 text-[11px] text-muted"
              >
                {p}
              </span>
            ))}
          </div>
        )}

        <div className="mt-auto border-t border-line pt-3.5">
          {isSaved ? (
            <div className="flex items-center justify-between text-[12px] text-ink">
              <span className="font-medium">已收入作品库 ✓</span>
              <span className="text-faint">可在作品库或胶囊中查看</span>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center gap-2">
                <select
                  aria-label="收入目标胶囊"
                  value={targetCapsuleId}
                  onChange={(e) => setTargetCapsuleId(e.target.value)}
                  className="min-w-0 flex-1 rounded-[2px] border border-line bg-stage px-2.5 py-1.5 text-[12px] text-ink focus:border-ink focus:outline-none"
                >
                  <option value="">{isResurface ? '选择要加入的胶囊' : '仅收入作品库'}</option>
                  {capsules.map((c) => (
                    <option key={c.id} value={c.id}>
                      胶囊：{c.name}
                    </option>
                  ))}
                </select>
                <Button
                  variant="primary"
                  className="px-3 py-1.5 text-[12px]"
                  disabled={saving || (isResurface && !targetCapsuleId)}
                  onClick={() => void handleSave()}
                >
                  {saving ? '保存中…' : isResurface ? '加入胶囊' : '收入库中'}
                </Button>
              </div>

              <div className="flex items-center justify-between gap-2 text-[12px]">
                {!isResurface ? (
                  <label className="flex cursor-pointer items-center gap-1.5 text-faint hover:text-ink">
                    <input
                      type="checkbox"
                      checked={deepCapture}
                      onChange={(e) => setDeepCapture(e.target.checked)}
                      className="accent-ink"
                    />
                    <span>后台深度采集真实 CSS</span>
                  </label>
                ) : (
                  <span className="text-[11px] text-faint">本机已有完整解析结果</span>
                )}
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleSkip()}
                    className="text-faint hover:text-ink"
                  >
                    跳过
                  </button>
                  {!isResurface && (
                    <button
                      type="button"
                      onClick={() => setDislikeOpen((v) => !v)}
                      className="text-faint hover:text-accent"
                    >
                      避雷
                    </button>
                  )}
                </div>
              </div>

              {dislikeOpen && (
                <div className="flex flex-col gap-2 border border-line bg-stage p-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {QUICK_DISLIKE_REASONS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => void handleDislike(r)}
                        className="border border-line bg-paper px-2 py-0.5 text-[11px] text-muted hover:border-accent hover:text-accent"
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={dislikeReason}
                      onChange={(e) => setDislikeReason(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleDislike(dislikeReason);
                      }}
                      placeholder="或输入一句避雷原因（可选）"
                      className="min-w-0 flex-1 rounded-[2px] border border-line bg-paper px-2 py-1 text-[12px] text-ink focus:border-ink focus:outline-none"
                    />
                    <Button className="px-2.5 py-1 text-[12px]" onClick={() => void handleDislike(dislikeReason)}>
                      确认
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

export function CuratorView({
  initialCapsuleId,
  autoTriggerKey,
  onOpenSettings,
}: {
  initialCapsuleId?: string;
  autoTriggerKey?: number;
  onOpenSettings: () => void;
}) {
  const [selectedCapsuleIds, setSelectedCapsuleIds] = useState<string[]>(
    initialCapsuleId ? [initialCapsuleId] : []
  );
  const [sceneQuery, setSceneQuery] = useState('');
  const [includeResurface, setIncludeResurface] = useState(true);
  const [enableWebSearch, setEnableWebSearch] = useState(true);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<CuratorProgress | null>(null);
  const [lastRun, setLastRun] = useState<CuratorRunOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<'none' | 'sources' | 'feedback'>('none');
  const [newSourceUrl, setNewSourceUrl] = useState('');
  const [newSourceName, setNewSourceName] = useState('');
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const lastAutoTriggerRef = useRef<number>(0);

  useEffect(() => {
    void ensureDefaultCuratorSources();
  }, []);

  useEffect(() => {
    if (initialCapsuleId) {
      setSelectedCapsuleIds([initialCapsuleId]);
    }
  }, [initialCapsuleId, autoTriggerKey]);

  const schedule = useLiveQuery(() => getCuratorSchedule(), [], DEFAULT_CURATOR_SCHEDULE);
  const capsules = useLiveQuery(() => db.capsules.orderBy('updatedAt').reverse().toArray(), [], []);
  const sources = useLiveQuery(() => db.curatorSources.toArray(), [], []);
  const candidates = useLiveQuery(
    () =>
      db.curatorCandidates
        .where('status')
        .anyOf('pending', 'saved')
        .toArray()
        .then((rows) => rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.matchScore - a.matchScore)),
    [],
    []
  );
  const dislikes = useLiveQuery(
    () =>
      db.curatorFeedback
        .where('verdict')
        .equals('disliked')
        .reverse()
        .sortBy('createdAt'),
    [],
    []
  );

  const enabledCount = sources.filter((s) => s.enabled).length;
  const visibleCandidates = candidates.filter((c) => c.status === 'pending' || c.status === 'saved');

  const toggleCapsule = (id: string) => {
    setSelectedCapsuleIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleRun = async (overrideCapsuleIds?: string[]) => {
    const capIds = overrideCapsuleIds ?? selectedCapsuleIds;
    setError(null);
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await runCuratorDiscovery({
        capsuleIds: capIds,
        sceneQuery: sceneQuery.trim() || undefined,
        includeResurface,
        enableWebSearch,
        onProgress: setProgress,
        signal: controller.signal,
      });
      setLastRun(result);
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  };

  useEffect(() => {
    if (autoTriggerKey && autoTriggerKey !== lastAutoTriggerRef.current && initialCapsuleId) {
      lastAutoTriggerRef.current = autoTriggerKey;
      void handleRun([initialCapsuleId]);
    }
  }, [autoTriggerKey, initialCapsuleId]);

  const handleScheduleChange = async (frequency: CuratorScheduleFrequency) => {
    const next: CuratorSchedule = {
      ...schedule,
      frequency,
      capsuleId: selectedCapsuleIds[0] || undefined,
    };
    await saveCuratorSchedule(next);
  };

  const handleAddSource = async () => {
    setSourceError(null);
    try {
      const inferred = inferCuratorSource(newSourceUrl, newSourceName);
      const dup = sources.find((s) => s.url === inferred.url);
      if (dup) {
        setSourceError('这个信源已经在列表中了。');
        return;
      }
      await db.curatorSources.put({
        id: `src_${crypto.randomUUID().slice(0, 8)}`,
        name: inferred.name,
        url: inferred.url,
        kind: inferred.kind,
        tags: [],
        enabled: true,
        builtin: false,
      });
      setNewSourceUrl('');
      setNewSourceName('');
    } catch (err) {
      setSourceError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-8">
      {/* Editorial Header */}
      <section className="flex flex-col gap-6 border-b border-line pb-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.08em] text-faint">TASTE FEED · LOCAL DISCOVERY</p>
            <h1 className="mt-1.5 text-[28px] font-bold leading-tight tracking-[-0.02em] text-ink">
              Taste Feed
            </h1>
            <p className="mt-1.5 max-w-2xl text-[14px] text-muted">
              100% 在本机从公开设计信源找参考：直接勾一勾依据的胶囊（可选填具体需求），先零 Token 初筛再去重看图精挑。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              className="px-3 py-1.5 text-[12px]"
              onClick={() => setCalibrating(true)}
            >
              A/B 校准
            </Button>
            <select
              aria-label="自动更新频率"
              value={schedule.frequency}
              onChange={(e) => void handleScheduleChange(e.target.value as CuratorScheduleFrequency)}
              className="rounded-[2px] border border-line bg-paper px-2.5 py-1.5 text-[12px] text-ink focus:border-ink focus:outline-none"
            >
              {SCHEDULE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <Button
              className="px-3 py-1.5 text-[12px]"
              variant={panel === 'sources' ? 'primary' : 'secondary'}
              onClick={() => setPanel((p) => (p === 'sources' ? 'none' : 'sources'))}
            >
              公开信源 ({enabledCount}/{sources.length})
            </Button>
            <Button
              className="px-3 py-1.5 text-[12px]"
              variant={panel === 'feedback' ? 'primary' : 'secondary'}
              onClick={() => setPanel((p) => (p === 'feedback' ? 'none' : 'feedback'))}
            >
              避雷记忆 ({dislikes.length})
            </Button>
          </div>
        </div>

        {/* Unified Discovery Control Bar */}
        <div className="flex flex-col gap-4 border border-line bg-paper p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <input
              type="text"
              value={sceneQuery}
              onChange={(e) => setSceneQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !running) void handleRun();
              }}
              placeholder="输入具体需求（选填，留空则纯按所选胶囊品味推荐，例如：极简暗黑工具工作台，不要渐变）"
              className="min-w-0 flex-1 rounded-[2px] border border-line bg-stage px-3 py-2 text-[13px] text-ink focus:border-ink focus:outline-none"
            />
            {running ? (
              <Button onClick={() => abortRef.current?.abort()}>Stop</Button>
            ) : (
              <Button variant="primary" className="px-5" onClick={() => void handleRun()}>
                Discover
              </Button>
            )}
          </div>

          {/* Checkable Capsules + Resurface Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3.5 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-faint">按胶囊筛选：</span>
              <button
                type="button"
                aria-pressed={selectedCapsuleIds.length === 0}
                onClick={() => setSelectedCapsuleIds([])}
                className={[
                  'rounded-[2px] border px-2.5 py-1 transition-colors',
                  selectedCapsuleIds.length === 0
                    ? 'border-ink bg-ink text-white'
                    : 'border-line bg-stage text-muted hover:border-ink hover:text-ink',
                ].join(' ')}
              >
                全部品味
              </button>
              {capsules.map((cap) => {
                const checked = selectedCapsuleIds.includes(cap.id);
                return (
                  <label
                    key={cap.id}
                    className={[
                      'flex cursor-pointer items-center gap-1.5 rounded-[2px] border px-2.5 py-1 transition-colors',
                      checked
                        ? 'border-ink bg-ink text-white'
                        : 'border-line bg-stage text-muted hover:border-ink hover:text-ink',
                    ].join(' ')}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleCapsule(cap.id)}
                      className="h-3 w-3 accent-accent"
                    />
                    <span>{cap.name}</span>
                  </label>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[12px]">
              <label className="flex cursor-pointer items-center gap-1.5 text-muted hover:text-ink">
                <input
                  type="checkbox"
                  checked={enableWebSearch}
                  onChange={(e) => setEnableWebSearch(e.target.checked)}
                  className="accent-ink"
                />
                <span>联网搜索全网</span>
              </label>
              <label className="flex cursor-pointer items-center gap-1.5 text-muted hover:text-ink">
                <input
                  type="checkbox"
                  checked={includeResurface}
                  onChange={(e) => setIncludeResurface(e.target.checked)}
                  className="accent-ink"
                />
                <span>混入旧藏唤醒</span>
              </label>
              {schedule.lastAutoRunAt && (
                <span className="text-[11px] text-faint">
                  上次更新：{new Date(schedule.lastAutoRunAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  {schedule.lastAutoError ? `（自动运行异常：${schedule.lastAutoError}）` : ''}
                </span>
              )}
            </div>
          </div>

          {running && progress && (
            <div className="flex items-center gap-2.5 text-[12px] text-muted">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
              <span>{progress.message}</span>
            </div>
          )}

          {!running && lastRun && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted">
              {lastRun.emptyNotice ? (
                <span>{lastRun.emptyNotice}</span>
              ) : (
                <>
                  <span>
                    {lastRun.webSearchCount > 0 ? `全网搜到 ${lastRun.webSearchCount} 个 + ` : ''}
                    公开源成功 {lastRun.fetchedSources}
                    {lastRun.failedSources > 0 ? `（${lastRun.failedSources} 个超时已跳过）` : ''}
                  </span>
                  <span>·</span>
                  <span>
                    候选 {lastRun.rawCount} → 去重初筛 {lastRun.prefilteredCount} → 看图精选 {lastRun.pickedCount}
                    {lastRun.resurfacedCount > 0 ? ` + ${lastRun.resurfacedCount} 条旧藏唤醒` : ''}
                  </span>
                  <span>·</span>
                  <span className="font-mono">
                    消耗 {formatTokens(lastRun.usage.inputTokens + lastRun.usage.outputTokens)} tokens
                  </span>
                  {lastRun.webSearchNote && (
                    <span className="text-faint">（联网提示：{lastRun.webSearchNote}）</span>
                  )}
                </>
              )}
            </div>
          )}

          {error && (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-accent/40 bg-accent/5 px-3.5 py-2.5 text-[13px] text-accent">
              <span>{error}</span>
              {error.includes('API Key') && (
                <Button className="px-3 py-1 text-[12px]" onClick={onOpenSettings}>
                  前往设置
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Source Manager Drawer */}
        {panel === 'sources' && (
          <div className="flex flex-col gap-4 border border-line bg-paper p-5">
            <div className="flex items-baseline justify-between gap-4">
              <h2 className="text-[14px] font-semibold text-ink">高纯度公开设计信源</h2>
              <span className="text-[12px] text-faint">支持任意 RSS、Are.na 公开频道或设计展示站 URL</span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {sources.map((src) => (
                <div
                  key={src.id}
                  className="flex items-start justify-between gap-3 border border-line bg-stage px-3.5 py-2.5"
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={src.enabled}
                      onChange={(e) => void db.curatorSources.update(src.id, { enabled: e.target.checked })}
                      className="mt-0.5 accent-ink"
                    />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-ink">{src.name}</span>
                        <span className="border border-line bg-paper px-1.5 py-0.2 text-[10px] text-faint">
                          {KIND_LABEL[src.kind]}
                        </span>
                      </div>
                      {src.description && <p className="mt-0.5 text-[11px] text-faint">{src.description}</p>}
                      {src.lastError && (
                        <p className="mt-0.5 text-[11px] text-accent">上次拉取异常：{src.lastError}</p>
                      )}
                    </div>
                  </label>
                  {!src.builtin && (
                    <button
                      type="button"
                      onClick={() => void db.curatorSources.delete(src.id)}
                      className="text-[11px] text-faint hover:text-accent"
                    >
                      删除
                    </button>
                  )}
                </div>
              ))}
            </div>
            <div className="flex flex-col gap-2 border-t border-line pt-3.5 sm:flex-row">
              <input
                type="url"
                value={newSourceUrl}
                onChange={(e) => setNewSourceUrl(e.target.value)}
                placeholder="粘贴 RSS 链接、Are.na 频道链接（如 https://www.are.na/user/slug）或设计站 URL"
                className="min-w-0 flex-1 rounded-[2px] border border-line bg-stage px-3 py-1.5 text-[12px] text-ink focus:border-ink focus:outline-none"
              />
              <input
                type="text"
                value={newSourceName}
                onChange={(e) => setNewSourceName(e.target.value)}
                placeholder="名称（选填）"
                className="rounded-[2px] border border-line bg-stage px-3 py-1.5 text-[12px] text-ink focus:border-ink focus:outline-none sm:w-40"
              />
              <Button className="px-3 py-1.5 text-[12px]" onClick={() => void handleAddSource()}>
                添加信源
              </Button>
            </div>
            {sourceError && <p className="text-[12px] text-accent">{sourceError}</p>}
          </div>
        )}

        {/* Negative Feedback Memory Drawer */}
        {panel === 'feedback' && (
          <div className="flex flex-col gap-3 border border-line bg-paper p-5">
            <div className="flex items-baseline justify-between">
              <h2 className="text-[14px] font-semibold text-ink">已记住的避雷反馈</h2>
              <span className="text-[12px] text-faint">每次策展都会自动注入这些负样本，避免再推同类风格</span>
            </div>
            {dislikes.length === 0 ? (
              <p className="text-[13px] text-faint">还没有避雷记录。看到不喜欢的推荐点一下「避雷」，策展人会越来越懂你。</p>
            ) : (
              <div className="flex flex-col divide-y divide-line border-t border-line">
                {dislikes.slice(0, 20).map((fb) => (
                  <div key={fb.id} className="flex items-center justify-between gap-4 py-2 text-[12px]">
                    <div className="min-w-0">
                      <span className="font-medium text-ink">{fb.title}</span>
                      <span className="mx-2 text-faint">·</span>
                      <span className="text-muted">{fb.reason || '风格不符'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void db.curatorFeedback.delete(fb.id)}
                      className="shrink-0 text-faint hover:text-accent"
                    >
                      移除
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {toast && (
        <div className="flex items-center justify-between border border-ink bg-paper px-4 py-2.5 text-[13px] text-ink">
          <span>{toast}</span>
          <button type="button" onClick={() => setToast(null)} className="text-[12px] text-faint hover:text-ink">
            关闭
          </button>
        </div>
      )}

      {/* Candidate Gallery */}
      {visibleCandidates.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 border border-dashed border-line bg-paper/60 px-6 py-20 text-center">
          <p className="text-[15px] font-medium text-ink">Taste Feed 暂时还没有新一轮推荐</p>
          <p className="max-w-md text-[13px] text-muted">
            勾选你想依据的胶囊（或可选填一句具体需求），点上方「Discover」立即从公开设计信源看图搜集；开启「Auto: Daily」后也会按周期在后台静默备好。
          </p>
        </div>
      ) : (
        <section className="grid grid-cols-1 gap-x-7 gap-y-10 md:grid-cols-2 xl:grid-cols-3">
          {visibleCandidates.map((cand) => (
            <CandidateCard
              key={cand.id}
              candidate={cand}
              capsules={capsules}
              defaultCapsuleId={selectedCapsuleIds[0] ?? ''}
              onSaved={() => setToast(`已收入「${cand.title}」到作品库`)}
            />
          ))}
        </section>
      )}
      {calibrating && (
        <CalibrationModal
          initialCapsuleId={selectedCapsuleIds[0] || undefined}
          onClose={() => setCalibrating(false)}
        />
      )}
    </div>
  );
}
