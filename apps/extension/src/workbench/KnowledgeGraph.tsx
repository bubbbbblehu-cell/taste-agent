import { useMemo, useRef, useState, type ReactNode } from 'react';
import { sharedEvidence, type ExhibitGroup, type ExhibitionAsset, type ExhibitionData, type TasteSignal } from './exhibitionData';
import { Button } from './ui';

export type KnowledgeNode =
  | { kind: 'preference'; id: string; label: string; signal: TasteSignal }
  | { kind: 'group'; id: string; label: string; group: ExhibitGroup }
  | { kind: 'work'; id: string; label: string; asset: ExhibitionAsset };

type Neighbor = { node: KnowledgeNode; count?: number };
type Branch = { label: string; nodes: Neighbor[] };

const NODE_LABEL = { preference: '偏好', group: '胶囊归属', work: '作品' };
const DOT = { preference: '#E62516', group: '#1A1A1A', work: '#666666' };
const PAGE_SIZE = 5;
const HEIGHT = 350;

function makeGraph(data: ExhibitionData) {
  const preferences = data.signals.map((signal) =>
    ({ kind: 'preference', id: `preference:${signal.id}`, label: signal.label, signal }) as const);
  const groups = data.groups.map((group) =>
    ({ kind: 'group', id: `group:${group.id}`, label: group.label, group }) as const);
  const works = data.analyzed.map((asset) =>
    ({ kind: 'work', id: `work:${asset.id}`, label: asset.title, asset }) as const);
  const nodes = new Map<string, KnowledgeNode>();
  for (const node of [...preferences, ...groups, ...works]) nodes.set(node.id, node);
  return { nodes, preferences, groups, works };
}

function branchesOf(graph: ReturnType<typeof makeGraph>, focus: KnowledgeNode): [Branch, Branch] {
  const { groups, works, preferences } = graph;
  switch (focus.kind) {
    case 'preference': {
      const signal = focus.signal;
      return [
        { label: '出现在哪些胶囊', nodes: groups.map((node) => ({ node, count: sharedEvidence(node.group, signal) })).filter(({ count }) => count > 0) },
        { label: '支持这一偏好的作品', nodes: works.filter(({ asset }) => signal.assetIds.has(asset.id)).map((node) => ({ node })) },
      ];
    }
    case 'group': {
      const group = focus.group;
      return [
        { label: '胶囊内的偏好', nodes: preferences.map((node) => ({ node, count: sharedEvidence(group, node.signal) })).filter(({ count }) => count > 0).sort((a, b) => b.count - a.count) },
        { label: '胶囊内的作品', nodes: works.filter(({ asset }) => group.assetIds.has(asset.id)).map((node) => ({ node })) },
      ];
    }
    case 'work': {
      const id = focus.asset.id;
      return [
        { label: '从作品中观察到的偏好', nodes: preferences.filter(({ signal }) => signal.assetIds.has(id)).map((node) => ({ node })) },
        { label: '作品所在的胶囊', nodes: groups.filter(({ group }) => group.assetIds.has(id)).map((node) => ({ node })) },
      ];
    }
  }
}

function BranchColumn({ branch, side, onExplore }: {
  branch: Branch;
  side: 'left' | 'right';
  onExplore: (id: string) => void;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(branch.nodes.length / PAGE_SIZE);
  const activePage = Math.min(page, Math.max(0, pages - 1));
  const visible = branch.nodes.slice(activePage * PAGE_SIZE, (activePage + 1) * PAGE_SIZE);
  const row = (index: number) => HEIGHT * (index + 0.5) / visible.length;
  const isLeft = side === 'left';
  const edge = isLeft ? 'left-0' : 'right-0';

  return (
    <>
      <div className={`absolute top-0 w-[32%] text-[11px] font-medium text-muted ${edge}`}>{branch.label}</div>
      <div className={`absolute top-8 w-1/2 ${edge}`} style={{ height: HEIGHT }}>
        <svg viewBox={`0 0 100 ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full">
          {visible.map(({ node, count }, i) => {
            const y = row(i);
            const end = HEIGHT / 2;
            const curve = isLeft ? `M 64 ${y} C 70 ${y}, 61 ${end}, 68 ${end}` : `M 36 ${y} C 30 ${y}, 39 ${end}, 32 ${end}`;
            return (
              <path
                key={node.id}
                d={curve}
                fill="none"
                stroke="#CCCCCC"
                strokeOpacity={0.9}
                strokeWidth={count ? Math.min(2, 0.75 + Math.sqrt(count) * 0.4) : 1}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
        <ul aria-label={branch.label}>
          {visible.map(({ node, count }, i) => (
            <li key={node.id} className={`absolute w-[64%] -translate-y-1/2 ${edge}`} style={{ top: row(i) }}>
              <button
                type="button"
                aria-label={`展开${NODE_LABEL[node.kind]} ${node.label}`}
                title={node.label}
                onClick={() => onExplore(node.id)}
                className="flex w-full items-center gap-2 rounded-[2px] border border-line bg-stage px-2.5 py-2.5 text-left transition-colors duration-150 hover:border-strong hover:bg-paper"
              >
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-[1px]" style={{ backgroundColor: DOT[node.kind] }} />
                <span className="min-w-0 flex-1 truncate text-xs font-medium">{node.label}</span>
                {count !== undefined && <span className="shrink-0 font-mono text-[11px] text-muted">{count} 件</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
      {pages > 1 && (
        <div className={`absolute bottom-0 flex max-w-[45%] items-center gap-0.5 text-xs text-muted ${edge}`}>
          <Button variant="ghost" className="h-7 px-1.5" aria-label={`${branch.label}上一页`} disabled={activePage === 0} onClick={() => setPage(activePage - 1)}>‹</Button>
          <span className="font-mono">{activePage + 1} / {pages}</span>
          <Button variant="ghost" className="h-7 px-1.5" aria-label={`${branch.label}下一页`} disabled={activePage + 1 === pages} onClick={() => setPage(activePage + 1)}>›</Button>
        </div>
      )}
    </>
  );
}

export function KnowledgeGraph({ data, startSignal, trail, onTrail, renderFocus }: {
  data: ExhibitionData;
  startSignal?: TasteSignal;
  trail: string[];
  onTrail: (trail: string[]) => void;
  renderFocus: (node: KnowledgeNode, onExplore: (id: string) => void) => ReactNode;
}) {
  const graph = useMemo(() => makeGraph(data), [data]);
  const focusHeading = useRef<HTMLHeadingElement>(null);
  const missing = trail.findIndex((id) => !graph.nodes.has(id));
  const validTrail = missing < 0 ? trail : trail.slice(0, missing);
  const root = startSignal ? graph.nodes.get(`preference:${startSignal.id}`) : graph.preferences[0];
  const path = validTrail.length > 0 ? validTrail : root ? [root.id] : [];
  const focus = graph.nodes.get(path.at(-1) ?? '');
  if (!focus) return null;

  const [left, right] = branchesOf(graph, focus);
  const explore = (id: string) => {
    const existing = path.indexOf(id);
    onTrail(existing >= 0 ? path.slice(0, existing + 1) : [...path, id]);
    focusHeading.current?.focus();
  };
  const focusType = focus.kind === 'group' && focus.group.capsuleId ? '审美胶囊' : NODE_LABEL[focus.kind];
  const description = focus.kind === 'work'
    ? `${left.nodes.length} 个特征 · ${right.nodes.filter(({ node }) => node.kind === 'group' && node.group.capsuleId).length} 个关联胶囊`
    : `${right.nodes.length} 件作品`;
  const options = (tags: boolean) => graph.preferences
    .filter((node) => (node.signal.dimension === 'tag') === tags)
    .map((node) => <option key={node.id} value={node.id}>{node.label} · {node.signal.assetIds.size} 件</option>);
  const dimensionOptions = options(false);
  const tagOptions = options(true);

  return (
    <div className="grid items-start gap-7 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <section aria-labelledby="exhibition-graph" className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 ref={focusHeading} tabIndex={-1} id="exhibition-graph" className="text-lg font-semibold tracking-tight focus:outline-none">知识图谱</h2>
          <select
            aria-label="从偏好出发"
            className="h-8 max-w-full rounded-[3px] border border-line-mid bg-paper px-2 text-xs outline-none focus:border-strong"
            value={focus.kind === 'preference' ? focus.id : ''}
            onChange={(event) => onTrail([event.target.value])}
          >
            <option value="" disabled>从偏好出发</option>
            {dimensionOptions.length > 0 && <optgroup label="六维特征">{dimensionOptions}</optgroup>}
            {tagOptions.length > 0 && <optgroup label="素材标签">{tagOptions}</optgroup>}
          </select>
        </div>
        <nav aria-label="图谱浏览路径" className="mt-3 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          {path.map((id, i) => (
            <span key={id} className="inline-flex min-w-0 items-center gap-2">
              {i > 0 && <span aria-hidden="true">›</span>}
              {id === focus.id ? <span aria-current="step" className="break-words font-medium text-ink">{focus.label}</span> :
                <button type="button" className="break-words text-left underline-offset-2 hover:underline" onClick={() => explore(id)}>{graph.nodes.get(id)?.label}</button>}
            </span>
          ))}
        </nav>
        <div className="mt-4 overflow-x-auto rounded-[3px] border border-line bg-paper p-3 sm:p-4">
          <div className="relative min-w-[420px]" style={{ height: HEIGHT + 65 }}>
            <BranchColumn key={`${focus.id}:left`} branch={left} side="left" onExplore={explore} />
            <BranchColumn key={`${focus.id}:right`} branch={right} side="right" onExplore={explore} />
            <div
              aria-live="polite"
              data-graph-focus={focus.kind}
              className="absolute left-[34%] z-10 w-[32%] -translate-y-1/2 rounded-[2px] border border-strong bg-paper px-3 py-4 text-center"
              style={{ top: 32 + HEIGHT / 2 }}
            >
              <div className="text-[11px] font-medium" style={{ color: DOT[focus.kind] }}>{focusType}</div>
              <div className="mt-1.5 break-words text-base font-semibold tracking-tight">{focus.label}</div>
              <div className="mt-1.5 text-[11px] text-muted">{description}</div>
            </div>
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 text-muted">点击节点展开它的直接关联。上方路径可以返回之前的节点。</p>
      </section>
      {renderFocus(focus, explore)}
    </div>
  );
}
