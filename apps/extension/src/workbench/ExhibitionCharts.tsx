import { useState } from 'react';
import type { ExhibitionData, TasteSignal } from './exhibitionData';

const CHART_WIDTH = 440;
const CHART_HEIGHT = 320;
const RADAR_RADIUS = 110;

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
          fill="var(--color-ink)"
          fillOpacity={0.05}
          stroke="var(--color-ink)"
          strokeWidth={1.25}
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
                      r={8}
                      fill="none"
                      stroke="var(--color-accent)"
                      strokeWidth={1}
                    />
                  )}
                  <circle
                    cx={point.x}
                    cy={point.y}
                    r={active ? 4.5 : hovered ? 4 : 3}
                    fill={active || hovered ? 'var(--color-accent)' : 'var(--color-ink)'}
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
                  className="grid w-full grid-cols-[1fr_auto] items-end gap-x-2 gap-y-1 rounded-[3px] border-l-2 border-transparent px-2.5 py-2 text-left transition-colors duration-150 hover:bg-paper/70 aria-pressed:border-accent aria-pressed:bg-paper"
                >
                  <span className="flex items-center gap-1.5 text-[11px] text-faint">
                    <span className={active ? 'font-medium text-accent' : ''}>{axis.label}</span>
                    {extraCount > 0 && (
                      <span className="text-[10px] text-faint">· 共 {axis.signals.length} 种</span>
                    )}
                  </span>
                  <span className="row-span-2 self-center font-mono text-xs tabular-nums text-muted">
                    {Math.round(displayRatio * 100)}%
                  </span>
                  <span className="truncate text-sm font-medium text-ink">{displaySignal.label}</span>
                  <span className="col-span-2 mt-1 block h-[2px] w-full overflow-hidden bg-line">
                    <span
                      className={`block h-full transition-all duration-200 ${active ? 'bg-accent' : 'bg-ink'}`}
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
