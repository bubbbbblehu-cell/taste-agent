import { useMemo } from 'react';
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

/** Entries listed even when empty, so users can jump straight to social harvesting. */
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

function flattenLeaves(node: TreeNode): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (n: TreeNode) => {
    for (const child of n.children) {
      out.push(child);
      walk(child);
    }
  };
  walk(node);
  return out;
}

/**
 * Quiet horizontal source filter strip replacing the permanent left file-explorer sidebar.
 * Top row selects the platform/entry; when an entry with sub-folders/albums is selected,
 * a subtle second line reveals the sub-paths for one-click drill-down.
 */
export function SourceStrip({
  assets,
  selected,
  onSelect,
}: {
  assets: AssetItem[];
  selected: SourceFilter;
  onSelect: (filter: SourceFilter) => void;
}) {
  const tree = useMemo(() => buildTree(assets), [assets]);
  const activeRoot = selected.entry ? tree.find((n) => n.entry === selected.entry) : undefined;
  const subNodes = useMemo(() => (activeRoot ? flattenLeaves(activeRoot) : []), [activeRoot]);
  const selectedPathKey = selected.entry ? keyOf(selected.entry, selected.path) : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]">
        <button
          type="button"
          onClick={() => onSelect(ALL_SOURCES)}
          className={[
            'inline-flex items-center gap-1.5 transition-colors duration-150',
            !selected.entry ? 'font-semibold text-ink' : 'text-faint hover:text-ink',
          ].join(' ')}
        >
          {!selected.entry && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-[1px] bg-accent" />}
          <span>全部</span>
          <span className="font-mono text-[11px] text-faint">{assets.length}</span>
        </button>

        {tree.map((node) => {
          const isSelected = selected.entry === node.entry;
          return (
            <button
              key={node.key}
              type="button"
              onClick={() => onSelect({ entry: node.entry, path: [] })}
              className={[
                'inline-flex items-center gap-1.5 transition-colors duration-150',
                isSelected ? 'font-semibold text-ink' : 'text-faint hover:text-ink',
              ].join(' ')}
            >
              {isSelected && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-[1px] bg-accent" />}
              <span>{node.label}</span>
              {node.count > 0 && <span className="font-mono text-[11px] text-faint">{node.count}</span>}
            </button>
          );
        })}
      </div>

      {activeRoot && subNodes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => onSelect({ entry: activeRoot.entry, path: [] })}
            className={[
              'rounded-[3px] border px-2.5 py-1 transition-colors duration-150',
              selected.path.length === 0
                ? 'border-strong bg-paper font-medium text-ink'
                : 'border-line bg-transparent text-muted hover:border-line-mid hover:text-ink',
            ].join(' ')}
          >
            全部 {activeRoot.label}
          </button>
          {subNodes.map((node) => {
            const active = selectedPathKey === node.key;
            return (
              <button
                key={node.key}
                type="button"
                onClick={() => onSelect({ entry: node.entry, path: node.path })}
                className={[
                  'rounded-[3px] border px-2.5 py-1 transition-colors duration-150',
                  active
                    ? 'border-strong bg-paper font-medium text-ink'
                    : 'border-line bg-transparent text-muted hover:border-line-mid hover:text-ink',
                ].join(' ')}
              >
                <span>{node.path.join(' / ')}</span>
                <span className="ml-1.5 font-mono text-[10px] text-faint">{node.count}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
