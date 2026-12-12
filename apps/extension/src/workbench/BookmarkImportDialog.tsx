import { useEffect, useMemo, useState } from 'react';
import { canonicalizeUrl } from '@taste-agent/core';
import { db, setQueuePaused } from '../storage/db';
import { kickBookmarkQueue } from '../messages';
import { folderTitle, type BookmarkLink, type BookmarkNode } from '../collectors/bookmarkTree';
import { Button, hostOf } from './ui';

interface FolderNode {
  id: string;
  title: string;
  depth: number;
  children: FolderNode[];
  links: BookmarkLink[];
  totalLinks: number;
}

interface Candidate {
  url: string;
  title: string;
  canonicalUrl: string;
  path: string[];
  state: 'new' | 'collected' | 'queued';
}

function buildFolder(node: BookmarkNode, depth: number, parentPath: string[]): FolderNode {
  const path = [...parentPath, folderTitle(node)];
  const children: FolderNode[] = [];
  const links: BookmarkLink[] = [];
  for (const child of node.children ?? []) {
    if (child.url) links.push({ url: child.url, title: child.title, path });
    else children.push(buildFolder(child, depth + 1, path));
  }
  const totalLinks = links.length + children.reduce((sum, c) => sum + c.totalLinks, 0);
  return { id: node.id, title: folderTitle(node), depth, children, links, totalLinks };
}

function collectLinks(folder: FolderNode): BookmarkLink[] {
  return [...folder.links, ...folder.children.flatMap(collectLinks)];
}

function flatten(folders: FolderNode[], expanded: Set<string>): FolderNode[] {
  return folders.flatMap((f) => [f, ...(expanded.has(f.id) ? flatten(f.children, expanded) : [])]);
}

export function BookmarkImportDialog({ onClose }: { onClose: () => void }) {
  const [roots, setRoots] = useState<FolderNode[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [step, setStep] = useState<'folders' | 'review'>('folders');
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    void browser.bookmarks.getTree().then((tree) => {
      const top = (tree[0]?.children ?? []).filter((n) => !n.url).map((n) => buildFolder(n, 0, []));
      setRoots(top);
      setExpanded(new Set(top.map((f) => f.id)));
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rows = useMemo(() => flatten(roots, expanded), [roots, expanded]);
  const allFolders = useMemo(() => {
    const map = new Map<string, FolderNode>();
    const walk = (f: FolderNode) => {
      map.set(f.id, f);
      f.children.forEach(walk);
    };
    roots.forEach(walk);
    return map;
  }, [roots]);

  const toggle = (set: Set<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };

  const goReview = async () => {
    const seen = new Map<string, BookmarkLink>();
    for (const id of selected) {
      const folder = allFolders.get(id);
      if (!folder) continue;
      for (const link of collectLinks(folder)) {
        const canonical = canonicalizeUrl(link.url);
        if (canonical && !seen.has(canonical)) seen.set(canonical, link);
      }
    }
    const keys = [...seen.keys()];
    const [collected, queued] = await Promise.all([
      db.assets.where('canonicalUrl').anyOf(keys).toArray(),
      db.queue.where('canonicalUrl').anyOf(keys).filter((q) => q.status === 'queued' || q.status === 'running').toArray(),
    ]);
    const collectedSet = new Set(collected.map((a) => a.canonicalUrl));
    const queuedSet = new Set(queued.map((q) => q.canonicalUrl));

    setCandidates(
      keys.map((canonicalUrl) => {
        const link = seen.get(canonicalUrl)!;
        return {
          url: link.url,
          title: link.title || hostOf(link.url),
          canonicalUrl,
          path: link.path,
          state: collectedSet.has(canonicalUrl) ? 'collected' : queuedSet.has(canonicalUrl) ? 'queued' : 'new',
        };
      })
    );
    setExcluded(new Set());
    setStep('review');
  };

  const toImport = candidates.filter((c) => c.state === 'new' && !excluded.has(c.canonicalUrl));

  const start = async () => {
    setStarting(true);
    const now = Date.now();
    await db.queue.bulkPut(
      toImport.map((c, i) => ({
        id: crypto.randomUUID(),
        url: c.url,
        canonicalUrl: c.canonicalUrl,
        title: c.title,
        sourceEntry: 'chrome_bookmark' as const,
        sourcePath: c.path,
        status: 'queued' as const,
        addedAt: new Date(now + i).toISOString(),
      }))
    );
    await setQueuePaused(false);
    await kickBookmarkQueue();
    onClose();
  };

  const selectedLinkCount = [...selected].reduce((sum, id) => sum + (allFolders.get(id)?.totalLinks ?? 0), 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/20 p-6">
      <div className="flex max-h-[80vh] w-full max-w-[640px] flex-col rounded-lg border border-line bg-paper">
        <div className="border-b border-line px-7 py-5">
          <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-faint">
            {step === 'folders' ? '第 1 步 / 2' : '第 2 步 / 2'}
          </div>
          <h2 className="mt-1 text-lg font-semibold tracking-tight">
            {step === 'folders' ? '选择存灵感的书签文件夹' : '确认要采集的网站'}
          </h2>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {step === 'folders' ? (
            rows.length === 0 ? (
              <p className="px-3 py-6 text-[13px] text-muted">没有找到书签文件夹。</p>
            ) : (
              <ul>
                {rows.map((folder) => (
                  <li key={folder.id}>
                    <div
                      className="flex items-center gap-2 rounded-md py-1.5 pr-3 hover:bg-sunken"
                      style={{ paddingLeft: 12 + folder.depth * 18 }}
                    >
                      <button
                        type="button"
                        aria-label="展开"
                        className={[
                          'w-4 text-[10px] text-faint transition-transform',
                          folder.children.length === 0 ? 'invisible' : '',
                          expanded.has(folder.id) ? 'rotate-90' : '',
                        ].join(' ')}
                        onClick={() => setExpanded((s) => toggle(s, folder.id))}
                      >
                        ▶
                      </button>
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-[13px]">
                        <input
                          type="checkbox"
                          className="accent-[var(--color-ink)]"
                          checked={selected.has(folder.id)}
                          disabled={folder.totalLinks === 0}
                          onChange={() => setSelected((s) => toggle(s, folder.id))}
                        />
                        <span className="truncate">{folder.title}</span>
                      </label>
                      <span className="font-mono text-[11px] tabular-nums text-faint">{folder.totalLinks}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : candidates.length === 0 ? (
            <p className="px-3 py-6 text-[13px] text-muted">所选文件夹里没有可采集的网页链接。</p>
          ) : (
            <ul>
              {candidates.map((c) => {
                const disabled = c.state !== 'new';
                return (
                  <li key={c.canonicalUrl}>
                    <label
                      className={[
                        'flex items-center gap-3 rounded-md px-3 py-2 text-[13px]',
                        disabled ? 'cursor-default' : 'cursor-pointer hover:bg-sunken',
                      ].join(' ')}
                    >
                      <input
                        type="checkbox"
                        className="accent-[var(--color-ink)]"
                        disabled={disabled}
                        checked={!disabled && !excluded.has(c.canonicalUrl)}
                        onChange={() => setExcluded((s) => toggle(s, c.canonicalUrl))}
                      />
                      <span className="min-w-0 flex-1">
                        <span className={['block truncate', disabled ? 'text-faint' : ''].join(' ')}>{c.title}</span>
                        <span className="block truncate text-xs text-faint">{hostOf(c.url)}</span>
                      </span>
                      {disabled && (
                        <span className="shrink-0 text-xs text-faint">
                          {c.state === 'collected' ? '已收录' : '已在队列'}
                        </span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-line px-7 py-4">
          <p className="text-xs leading-5 text-muted">
            {step === 'folders'
              ? selected.size === 0
                ? '可多选，子文件夹里的链接也会一起带上。'
                : `已选 ${selected.size} 个文件夹 · 约 ${selectedLinkCount} 个链接`
              : '会在后台逐个打开并截图，不会打断你；期间浏览器顶部会出现 Chrome 的调试提示条，采集完自动消失。'}
          </p>
          <div className="flex shrink-0 gap-1">
            {step === 'review' ? (
              <>
                <Button variant="ghost" onClick={() => setStep('folders')}>上一步</Button>
                <Button variant="primary" disabled={toImport.length === 0 || starting} onClick={start}>
                  开始采集 {toImport.length} 个网站
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={onClose}>取消</Button>
                <Button variant="primary" disabled={selected.size === 0} onClick={goReview}>
                  下一步
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
