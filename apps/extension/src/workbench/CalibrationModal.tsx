import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  buildCalibrationPairs,
  summarizeCalibrationTraits,
  synthesizeCalibrationRules,
  type AssetItem,
  type CalibrationChoice,
  type CalibrationPairRecord,
  type CalibrationSession,
  type CalibrationSuggestion,
  type CalibrationSynthesis,
  type CuratorFeedback,
  type TasteCapsule,
} from '@taste-agent/core';
import { db, getModelSettings, recordTokenUsage } from '../storage/db';
import { Button, formatTokens, hostOf, useBlobUrl } from './ui';

interface CheckableRule extends CalibrationSuggestion {
  key: string;
  kind: 'principle' | 'antiPattern';
  checked: boolean;
  pinned: boolean;
}

function PairStageCard({
  asset,
  side,
  flash,
  onPick,
}: {
  asset: AssetItem;
  side: 'left' | 'right';
  flash: boolean;
  onPick: () => void;
}) {
  const blobKey = asset.localMedia.coverBlobKey || asset.localMedia.frameBlobKeys?.[0];
  const imgUrl = useBlobUrl(blobKey);

  return (
    <button
      type="button"
      data-calibration-side={side}
      onClick={onPick}
      className={[
        'group flex flex-col border bg-paper text-left transition-colors duration-150 focus:outline-none',
        flash ? 'border-accent' : 'border-line hover:border-ink',
      ].join(' ')}
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden border-b border-line bg-[#EAE8E3]">
        {imgUrl ? (
          <img
            src={imgUrl}
            alt={asset.title}
            className="h-full w-full object-cover object-top transition-opacity duration-150 group-hover:opacity-95"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center px-6 text-center text-[13px] text-faint">
            {asset.title}
          </div>
        )}
        <span
          className={[
            'absolute left-3 top-3 border px-2 py-0.5 font-mono text-[11px] font-semibold',
            flash ? 'border-accent bg-accent text-white' : 'border-line bg-paper/95 text-ink',
          ].join(' ')}
        >
          {side === 'left' ? '← 左' : '右 →'}
        </span>
      </div>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <span className="truncate text-[13px] font-medium text-ink">{asset.title}</span>
        <span className="shrink-0 text-[11px] text-faint">{hostOf(asset.sourceUrl || asset.canonicalUrl)}</span>
      </div>
    </button>
  );
}

export function CalibrationModal({
  initialCapsuleId,
  onClose,
}: {
  initialCapsuleId?: string;
  onClose: () => void;
}) {
  const assets = useLiveQuery(() => db.assets.toArray(), [], []);
  const capsules = useLiveQuery(() => db.capsules.orderBy('updatedAt').reverse().toArray(), [], []);

  const [seed] = useState(() => Math.floor(Math.random() * 100_000));
  const [stepIdx, setStepIdx] = useState(0);
  const [records, setRecords] = useState<CalibrationPairRecord[]>([]);
  const [flashSide, setFlashSide] = useState<'left' | 'right' | null>(null);
  const [phase, setPhase] = useState<'picking' | 'summary'>('picking');

  const [targetCapsuleId, setTargetCapsuleId] = useState<string>(initialCapsuleId ?? '');
  const [synthesizing, setSynthesizing] = useState(false);
  const [synthesis, setSynthesis] = useState<CalibrationSynthesis | null>(null);
  const [synthError, setSynthError] = useState<string | null>(null);
  const [rules, setRules] = useState<CheckableRule[]>([]);
  const [committing, setCommitting] = useState(false);
  const [committedCount, setCommittedCount] = useState<number | null>(null);
  const synthStartedRef = useRef(false);

  const pairs = useMemo(
    () => buildCalibrationPairs(assets, { targetCapsuleId: initialCapsuleId, count: 6, seed }),
    [assets, initialCapsuleId, seed]
  );

  const assetsById = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  useEffect(() => {
    if (!targetCapsuleId && capsules.length > 0) {
      setTargetCapsuleId(initialCapsuleId || capsules[0].id);
    }
  }, [capsules, initialCapsuleId, targetCapsuleId]);

  const traitStats = useMemo(
    () => summarizeCalibrationTraits(records, assetsById),
    [records, assetsById]
  );

  const currentPair = pairs[stepIdx];

  const enterSummary = (finalRecords: CalibrationPairRecord[]) => {
    setRecords(finalRecords);
    setPhase('summary');
  };

  const choose = (choice: CalibrationChoice) => {
    if (phase !== 'picking' || !currentPair) return;
    const nextRecord: CalibrationPairRecord = {
      leftAssetId: currentPair.left.id,
      rightAssetId: currentPair.right.id,
      axisHint: currentPair.axisHint,
      choice,
    };
    const updated = [...records, nextRecord];

    const advance = () => {
      if (stepIdx + 1 >= pairs.length) {
        enterSummary(updated);
      } else {
        setRecords(updated);
        setStepIdx((i) => i + 1);
      }
      setFlashSide(null);
    };

    if (choice === 'left' || choice === 'right') {
      setFlashSide(choice);
      setTimeout(advance, 130);
    } else {
      advance();
    }
  };

  // Keyboard shortcuts during visual picking
  useEffect(() => {
    if (phase !== 'picking') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (!currentPair) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        choose('left');
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        choose('right');
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        choose('neither');
      } else if (e.key === ' ') {
        e.preventDefault();
        choose('skip');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, currentPair, stepIdx, records]);

  // Run single text-only LLM synthesis upon entering summary phase
  useEffect(() => {
    if (phase !== 'summary' || synthStartedRef.current) return;
    const decisive = records.filter((r) => r.choice !== 'skip');
    if (decisive.length === 0) return;

    synthStartedRef.current = true;
    const controller = new AbortController();

    void (async () => {
      const settings = await getModelSettings();
      const config = settings.compile.apiKey.trim() ? settings.compile : settings.parse;
      if (!config.apiKey.trim()) {
        setSynthError('未配置模型 API Key，已展示 0 Token 本地维度统计（配置 Key 后可自动反推胶囊原则与禁令）。');
        return;
      }
      setSynthesizing(true);
      setSynthError(null);
      try {
        const cap = capsules.find((c) => c.id === (targetCapsuleId || initialCapsuleId));
        const result = await synthesizeCalibrationRules({
          config,
          pairs: records,
          assetsById,
          capsule: cap,
          signal: controller.signal,
        });
        setSynthesis(result);
        setRules([
          ...result.principles.map((p, i) => ({
            ...p,
            key: `p_${i}`,
            kind: 'principle' as const,
            checked: true,
            pinned: false,
          })),
          ...result.antiPatterns.map((a, i) => ({
            ...a,
            key: `a_${i}`,
            kind: 'antiPattern' as const,
            checked: true,
            pinned: true,
          })),
        ]);
        await recordTokenUsage({
          operation: 'calibrate',
          label: cap ? `A/B 校准：${cap.name}` : 'A/B 审美校准',
          config,
          usage: result.usage,
          capsuleId: cap?.id,
        });
      } catch (err) {
        if (!controller.signal.aborted) {
          setSynthError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        setSynthesizing(false);
      }
    })();

    return () => controller.abort();
  }, [phase]);

  const selectedRules = rules.filter((r) => r.checked);

  const handleCommit = async () => {
    setCommitting(true);
    try {
      const now = new Date().toISOString();
      const cap: TasteCapsule | undefined = targetCapsuleId
        ? await db.capsules.get(targetCapsuleId)
        : undefined;

      const addedPrinciples: string[] = [];
      const addedAntiPatterns: string[] = [];

      await db.transaction('rw', [db.capsules, db.calibrationSessions, db.curatorFeedback], async () => {
        if (cap && selectedRules.length > 0) {
          const existingP = new Set(cap.constitution.principles.map((p) => p.text.trim()));
          const existingA = new Set(cap.constitution.antiPatterns.map((a) => a.text.trim()));
          const nextPrinciples = [...cap.constitution.principles];
          const nextAntiPatterns = [...cap.constitution.antiPatterns];

          for (const rule of selectedRules) {
            const text = rule.text.trim();
            if (!text) continue;
            if (rule.kind === 'principle' && !existingP.has(text)) {
              nextPrinciples.push({
                id: crypto.randomUUID(),
                text,
                pinned: rule.pinned,
                userAuthored: true,
              });
              existingP.add(text);
              addedPrinciples.push(text);
            } else if (rule.kind === 'antiPattern' && !existingA.has(text)) {
              nextAntiPatterns.push({
                id: crypto.randomUUID(),
                text,
                pinned: rule.pinned,
                userAuthored: true,
              });
              existingA.add(text);
              addedAntiPatterns.push(text);
            }
          }

          await db.capsules.update(cap.id, {
            constitution: {
              ...cap.constitution,
              principles: nextPrinciples,
              antiPatterns: nextAntiPatterns,
            },
            constitutionUpdatedAt: now,
            updatedAt: now,
          });
        }

        // Feed "neither" (double-rejected) assets into curatorFeedback so Taste Feed avoids them
        for (const rec of records) {
          if (rec.choice !== 'neither') continue;
          for (const id of [rec.leftAssetId, rec.rightAssetId]) {
            const asset = assetsById.get(id);
            if (!asset) continue;
            const fb: CuratorFeedback = {
              id: crypto.randomUUID(),
              canonicalUrl: asset.canonicalUrl,
              title: asset.title,
              sourceName: 'A/B 校准',
              verdict: 'disliked',
              reason: `A/B 校准双向拒绝（${rec.axisHint}）`,
              capsuleId: cap?.id,
              tags: asset.dna?.tags ?? [],
              createdAt: now,
            };
            await db.curatorFeedback.put(fb);
          }
        }

        const session: CalibrationSession = {
          id: crypto.randomUUID(),
          capsuleId: cap?.id,
          pairs: records,
          headline: synthesis?.headline,
          appliedPrinciples: addedPrinciples,
          appliedAntiPatterns: addedAntiPatterns,
          createdAt: now,
        };
        await db.calibrationSessions.put(session);
      });

      setCommittedCount(addedPrinciples.length + addedAntiPatterns.length);
    } finally {
      setCommitting(false);
    }
  };

  const scopedCapsule = capsules.find((c) => c.id === initialCapsuleId);
  const pct = pairs.length > 0 ? Math.round(((phase === 'summary' ? pairs.length : stepIdx) / pairs.length) * 100) : 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="A/B 审美校准"
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 sm:p-8"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-[1160px] flex-col overflow-hidden border border-ink bg-stage">
        {/* Progress hairline */}
        <div className="h-[2px] w-full bg-line">
          <div className="h-full bg-accent transition-all duration-200" style={{ width: `${pct}%` }} />
        </div>

        {/* Modal Top Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-paper px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="text-[14px] font-bold tracking-[-0.01em] text-ink">A/B 审美校准</span>
            {scopedCapsule && (
              <span className="border border-line bg-stage px-2 py-0.5 text-[11px] text-muted">
                胶囊：{scopedCapsule.name}
              </span>
            )}
            {phase === 'picking' && pairs.length > 0 && (
              <span className="font-mono text-[12px] tabular-nums text-faint">
                {stepIdx + 1} / {pairs.length}
              </span>
            )}
          </div>
          <div className="flex items-center gap-4">
            {phase === 'picking' && pairs.length > 0 && (
              <span className="hidden text-[11px] text-faint md:inline">
                快捷键：← 选左 · → 选右 · ↓ 都不要 · Space 跳过
              </span>
            )}
            <button type="button" onClick={onClose} className="text-[12px] text-muted hover:text-ink">
              关闭
            </button>
          </div>
        </header>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 sm:p-8">
          {pairs.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <p className="text-[15px] font-medium text-ink">还缺少足够的可视化作品进行对比</p>
              <p className="max-w-md text-[13px] text-muted">
                作品库中至少需要 2 件带本地截图的素材（建议 4 件以上已解析作品），才能自动生成高反差 A/B 对比题。
              </p>
              <Button className="mt-2" onClick={onClose}>
                知道了
              </Button>
            </div>
          ) : phase === 'picking' && currentPair ? (
            <div className="flex flex-col gap-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">
                  凭第一眼直觉，你更偏向哪一边？
                </h2>
                <span className="text-[12px] text-faint">对比张力：{currentPair.axisHint}</span>
              </div>

              <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
                <PairStageCard
                  asset={currentPair.left}
                  side="left"
                  flash={flashSide === 'left'}
                  onPick={() => choose('left')}
                />
                <PairStageCard
                  asset={currentPair.right}
                  side="right"
                  flash={flashSide === 'right'}
                  onPick={() => choose('right')}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                <div className="flex items-center gap-2.5">
                  <Button className="px-3 py-1.5 text-[12px]" onClick={() => choose('neither')}>
                    两边都不要 (↓)
                  </Button>
                  <Button variant="ghost" className="px-3 py-1.5 text-[12px]" onClick={() => choose('skip')}>
                    跳过这组 (Space)
                  </Button>
                </div>
                {records.filter((r) => r.choice !== 'skip').length >= 1 && (
                  <button
                    type="button"
                    onClick={() => enterSummary(records)}
                    className="text-[12px] text-muted underline-offset-4 hover:text-ink hover:underline"
                  >
                    提前结束并总结 ({records.filter((r) => r.choice !== 'skip').length} 组已选)
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-6">
              <div>
                <p className="text-[11px] uppercase tracking-[0.08em] text-faint">CALIBRATION RESULT</p>
                <h2 className="mt-1 text-[20px] font-bold tracking-[-0.015em] text-ink">
                  {synthesis?.headline || `已完成 ${records.filter((r) => r.choice !== 'skip').length} 组 A/B 校准`}
                </h2>
                {synthesis && (
                  <p className="mt-1 font-mono text-[11px] text-faint">
                    纯文本提炼（0 图片 Token）· 消耗 {formatTokens(synthesis.usage.inputTokens + synthesis.usage.outputTokens)} tokens
                  </p>
                )}
              </div>

              {/* Layer 1: Deterministic 0-Token Trait Stats */}
              {traitStats.length > 0 && (
                <section className="border border-line bg-paper p-5">
                  <div className="mb-3 flex items-baseline justify-between">
                    <h3 className="text-[13px] font-semibold text-ink">本地确定性维度统计（0 Token）</h3>
                    <span className="text-[11px] text-faint">仅统计存在真实反差的配对</span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {traitStats.map((st) => (
                      <div key={`${st.dimension}:${st.label}`} className="border border-line bg-stage p-3">
                        <div className="flex items-center justify-between text-[12px]">
                          <span className="font-medium text-ink">{st.label}</span>
                          <span className="font-mono text-[11px] text-muted">
                            {st.wins}胜 {st.losses}负 ({Math.round(st.winRate * 100)}%)
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 w-full bg-line">
                          <div
                            className={st.winRate >= 0.6 ? 'h-full bg-ink' : 'h-full bg-faint'}
                            style={{ width: `${Math.round(st.winRate * 100)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Layer 2: Single Text-Only AI Synthesis */}
              <section className="border border-line bg-paper p-5">
                <div className="mb-3 flex items-baseline justify-between">
                  <h3 className="text-[13px] font-semibold text-ink">建议写入胶囊的原则与 Anti-Patterns 禁令</h3>
                  <span className="text-[11px] text-faint">勾选后可一键写入目标胶囊</span>
                </div>

                {synthesizing && (
                  <div className="flex items-center gap-2.5 py-6 text-[13px] text-muted">
                    <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
                    <span>正在根据你的 {records.filter((r) => r.choice !== 'skip').length} 组选择反推原则与避雷条款（仅传结构化 JSON，不传原图）…</span>
                  </div>
                )}

                {synthError && (
                  <p className="border border-line bg-stage px-3.5 py-2.5 text-[12px] text-muted">{synthError}</p>
                )}

                {!synthesizing && rules.length > 0 && (
                  <div className="flex flex-col gap-2.5">
                    {rules.map((rule) => (
                      <div
                        key={rule.key}
                        className="flex items-start justify-between gap-3 border border-line bg-stage px-3.5 py-2.5"
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                          <input
                            type="checkbox"
                            checked={rule.checked}
                            onChange={(e) =>
                              setRules((prev) =>
                                prev.map((r) => (r.key === rule.key ? { ...r, checked: e.target.checked } : r))
                              )
                            }
                            className="mt-1 accent-ink"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={[
                                  'px-1.5 py-0.5 text-[10px] font-medium',
                                  rule.kind === 'antiPattern'
                                    ? 'bg-accent/10 text-accent'
                                    : 'bg-ink/10 text-ink',
                                ].join(' ')}
                              >
                                {rule.kind === 'antiPattern' ? '禁令 Anti-Pattern' : '原则 Do'}
                              </span>
                              <span className="text-[13px] text-ink">{rule.text}</span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-faint">{rule.evidence}</p>
                          </div>
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setRules((prev) =>
                              prev.map((r) => (r.key === rule.key ? { ...r, pinned: !r.pinned } : r))
                            )
                          }
                          className={[
                            'shrink-0 border px-2 py-0.5 text-[11px]',
                            rule.pinned
                              ? 'border-ink bg-ink text-white'
                              : 'border-line bg-paper text-faint hover:text-ink',
                          ].join(' ')}
                        >
                          {rule.pinned ? '已锁定' : '锁定'}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Commit bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                {committedCount !== null ? (
                  <div className="flex w-full items-center justify-between">
                    <span className="text-[13px] font-medium text-ink">
                      已写入 {committedCount} 条校准条款并保存本次校准记录 ✓
                    </span>
                    <Button variant="primary" onClick={onClose}>
                      完成
                    </Button>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <select
                        aria-label="选择写入的目标胶囊"
                        value={targetCapsuleId}
                        onChange={(e) => setTargetCapsuleId(e.target.value)}
                        className="rounded-[2px] border border-line bg-paper px-3 py-1.5 text-[12px] text-ink focus:border-ink focus:outline-none"
                      >
                        <option value="">仅保存校准记录（不改胶囊）</option>
                        {capsules.map((c) => (
                          <option key={c.id} value={c.id}>
                            写入胶囊：{c.name}
                          </option>
                        ))}
                      </select>
                      <Button
                        variant="primary"
                        disabled={committing || synthesizing}
                        onClick={() => void handleCommit()}
                      >
                        {committing
                          ? '写入中…'
                          : targetCapsuleId && selectedRules.length > 0
                            ? `写入胶囊（${selectedRules.length} 条）`
                            : '保存校准记录'}
                      </Button>
                    </div>
                    <Button variant="ghost" onClick={onClose}>
                      暂不保存
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
