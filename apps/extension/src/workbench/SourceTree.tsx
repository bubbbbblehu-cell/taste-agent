import { useMemo, useState } from 'react';
import {
  SOURCE_ENTRIES,
  SOURCE_ENTRY_LABEL,
  pathStartsWith,
  sourceEntryOf,
  type AssetItem,
  type SourceEntry,
} from '@taste-agent/core';

/** `entry` undefined means every source. */
export interface SourceFilter {
  entry?: SourceEntry;
  path: string[];
}

export const ALL_SOURCES: SourceFilter = { path: [] };

/** Entries listed even when empty, so users can see where items can come from. */
const ALWAYS_SHOWN: ReadonlySet<SourceEntry> = new Set(['chrome_bookmark', 'xiaohongshu', 'x', 'instagram']);

interface TreeNode {
  key: string;
  label: string;
  entry: SourceEntry;
  path: string[];
  count: number;
  children: TreeNode[];
}

const keyOf = (entry: SourceEntry, path: string[]) => [entry, ...path].join('\u0000');

export function matchesSource(asset: AssetItem, filter: SourceFilter): boolean {
  if (!filter.entry) return true;
  return sourceEntryOf(asset) === filter.entry && pathStartsWith(asset.sourcePath, filter.path);
}

function buildTree(assets: AssetItem[]): TreeNode[] {
  const roots = new Map<SourceEntry, TreeNode>(
    SOURCE_ENTRIES.map((entry) => [
      entry,
      { key: keyOf(entry, []), label: SOURCE_ENTRY_LABEL[entry], entry, path: [], count: 0, children: [] },
    ])
  );
  for (const asset of assets) {
    const entry = sourceEntryOf(asset);
    let node = roots.get(entry)!;
    node.count++;
    const path: string[] = [];
    for (const segment of asset.sourcePath ?? []) {
      path.push(segment);
      let child = node.children.find((c) => c.label === segment);
      if (!child) {
        child = { key: keyOf(entry, path), label: segment, entry, path: [...path], count: 0, children: [] };
        node.children.push(child);
      }
      child.count++;
      node = child;
    }
  }
  return [...roots.values()].filter((n) => n.count > 0 || ALWAYS_SHOWN.has(n.entry));
}

function Row({
  label,
  count,
  depth,
  active,
  expandable,
  expanded,
  onSelect,
  onToggle,
}: {
  label: string;
  count: number;
  depth: number;
  active: boolean;
  expandable: boolean;
  expanded: boolean;
  onSelect: () => void;
  onToggle: () => void;
}) {
  return (
    <div
      className={[
        'group flex items-center rounded-md pr-2.5 text-[13px] transition-colors',
        active ? 'bg-sunken font-medium text-ink' : count === 0 ? 'text-faint' : 'text-muted hover:text-ink',
      ].join(' ')}
      style={{ paddingLeft: 4 + depth * 12 }}
    >
      <button
        type="button"
        aria-label={expanded ? '收起' : '展开'}
        tabIndex={expandable ? 0 : -1}
        onClick={onToggle}
        className={[
          'flex h-6 w-4 shrink-0 items-center justify-center text-[8px] text-faint transition-transform',
          expandable ? '' : 'invisible',
          expanded ? 'rotate-90' : '',
        ].join(' ')}
      >
        ▶
      </button>
      <button type="button" onClick={onSelect} className="flex min-w-0 flex-1 items-center justify-between gap-2 py-1 text-left">
        <span className="truncate">{label}</span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-faint">{count}</span>
      </button>
    </div>
  );
}

export function SourceTree({
  assets,
  selected,
  active,
  onSelect,
}: {
  assets: AssetItem[];
  selected: SourceFilter;
  /** False while another view (e.g. settings) is open, so nothing reads as selected. */
  active: boolean;
  onSelect: (filter: SourceFilter) => void;
}) {
  const tree = useMemo(() => buildTree(assets), [assets]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([keyOf('chrome_bookmark', [])]));
  const selectedKey = active && selected.entry ? keyOf(selected.entry, selected.path) : null;

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const renderNode = (node: TreeNode, depth: number) => (
    <li key={node.key}>
      <Row
        label={node.label}
        count={node.count}
        depth={depth}
        active={selectedKey === node.key}
        expandable={node.children.length > 0}
        expanded={expanded.has(node.key)}
        onToggle={() => toggle(node.key)}
        onSelect={() => onSelect({ entry: node.entry, path: node.path })}
      />
      {expanded.has(node.key) && node.children.length > 0 && (
        <ul>{node.children.map((child) => renderNode(child, depth + 1))}</ul>
      )}
    </li>
  );

  return (
    <ul className="flex flex-col">
      <li>
        <Row
          label="全部"
          count={assets.length}
          depth={0}
          active={active && !selected.entry}
          expandable={false}
          expanded={false}
          onToggle={() => undefined}
          onSelect={() => onSelect(ALL_SOURCES)}
        />
      </li>
      {tree.map((node) => renderNode(node, 0))}
    </ul>
  );
}
