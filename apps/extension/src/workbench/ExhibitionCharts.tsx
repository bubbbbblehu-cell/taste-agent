import { useState } from 'react';
import {
  dimensions,
  sharedEvidence,
  type ExhibitionData,
  type GraphSignalFilter,
  type TasteSignal,
} from './exhibitionData';
import { Button } from './ui';

const CHART_WIDTH = 440;
const CHART_HEIGHT = 320;
const RADAR_RADIUS = 110;
const GRAPH_LIMIT = 8;

const DIMENSION_SHORT: Record<TasteSignal['dimension'], string> = {
  density: '密度',
  contrast: '对比',
  color: '底色',
  composition: '构图',
  type: '字体',
  surface: '质感',
  tag: '标签',
};

function radarPoint(axis: number, axes: number, radius: number) {
  const angle = (2 * Math.PI * axis) / axes - Math.PI / 2;
  return { x: CHART_WIDTH / 2 + Math.cos(angle) * radius, y: CHART_HEIGHT / 2 + Math.sin(angle) * radius };
}

export function PreferenceProfile({
  axes,
  totalAnalyzed,
  selected,
  onSelect,
}: {
  axes: ExhibitionData['axes'];
  totalAnalyzed: number;
  selected?: TasteSignal;
  onSelect: (id: string) => void;
}) {
  const [hoveredDimension, setHoveredDimension] = useState<string | null>(null);

  const polygon = (radiusAt: (i: number) => number) =>
    axes
      .map((_, i) => {
        const { x, y } = radarPoint(i, axes.length, radiusAt(i));
        return `${x},${y}`;
      })
      .join(' ');

  return (
    <section aria-labelledby="exhibition-profile">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="exhibition-profile" className="text-lg font-semibold tracking-tight">审美画像</h2>
        <p className="text-xs text-muted">点击维度或顶点查看对应作品</p>
      </div>
      <svg
        viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
        role="img"
        aria-label="六个视觉维度的常见特征占比雷达图"
        className="mx-auto mt-4 block w-full max-w-[475px]"
      >
        {[0.25, 0.5, 0.75, 1].map((ring) => (
          <polygon key={ring} points={polygon(() => RADAR_RADIUS * ring)} fill="none" stroke="var(--color-line)" />
        ))}
        {[0.5, 1].map((ring) => (
          <text
            key={ring}
            x={CHART_WIDTH / 2 + 5}
            y={CHART_HEIGHT / 2 - RADAR_RADIUS * ring + 3}
            fontSize={9.5}
            fill="var(--color-faint)"
          >
            {Math.round(ring * 100)}%
          </text>
        ))}
        {axes.map((axis, i) => {
          const end = radarPoint(i, axes.length, RADAR_RADIUS);
          return (
            <line
              key={axis.id}
              x1={CHART_WIDTH / 2}
              y1={CHART_HEIGHT / 2}
              x2={end.x}
              y2={end.y}
              stroke="var(--color-line)"
            />
          );
        })}
        <polygon
          points={polygon((i) => RADAR_RADIUS * axes[i].ratio)}
          fill="var(--color-accent)"
          fillOpacity={0.11}
          stroke="var(--color-accent)"
          strokeWidth={1.5}
        />
        {axes.map((axis, i) => {
          const active = axis.id === selected?.dimension;
          const hovered = hoveredDimension === axis.id;
          const displaySignal = active && selected ? selected : axis.signal;
          const displayRatio =
            displaySignal && totalAnalyzed > 0 ? displaySignal.assetIds.size / totalAnalyzed : 0;
          const labelPoint = radarPoint(i, axes.length, RADAR_RADIUS + 31);
          const point = radarPoint(i, axes.length, RADAR_RADIUS * displayRatio);
          const interactive = !!axis.signal;

          const activate = () => {
            if (axis.signal) onSelect(active && selected ? selected.id : axis.signal.id);
          };

          return (
            <g
              key={axis.id}
              role={interactive ? 'button' : undefined}
              tabIndex={interactive ? 0 : undefined}
              aria-label={
                displaySignal
                  ? `${axis.label}：${displaySignal.label}，占比 ${Math.round(displayRatio * 100)}%`
                  : `${axis.label}：暂无明确特征`
              }
              className={interactive ? 'cursor-pointer outline-none' : undefined}
              onClick={interactive ? activate : undefined}
              onMouseEnter={() => interactive && setHoveredDimension(axis.id)}
              onMouseLeave={() => setHoveredDimension(null)}
              onKeyDown={(event) => {
                if (!interactive) return;
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  activate();
                }
              }}
            >
              <text
                x={labelPoint.x}
                y={labelPoint.y}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={12}
                fontWeight={active ? 600 : 400}
                fill={active || hovered ? 'var(--color-ink)' : 'var(--color-muted)'}
              >
                {axis.label}
              </text>
              {displaySignal && (
                <>
                  {active && (
                    <circle
                      cx={point.x}
                      cy={point.y}
                      r={9}
                      fill="var(--color-accent)"
                      fillOpacity={0.18}
                    />
                  )}
                  <circle
                    cx={point.x}
                    cy={point.y}
                    r={active ? 5 : hovered ? 4.5 : 3.2}
                    fill="var(--color-accent)"
                  />
                  {/* Generous invisible hit area around each point */}
                  <circle cx={point.x} cy={point.y} r={14} fill="transparent" />
                </>
              )}
            </g>
          );
        })}
      </svg>

      <ul className="mt-2 grid gap-x-5 sm:grid-cols-2">
        {axes.map((axis) => {
          const active = selected?.dimension === axis.id;
          const displaySignal = active && selected ? selected : axis.signal;
          const displayRatio =
            displaySignal && totalAnalyzed > 0 ? displaySignal.assetIds.size / totalAnalyzed : 0;
          const extraCount = axis.signals.length > 1 ? axis.signals.length - 1 : 0;

          return (
            <li key={axis.id} className="min-w-0 border-t border-line py-1">
              {displaySignal ? (
                <button
                  type="button"
                  aria-pressed={active}
                  onMouseEnter={() => setHoveredDimension(axis.id)}
                  onMouseLeave={() => setHoveredDimension(null)}
                  onClick={() => onSelect(displaySignal.id)}
                  className="grid w-full grid-cols-[1fr_auto] items-end gap-x-2 gap-y-1 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-sunken aria-pressed:bg-accent-soft"
                >
                  <span className="flex items-center gap-1.5 text-[11px] text-muted">
                    <span>{axis.label}</span>
                    {extraCount > 0 && (
                      <span className="text-[10px] text-faint">· 共 {axis.signals.length} 种</span>
                    )}
                  </span>
                  <span className="row-span-2 self-center font-mono text-xs tabular-nums text-muted">
                    {Math.round(displayRatio * 100)}%
                  </span>
                  <span className="truncate text-sm font-medium text-ink">{displaySignal.label}</span>
                  <span className="col-span-2 mt-1 block h-1 w-full overflow-hidden rounded-full bg-sunken">
                    <span
                      className="block h-full rounded-full bg-accent/70 transition-all"
                      style={{ width: `${Math.max(4, Math.round(displayRatio * 100))}%` }}
                    />
                  </span>
                </button>
              ) : (
                <div className="grid gap-1 px-2.5 py-2">
                  <span className="text-[11px] text-muted">{axis.label}</span>
                  <span className="text-sm text-faint">暂无明确特征</span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function topGraphSignals(signals: TasteSignal[], filter: GraphSignalFilter = 'all'): TasteSignal[] {
  return signals
    .filter((signal) => {
      if (signal.assetIds.size < 2) return false;
      if (filter === 'dimensions') return signal.dimension !== 'tag';
      if (filter === 'tags') return signal.dimension === 'tag';
      return true;
    })
    .slice(0, GRAPH_LIMIT);
}

export function PreferenceGraph({
  data,
  signals,
  filter,
  onFilterChange,
  selected,
  onSelect,
  onOpenCapsule,
}: {
  data: ExhibitionData;
  signals: TasteSignal[];
  filter: GraphSignalFilter;
  onFilterChange: (filter: GraphSignalFilter) => void;
  selected?: TasteSignal;
  onSelect: (id: string) => void;
  onOpenCapsule: (id: string) => void;
}) {
  const [hoveredGroupId, setHoveredGroupId] = useState<string | null>(null);
  const [hoveredSignalId, setHoveredSignalId] = useState<string | null>(null);

  const recurringCount = (kind: GraphSignalFilter) => topGraphSignals(data.signals, kind).length;
  const filterTabs: Array<{ id: GraphSignalFilter; label: string; count: number }> = [
    { id: 'all', label: '全部', count: recurringCount('all') },
    { id: 'dimensions', label: '六维特征', count: recurringCount('dimensions') },
    { id: 'tags', label: '标签', count: recurringCount('tags') },
  ];

  const groups = data.groups
    .filter((group) => signals.some((signal) => sharedEvidence(group, signal) > 0))
    .sort((a, b) => {
      if (selected) {
        const aHit = sharedEvidence(a, selected) > 0 ? 1 : 0;
        const bHit = sharedEvidence(b, selected) > 0 ? 1 : 0;
        if (aHit !== bHit) return bHit - aHit;
      }
      return b.assetIds.size - a.assetIds.size;
    });
  const displayedGroups = groups.slice(0, GRAPH_LIMIT);
  const height = Math.max(320, 48 * Math.max(displayedGroups.length, signals.length));
  const row = (index: number, total: number) => (height * (index + 0.5)) / total;

  const focusedSignal = hoveredSignalId
    ? signals.find((signal) => signal.id === hoveredSignalId)
    : !hoveredGroupId
      ? selected
      : undefined;
  const focusedGroup = hoveredGroupId
    ? displayedGroups.find((group) => group.id === hoveredGroupId)
    : undefined;

  const hasDimensionSignals = dimensions.some((d) => data.signals.some((s) => s.dimension === d.id && s.assetIds.size >= 2));

  return (
    <section aria-labelledby="exhibition-graph">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="exhibition-graph" className="text-lg font-semibold tracking-tight">偏好关系图</h2>
          <p className="mt-1 text-xs leading-5 text-muted">
            线越粗，该胶囊里符合特征的作品越多。点特征看证据，点胶囊可进入详情。
          </p>
        </div>
        {(hasDimensionSignals || recurringCount('tags') > 0) && (
          <div role="group" aria-label="关系图特征筛选" className="flex gap-px rounded-md bg-sunken p-0.5">
            {filterTabs.map((tab) => (
              <Button
                key={tab.id}
                variant="ghost"
                disabled={tab.id !== 'all' && tab.count === 0}
                aria-pressed={filter === tab.id}
                className="h-7 px-2.5 text-xs aria-pressed:bg-paper aria-pressed:text-ink"
                onClick={() => onFilterChange(tab.id)}
              >
                {tab.label}
              </Button>
            ))}
          </div>
        )}
      </div>

      {signals.length === 0 ? (
        <p className="py-16 text-sm leading-6 text-muted">
          {filter === 'tags'
            ? '当前范围内还没有在两件及以上作品中重复出现的素材标签，可切回「全部」或「六维特征」。'
            : '至少两件作品出现同一特征时，这里会显示它们与胶囊的关系。'}
        </p>
      ) : (
        <>
          <div className="mt-6 flex justify-between text-xs font-medium text-muted">
            <span>素材归属{focusedSignal ? '（命中 / 总数）' : ''}</span>
            <span>重复出现的特征</span>
          </div>
          <div className="relative mt-2" style={{ height }}>
            <svg
              viewBox={`0 0 100 ${height}`}
              preserveAspectRatio="none"
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full"
            >
              {displayedGroups.flatMap((group, groupIndex) =>
                signals.map((signal, signalIndex) => {
                  const count = sharedEvidence(group, signal);
                  if (!count) return null;
                  const y1 = row(groupIndex, displayedGroups.length);
                  const y2 = row(signalIndex, signals.length);
                  const highlighted = focusedGroup
                    ? focusedGroup.id === group.id
                    : focusedSignal
                      ? focusedSignal.id === signal.id
                      : false;
                  const dimmed = !!(focusedGroup || focusedSignal) && !highlighted;
                  return (
                    <path
                      key={`${group.id}:${signal.id}`}
                      d={`M 38 ${y1} C 48 ${y1}, 52 ${y2}, 62 ${y2}`}
                      fill="none"
                      stroke={highlighted ? 'var(--color-accent)' : 'var(--color-faint)'}
                      strokeOpacity={highlighted ? 0.9 : dimmed ? 0.16 : 0.45}
                      strokeWidth={Math.min(5, 1 + Math.sqrt(count))}
                      vectorEffect="non-scaling-stroke"
                    >
                      <title>{`${group.label} ↔ ${signal.label}：${count} 件作品`}</title>
                    </path>
                  );
                })
              )}
            </svg>

            {displayedGroups.map((group, i) => {
              const id = group.capsuleId;
              const style = { top: row(i, displayedGroups.length) };
              const hitCount = focusedSignal ? sharedEvidence(group, focusedSignal) : undefined;
              const mutedNode = hitCount === 0;
              const connectedNode = hitCount !== undefined && hitCount > 0;
              const base =
                'absolute left-0 flex w-[38%] -translate-y-1/2 items-center gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors';

              const countLabel =
                hitCount !== undefined ? (
                  <span className={`shrink-0 font-mono tabular-nums ${connectedNode ? 'font-medium text-accent' : 'text-faint'}`}>
                    {hitCount}/{group.assetIds.size}
                  </span>
                ) : (
                  <span className="shrink-0 font-mono tabular-nums text-muted">{group.assetIds.size}</span>
                );

              return id ? (
                <button
                  key={group.id}
                  type="button"
                  title={`${group.label}（点击查看胶囊详情）`}
                  className={[
                    base,
                    connectedNode ? 'border-accent/45 bg-paper text-ink' : 'border-line bg-paper text-ink',
                    mutedNode ? 'opacity-50' : '',
                    'hover:border-ink/45',
                  ].join(' ')}
                  style={style}
                  onMouseEnter={() => setHoveredGroupId(group.id)}
                  onMouseLeave={() => setHoveredGroupId(null)}
                  onClick={() => onOpenCapsule(id)}
                >
                  <span className="min-w-0 flex-1 truncate">{group.label}</span>
                  {countLabel}
                  <span aria-hidden="true" className="shrink-0 text-[11px] text-faint">↗</span>
                </button>
              ) : (
                <span
                  key={group.id}
                  title={`${group.label}（尚未归入任何胶囊）`}
                  onMouseEnter={() => setHoveredGroupId(group.id)}
                  onMouseLeave={() => setHoveredGroupId(null)}
                  className={[
                    base,
                    'border-dashed border-line bg-sunken/70 text-muted',
                    mutedNode ? 'opacity-50' : '',
                  ].join(' ')}
                  style={style}
                >
                  <span className="min-w-0 flex-1 truncate">{group.label}</span>
                  {countLabel}
                </span>
              );
            })}

            {signals.map((signal, i) => {
              const hitByHoveredGroup = focusedGroup ? sharedEvidence(focusedGroup, signal) : undefined;
              const mutedNode = hitByHoveredGroup === 0;
              return (
                <button
                  key={signal.id}
                  type="button"
                  title={`${signal.label}（${DIMENSION_SHORT[signal.dimension]} · ${signal.assetIds.size} 件作品）`}
                  aria-pressed={selected?.id === signal.id}
                  onMouseEnter={() => setHoveredSignalId(signal.id)}
                  onMouseLeave={() => setHoveredSignalId(null)}
                  onClick={() => onSelect(signal.id)}
                  style={{ top: row(i, signals.length) }}
                  className={[
                    'absolute right-0 flex w-[38%] -translate-y-1/2 items-center gap-2 rounded-md border border-line bg-paper px-2.5 py-2 text-left text-xs transition-colors hover:border-ink/40 aria-pressed:border-accent aria-pressed:bg-accent-soft',
                    mutedNode ? 'opacity-50' : '',
                  ].join(' ')}
                >
                  <span className="min-w-0 flex-1 truncate">{signal.label}</span>
                  <span className="shrink-0 rounded bg-sunken px-1.5 py-0.5 text-[10px] text-faint">
                    {DIMENSION_SHORT[signal.dimension]}
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-muted">
                    {hitByHoveredGroup !== undefined && hitByHoveredGroup > 0
                      ? `${hitByHoveredGroup}/${signal.assetIds.size}`
                      : signal.assetIds.size}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-xs leading-5 text-muted">
            展示出现频次最高的 {signals.length} 个特征
            {groups.length > displayedGroups.length && ` · 图中显示 ${displayedGroups.length} / ${groups.length} 个相关分组`}
          </p>
        </>
      )}
    </section>
  );
}
