import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  SOCIAL_PLATFORM_LABEL,
  type AssetItem,
  type SocialPlatform,
} from '@taste-agent/core';
import { db } from '../storage/db';
import { canAnalyze, needsAnalysis } from '../analysis/jobs';
import { openSocialHarvest } from '../messages';
import { AddToCapsuleDialog } from './AddToCapsuleDialog';
import { AnalysisBar } from './AnalysisBar';
import { AnalyzeDialog } from './AnalyzeDialog';
import { AssetCard } from './AssetCard';
import { AssetDetail } from './AssetDetail';
import { deleteAssets } from './assetActions';
import { BookmarkImportDialog } from './BookmarkImportDialog';
import { ImportLinksDialog } from './ImportLinksDialog';
import { InboxSuggestions } from './InboxSuggestions';
import { ImportImages } from './ImportImages';
import { QueueBar } from './QueueBar';
import { SourceStrip, matchesSource, type SourceFilter } from './SourceTree';
import { Button, Modal } from './ui';

const SOCIAL_GUIDE: Record<SocialPlatform, { button: string; emptyBody: string }> = {
  xiaohongshu: {
    button: '前往小红书收割收藏',
    emptyBody:
      '点击下方按钮打开小红书并展开右侧插件栏。登录小红书后，点侧边栏的「前往我的收藏页」即可自动跳到你的收藏夹并慢速批量收录图文与视频关键帧；日常刷到喜欢的图片也可以直接右键一键收录。',
  },
  x: {
    button: '前往 X 收割书签',
    emptyBody:
      '点击下方按钮打开 X 书签页并展开右侧插件栏，按 1.5–3.5 秒拟人节奏批量收割书签中的图文与网站外链；平时刷到喜欢的推文或图片也可以右键一键收录。',
  },
  instagram: {
    button: '前往 Instagram 收割已保存',
    emptyBody:
      '点击下方按钮打开 Instagram 并展开右侧插件栏。登录后在侧边栏点「前往已保存页」即可慢速批量收割收藏夹图文；日常看到喜欢的图片也可以右键一键收录。',
  },
};

function isSocialEntry(entry: SourceFilter['entry']): entry is SocialPlatform {
  return entry === 'xiaohongshu' || entry === 'x' || entry === 'instagram';
}

type Filter = 'all' | 'pending' | 'ready' | 'noise' | 'needs_manual' | 'failed';
type GalleryLayout = 'editorial' | 'moodboard';

const LAYOUT_STORAGE_KEY = 'taste-agent:gallery-layout';

function readInitialLayout(): GalleryLayout {
  try {
    return localStorage.getItem(LAYOUT_STORAGE_KEY) === 'moodboard' ? 'moodboard' : 'editorial';
  } catch {
    return 'editorial';
  }
}

const FILTERS: { id: Filter; label: string; test: (a: AssetItem) => boolean }[] = [
  { id: 'all', label: '全部', test: (a) => a.status !== 'noise' },
  { id: 'pending', label: '待解析', test: (a) => a.status === 'pending' || a.status === 'analyzing' },
  { id: 'ready', label: '已解析', test: (a) => a.status === 'ready' },
  { id: 'noise', label: '疑似噪音', test: (a) => a.status === 'noise' },
  { id: 'needs_manual', label: '待补录', test: (a) => a.status === 'needs_manual' },
  { id: 'failed', label: '解析失败', test: (a) => a.status === 'failed' },
];

export function InboxView({
  assets: allAssets,
  source,
  onChangeSource,
  onOpenSettings,
}: {
  assets: AssetItem[];
  source: SourceFilter;
  onChangeSource: (filter: SourceFilter) => void;
  onOpenSettings: () => void;
}) {
  const assets = allAssets.filter((a) => matchesSource(a, source));
  const [filter, setFilter] = useState<Filter>('all');
  const [layout, setLayout] = useState<GalleryLayout>(readInitialLayout);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importType, setImportType] = useState<'links' | 'images' | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [analyzing, setAnalyzing] = useState<AssetItem[] | null>(null);
  const [adding, setAdding] = useState<AssetItem[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ title: string; items: AssetItem[] } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [windowId, setWindowId] = useState<number>();
  const socialPlatform = isSocialEntry(source.entry) ? source.entry : null;

  useEffect(() => {
    void browser.windows
      .getCurrent()
      .then((win) => setWindowId(win.id))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const switchLayout = (next: GalleryLayout) => {
    setLayout(next);
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      // ignore storage failure
    }
  };

  const launchSocialHarvest = (platform: SocialPlatform) => {
    setMenuOpen(false);
    const sidePanel = (globalThis as { chrome?: { sidePanel?: { open(opts: { windowId: number }): Promise<void> } } })
      .chrome?.sidePanel;
    if (sidePanel && windowId !== undefined) {
      void sidePanel.open({ windowId }).catch(() => undefined);
    }
    void openSocialHarvest(platform, windowId).catch(() => undefined);
  };

  const queuedIds = useLiveQuery(
    async () => new Set((await db.analysis.where('status').anyOf('queued', 'running').toArray()).map((j) => j.assetId)),
    [],
    new Set<string>()
  );
  const capsules = useLiveQuery(() => db.capsules.orderBy('name').toArray(), [], []);
  const capsuleNames = new Map(capsules.map((capsule) => [capsule.id, capsule.name]));

  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((f) => [f.id, assets.filter(f.test).length])) as Record<Filter, number>,
    [assets]
  );
  const toAnalyze = assets.filter((a) => needsAnalysis(a) && !queuedIds.has(a.id));
  const tabs = FILTERS.filter((f) => f.id === 'all' || f.id === 'noise' || counts[f.id] > 0 || filter === f.id);
  const visible = assets.filter(FILTERS.find((f) => f.id === filter)!.test);
  const noiseAssets = assets.filter((a) => a.status === 'noise');
  const opened = assets.find((a) => a.id === openId);
  const selectedAssets = assets.filter((a) => selected.has(a.id));
  const selectedAnalyzable = selectedAssets.filter((a) => canAnalyze(a) && !queuedIds.has(a.id));

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <header className="mb-8 flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0 flex-1">
          <SourceStrip assets={allAssets} selected={source} onSelect={onChangeSource} />
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          {toAnalyze.length > 0 && (
            <Button variant="primary" onClick={() => setAnalyzing(toAnalyze)}>
              解析 {toAnalyze.length} 条
            </Button>
          )}

          {socialPlatform ? (
            <Button
              variant={toAnalyze.length > 0 ? 'secondary' : 'primary'}
              onClick={() => launchSocialHarvest(socialPlatform)}
            >
              {SOCIAL_GUIDE[socialPlatform].button}
            </Button>
          ) : null}

          <div ref={menuRef} className="relative">
            <Button
              variant={!socialPlatform && toAnalyze.length === 0 ? 'primary' : 'secondary'}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
            >
              + 收录
            </Button>
            {menuOpen && (
              <div className="absolute right-0 top-10 z-30 w-48 rounded-[3px] border border-strong bg-paper py-1.5 text-[13px]">
                <button
                  type="button"
                  className="flex w-full items-center justify-between px-3.5 py-2 text-left text-ink hover:bg-stage"
                  onClick={() => {
                    setMenuOpen(false);
                    setImporting(true);
                  }}
                >
                  <span>导入 Chrome 书签</span>
                </button>
                <button
                  type="button"
                  className="flex w-full items-center justify-between px-3.5 py-2 text-left text-ink hover:bg-stage"
                  onClick={() => {
                    setMenuOpen(false);
                    setImportType('images');
                  }}
                >
                  <span>导入本地图片 / 视频</span>
                </button>
                <button
                  type="button"
                  className="flex w-full items-center justify-between px-3.5 py-2 text-left text-ink hover:bg-stage"
                  onClick={() => {
                    setMenuOpen(false);
                    setImportType('links');
                  }}
                >
                  <span>粘贴链接</span>
                </button>
                <div className="my-1.5 border-t border-line" />
                {(['xiaohongshu', 'x', 'instagram'] as SocialPlatform[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="flex w-full items-center justify-between px-3.5 py-1.5 text-left text-xs text-muted hover:bg-stage hover:text-ink"
                    onClick={() => launchSocialHarvest(p)}
                  >
                    <span>前往 {SOCIAL_PLATFORM_LABEL[p]} 收割</span>
                    <span className="text-faint">↗</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div
            role="group"
            aria-label="画廊排布"
            className="flex gap-0.5 rounded-[3px] border border-line bg-paper p-0.5"
          >
            <button
              type="button"
              aria-pressed={layout === 'editorial'}
              onClick={() => switchLayout('editorial')}
              className="h-7 rounded-[2px] px-2.5 text-xs text-faint transition-colors duration-150 hover:text-ink aria-pressed:bg-stage aria-pressed:font-medium aria-pressed:text-ink"
            >
              策展
            </button>
            <button
              type="button"
              aria-pressed={layout === 'moodboard'}
              onClick={() => switchLayout('moodboard')}
              className="h-7 rounded-[2px] px-2.5 text-xs text-faint transition-colors duration-150 hover:text-ink aria-pressed:bg-stage aria-pressed:font-medium aria-pressed:text-ink"
            >
              灵感墙
            </button>
          </div>
        </div>
      </header>

      <QueueBar />
      <AnalysisBar />
      <InboxSuggestions assets={allAssets} capsules={capsules} />

      {socialPlatform && assets.length === 0 ? (
        <div className="mx-auto flex max-w-[520px] flex-col items-start py-24">
          <p className="text-[11px] uppercase tracking-[0.08em] text-faint">SOCIAL COLLECTION</p>
          <h1 className="font-display mt-3 text-3xl font-bold leading-[1.2] tracking-[-0.02em]">
            从你的 {SOCIAL_PLATFORM_LABEL[socialPlatform]} 收藏开始
          </h1>
          <p className="mt-4 text-[14px] leading-6 text-muted">
            {SOCIAL_GUIDE[socialPlatform].emptyBody}
          </p>
          <Button variant="primary" className="mt-8" onClick={() => launchSocialHarvest(socialPlatform)}>
            {SOCIAL_GUIDE[socialPlatform].button}
          </Button>
        </div>
      ) : allAssets.length === 0 ? (
        <div className="mx-auto flex max-w-[520px] flex-col items-start py-24">
          <p className="text-[11px] uppercase tracking-[0.08em] text-faint">WELCOME TO YOUR ARCHIVE</p>
          <h1 className="font-display mt-3 text-3xl font-bold leading-[1.2] tracking-[-0.02em]">
            把吃灰的灵感变成画廊
          </h1>
          <p className="mt-4 text-[14px] leading-6 text-muted">
            挑一个存灵感网站的书签文件夹，或从浏览器侧边栏随手收录图片与小红书收藏。Taste Agent 会在本机保存原画、字体与色值，断网也能慢慢欣赏与提炼。
          </p>
          <div className="mt-8 flex flex-wrap gap-2.5">
            <Button variant="primary" onClick={() => setImporting(true)}>
              导入 Chrome 书签
            </Button>
            <Button onClick={() => setImportType('images')}>导入图片 / 视频</Button>
          </div>
        </div>
      ) : (
        <>
          <div className="mb-8 flex flex-wrap items-center justify-between gap-4 border-t border-line pt-5 text-xs">
            <div className="flex flex-wrap items-center gap-5">
              {tabs.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={[
                    'transition-colors duration-150',
                    filter === f.id ? 'font-semibold text-ink' : 'text-faint hover:text-ink',
                  ].join(' ')}
                >
                  <span>{f.label}</span>
                  <span className="ml-1 font-mono text-[11px] tabular-nums text-faint">{counts[f.id]}</span>
                </button>
              ))}
            </div>

            {selected.size > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted">已选 {selected.size} 件</span>
                <Button
                  disabled={selectedAnalyzable.length === 0}
                  onClick={() => setAnalyzing(selectedAnalyzable)}
                >
                  解析所选
                </Button>
                <Button onClick={() => setAdding(selectedAssets)}>加入胶囊</Button>
                <Button
                  variant="ghost"
                  className="text-accent hover:text-accent"
                  onClick={() =>
                    setConfirmDelete({
                      title: `删除所选的 ${selectedAssets.length} 条素材？`,
                      items: selectedAssets,
                    })
                  }
                >
                  删除所选
                </Button>
                <Button variant="ghost" onClick={() => setSelected(new Set())}>取消选择</Button>
              </div>
            ) : filter === 'noise' && noiseAssets.length > 0 ? (
              <Button
                variant="ghost"
                className="text-accent hover:text-accent"
                onClick={() =>
                  setConfirmDelete({
                    title: `清空这 ${noiseAssets.length} 条疑似噪音？`,
                    items: noiseAssets,
                  })
                }
              >
                清空全部疑似噪音（{noiseAssets.length}）
              </Button>
            ) : (
              <span className="text-[11px] text-faint">
                {layout === 'editorial' ? '画廊视图 · 均衡排布' : '灵感墙 · 自然比例'}
              </span>
            )}
          </div>

          {visible.length === 0 ? (
            <p className="py-16 text-center text-[13px] text-faint">这个分类下暂时没有作品。</p>
          ) : layout === 'moodboard' ? (
            <div className="columns-1 gap-6 sm:columns-2 lg:columns-3 xl:columns-4">
              {visible.map((asset) => (
                <AssetCard
                  key={asset.id}
                  asset={asset}
                  layout="moodboard"
                  showSource={!source.entry}
                  selected={selected.has(asset.id)}
                  selecting={selected.size > 0}
                  suggestedCapsuleName={
                    asset.capsuleSuggestion ? capsuleNames.get(asset.capsuleSuggestion.capsuleId) : undefined
                  }
                  onOpen={() => setOpenId(asset.id)}
                  onToggleSelect={() => toggle(asset.id)}
                />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-x-7 gap-y-10 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {visible.map((asset) => (
                <AssetCard
                  key={asset.id}
                  asset={asset}
                  layout="editorial"
                  showSource={!source.entry}
                  selected={selected.has(asset.id)}
                  selecting={selected.size > 0}
                  suggestedCapsuleName={
                    asset.capsuleSuggestion ? capsuleNames.get(asset.capsuleSuggestion.capsuleId) : undefined
                  }
                  onOpen={() => setOpenId(asset.id)}
                  onToggleSelect={() => toggle(asset.id)}
                />
              ))}
            </div>
          )}
        </>
      )}

      {opened && (
        <AssetDetail
          asset={opened}
          onClose={() => setOpenId(null)}
          onAnalyze={(a) => setAnalyzing([a])}
          onAddToCapsule={(a) => setAdding([a])}
        />
      )}
      {importType === 'links' && <ImportLinksDialog onClose={() => setImportType(null)} />}
      {importType === 'images' && <ImportImages onClose={() => setImportType(null)} />}
      {importing && <BookmarkImportDialog onClose={() => setImporting(false)} />}
      {analyzing && (
        <AnalyzeDialog
          assets={analyzing}
          onClose={() => {
            setAnalyzing(null);
            setSelected(new Set());
          }}
          onOpenSettings={() => {
            setAnalyzing(null);
            onOpenSettings();
          }}
        />
      )}
      {adding && (
        <AddToCapsuleDialog
          assets={adding}
          onClose={(done) => {
            setAdding(null);
            if (done) setSelected(new Set());
          }}
        />
      )}
      {confirmDelete && (
        <Modal
          eyebrow="批量删除"
          title={confirmDelete.title}
          width={440}
          onClose={() => !deleting && setConfirmDelete(null)}
          footer={
            <>
              <span />
              <div className="flex gap-2">
                <Button variant="ghost" disabled={deleting} onClick={() => setConfirmDelete(null)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  disabled={deleting}
                  onClick={async () => {
                    setDeleting(true);
                    try {
                      await deleteAssets(confirmDelete.items);
                      const removed = new Set(confirmDelete.items.map((a) => a.id));
                      setSelected((prev) => new Set([...prev].filter((id) => !removed.has(id))));
                      if (openId && removed.has(openId)) setOpenId(null);
                      setConfirmDelete(null);
                    } finally {
                      setDeleting(false);
                    }
                  }}
                >
                  {deleting ? '删除中…' : '确认删除'}
                </Button>
              </div>
            </>
          }
        >
          <p className="text-[13px] leading-6 text-muted">
            这些素材及其本地截图会从浏览器里永久删除，也会从已关联的审美胶囊中移出，操作不可撤销。
          </p>
        </Modal>
      )}
    </>
  );
}
