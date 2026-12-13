import { useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatSourcePath, type AssetItem } from '@taste-agent/core';
import { db } from '../storage/db';
import { AddToCapsuleDialog } from './AddToCapsuleDialog';
import { AnalyzeDialog } from './AnalyzeDialog';
import { AssetDetail } from './AssetDetail';
import { PreferenceGraph, PreferenceProfile, topGraphSignals } from './ExhibitionCharts';
import {
  SCOPE_ALL,
  SCOPE_ASSIGNED_CAPSULES,
  buildExhibition,
  dimensions,
  evidenceDetailFor,
  sharedEvidence,
  type ExhibitionData,
  type GraphSignalFilter,
  type TasteSignal,
} from './exhibitionData';
import { Button, Swatch, Thumb, hostOf } from './ui';

const EVIDENCE_PAGE = 5;
const noteCount = (asset: AssetItem) => Number(!!(asset.userNote?.likes?.trim() || asset.userNote?.dislikes?.trim()));

function EvidencePanel({
  data,
  signal,
  alternatives,
  onSelect,
  onOpenAsset,
  onOpenCapsule,
}: {
  data: ExhibitionData;
  signal: TasteSignal;
  alternatives: TasteSignal[];
  onSelect: (id: string) => void;
  onOpenAsset: (id: string, trigger: HTMLButtonElement) => void;
  onOpenCapsule: (id: string) => void;
}) {
  const [limit, setLimit] = useState(EVIDENCE_PAGE);
  const evidence = data.analyzed
    .filter((asset) => signal.assetIds.has(asset.id))
    .sort((a, b) => noteCount(b) - noteCount(a));
  const groups = data.groups
    .map((group) => ({ ...group, count: sharedEvidence(group, signal) }))
    .filter((group) => group.count > 0);
  const dimension = dimensions.find((entry) => entry.id === signal.dimension)?.label ?? '素材标签';

  return (
    <section
      aria-labelledby="exhibition-evidence"
      className="min-w-0 rounded-md border border-line bg-sunken/55 p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-accent">{dimension}</p>
        {alternatives.length > 1 && (
          <select
            aria-label="同维度特征"
            className="max-w-full rounded-md border border-line bg-paper px-2 py-1 text-xs text-ink outline-none focus:border-ink/40"
            value={signal.id}
            onChange={(event) => onSelect(event.target.value)}
          >
            {alternatives.map((alternative) => (
              <option key={alternative.id} value={alternative.id}>
                {alternative.label} · {alternative.assetIds.size} 件
              </option>
            ))}
          </select>
        )}
      </div>

      <h2 id="exhibition-evidence" className="mt-2 break-words text-2xl font-semibold tracking-tight">
        {signal.label}
      </h2>
      <p className="mt-2 text-xs leading-5 text-muted">
        {evidence.length} / {data.analyzed.length} 件作品出现 · {evidence.filter(noteCount).length} 件有批注
      </p>

      {groups.length > 0 && (
        <ul className="mt-4 flex flex-wrap gap-1.5">
          {groups.map((group) => {
            const id = group.capsuleId;
            return (
              <li key={group.id} className="min-w-0">
                {id ? (
                  <button
                    type="button"
                    className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-paper px-2 py-1 text-xs text-ink transition-colors hover:border-ink/40"
                    onClick={() => onOpenCapsule(id)}
                  >
                    <span className="truncate">{group.label}</span>
                    <span className="font-mono text-muted">{group.count}</span>
                    <span aria-hidden="true" className="text-[10px] text-faint">↗</span>
                  </button>
                ) : (
                  <span className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-dashed border-line bg-sunken px-2 py-1 text-xs text-muted">
                    <span className="truncate">{group.label}</span>
                    <span className="font-mono">{group.count}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <ul className="mt-6">
        {evidence.slice(0, limit).map((asset) => {
          const source = asset.sourceUrl ?? asset.canonicalUrl;
          const likes = asset.userNote?.likes?.trim();
          const dislikes = asset.userNote?.dislikes?.trim();
          const detail = evidenceDetailFor(asset, signal);

          return (
            <li key={asset.id} className="border-t border-line">
              <button
                type="button"
                onClick={(event) => onOpenAsset(asset.id, event.currentTarget)}
                className="group flex w-full items-start gap-3 py-3 text-left"
              >
                <Thumb
                  blobKey={asset.localMedia.coverBlobKey ?? asset.localMedia.frameBlobKeys?.[0]}
                  className="aspect-[16/10] w-[74px] shrink-0"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium group-hover:underline group-hover:underline-offset-4">
                    {asset.title}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-faint">
                    {/^https?:\/\//i.test(source) ? hostOf(source) : formatSourcePath(asset)}
                  </span>
                  {detail && (
                    <span className="mt-1 flex items-center gap-1.5 text-[11px] text-muted">
                      {detail.hex && <Swatch hex={detail.hex} size={11} />}
                      <span className="truncate">{detail.text}</span>
                    </span>
                  )}
                  {likes && (
                    <span className="mt-1 block line-clamp-1 text-xs text-ink/80">
                      喜欢 · {likes}
                    </span>
                  )}
                  {dislikes && (
                    <span className="mt-0.5 block line-clamp-1 text-xs text-accent">
                      避开 · {dislikes}
                    </span>
                  )}
                </span>
                <span className="text-sm text-muted group-hover:text-ink" aria-hidden="true">→</span>
              </button>
            </li>
          );
        })}
      </ul>
      {evidence.length > limit && (
        <Button className="mt-2" onClick={() => setLimit(limit + EVIDENCE_PAGE)}>
          显示更多作品（还有 {evidence.length - limit} 件）
        </Button>
      )}
    </section>
  );
}

export function ExhibitionView({
  assets,
  onOpenInbox,
  onOpenCapsule,
  onOpenSettings,
}: {
  assets: AssetItem[];
  onOpenInbox: () => void;
  onOpenCapsule: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const capsules = useLiveQuery(() => db.capsules.orderBy('updatedAt').reverse().toArray(), [], []);
  const [scopeId, setScopeId] = useState(SCOPE_ALL);
  const [mode, setMode] = useState<'profile' | 'graph'>('profile');
  const [graphFilter, setGraphFilter] = useState<GraphSignalFilter>('all');
  const [selectedId, setSelectedId] = useState('');
  const [openId, setOpenId] = useState<string>();
  const [analyzing, setAnalyzing] = useState<AssetItem>();
  const [adding, setAdding] = useState<AssetItem>();
  const trigger = useRef<HTMLButtonElement>(null);

  const effectiveScopeId =
    scopeId === SCOPE_ALL ||
    scopeId === SCOPE_ASSIGNED_CAPSULES ||
    capsules.some((capsule) => capsule.id === scopeId)
      ? scopeId
      : SCOPE_ALL;

  const data = useMemo(
    () => buildExhibition(assets, capsules, effectiveScopeId),
    [assets, capsules, effectiveScopeId]
  );
  const graphSignals = topGraphSignals(data.signals, graphFilter);
  const visibleSignals =
    mode === 'graph' ? graphSignals : data.signals.filter((signal) => signal.dimension !== 'tag');
  const selected =
    visibleSignals.find((signal) => signal.id === selectedId) ??
    (mode === 'graph' ? graphSignals[0] : data.axes.find((axis) => axis.signal)?.signal);
  const opened = assets.find((asset) => asset.id === openId);
  const controlClass = 'aria-pressed:bg-paper aria-pressed:text-ink';
  const showTwoColumns = mode === 'profile' || graphSignals.length > 0;

  const emptyHeading =
    effectiveScopeId === SCOPE_ASSIGNED_CAPSULES
      ? '还没有已归入胶囊的已解析作品'
      : effectiveScopeId
        ? '这个胶囊还没有已解析作品'
        : '解析素材后，就能看到你的收藏偏好';

  return (
    <>
      <header className="mb-8 flex flex-wrap items-end justify-between gap-5 border-b border-line pb-6">
        <div>
          <h1 className="text-[clamp(2rem,4.5vw,3.75rem)] leading-[1.14] font-semibold tracking-[-0.055em]">
            审美展厅
          </h1>
          <p className="mt-3 text-sm text-muted">
            {data.analyzed.length} 件已解析作品 · {data.groups.filter((group) => group.capsuleId).length} 个相关胶囊 · {data.analyzed.filter(noteCount).length} 件有批注
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="素材范围"
            className="h-9 max-w-[220px] rounded-md border border-line bg-paper px-3 text-[13px] outline-none focus:border-ink/40"
            value={effectiveScopeId}
            onChange={(event) => setScopeId(event.target.value)}
          >
            <option value={SCOPE_ALL}>全部收藏</option>
            {capsules.length > 0 && <option value={SCOPE_ASSIGNED_CAPSULES}>全部已归入胶囊</option>}
            {capsules.map((capsule) => (
              <option key={capsule.id} value={capsule.id}>
                {capsule.name}
              </option>
            ))}
          </select>
          <div role="group" aria-label="展厅视图" className="flex gap-px rounded-md bg-sunken p-0.5">
            <Button
              variant="ghost"
              className={controlClass}
              aria-pressed={mode === 'profile'}
              onClick={() => setMode('profile')}
            >
              偏好总览
            </Button>
            <Button
              variant="ghost"
              className={controlClass}
              aria-pressed={mode === 'graph'}
              onClick={() => setMode('graph')}
            >
              关系图
            </Button>
          </div>
        </div>
      </header>

      {data.analyzed.length === 0 ? (
        <section className="py-12">
          <h2 className="text-lg font-semibold">{emptyHeading}</h2>
          <p className="mt-2 text-sm leading-6 text-muted">
            展厅使用已解析的网站和图片，完全基于本地数据计算，解析或归组后会自动更新。
          </p>
          <Button className="mt-5" onClick={onOpenInbox}>前往收件箱</Button>
        </section>
      ) : (
        <>
          <div
            className={
              showTwoColumns
                ? 'grid items-start gap-7 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]'
                : 'block'
            }
          >
            {mode === 'profile' ? (
              <PreferenceProfile
                axes={data.axes}
                totalAnalyzed={data.analyzed.length}
                selected={selected}
                onSelect={setSelectedId}
              />
            ) : (
              <PreferenceGraph
                data={data}
                signals={graphSignals}
                filter={graphFilter}
                onFilterChange={setGraphFilter}
                selected={selected}
                onSelect={setSelectedId}
                onOpenCapsule={onOpenCapsule}
              />
            )}
            {selected && showTwoColumns && (
              <EvidencePanel
                key={`${effectiveScopeId}:${selected.id}`}
                data={data}
                signal={selected}
                alternatives={
                  mode === 'profile'
                    ? visibleSignals.filter((signal) => signal.dimension === selected.dimension)
                    : []
                }
                onSelect={setSelectedId}
                onOpenCapsule={onOpenCapsule}
                onOpenAsset={(id, element) => {
                  trigger.current = element;
                  setOpenId(id);
                }}
              />
            )}
          </div>
          <p className="mt-8 border-t border-line pt-4 text-xs leading-5 text-muted">
            {mode === 'profile'
              ? '每个维度默认显示最常见的观察特征，可在右侧切换同维度其他特征。百分比为当前范围内去重后的作品占比。'
              : '同一件作品可以连接多个胶囊，特征数量按作品去重，不重复计数。'}
          </p>
        </>
      )}

      {opened && (
        <AssetDetail
          asset={opened}
          previewFirst
          onClose={() => {
            setOpenId(undefined);
            if (trigger.current?.isConnected) trigger.current.focus();
            trigger.current = null;
          }}
          onAnalyze={setAnalyzing}
          onAddToCapsule={setAdding}
        />
      )}
      {analyzing && (
        <AnalyzeDialog
          assets={[analyzing]}
          onClose={() => setAnalyzing(undefined)}
          onOpenSettings={onOpenSettings}
        />
      )}
      {adding && <AddToCapsuleDialog assets={[adding]} onClose={() => setAdding(undefined)} />}
    </>
  );
}
