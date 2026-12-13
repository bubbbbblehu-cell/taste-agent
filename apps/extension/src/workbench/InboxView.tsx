import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  SOCIAL_PLATFORM_LABEL,
  SOURCE_ENTRY_LABEL,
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
import { BookmarkImportDialog } from './BookmarkImportDialog';
import { ImportLinksDialog } from './ImportLinksDialog';
import { InboxSuggestions } from './InboxSuggestions';
import { ImportImages } from './ImportImages';
import { QueueBar } from './QueueBar';
import { matchesSource, type SourceFilter } from './SourceTree';
import { Button } from './ui';

const SOCIAL_GUIDE: Record<SocialPlatform, { button: string; emptyBody: string }> = {
  xiaohongshu: {
    button: '前往小红书收割收藏',
    emptyBody:
      '点击下方按钮打开小红书并展开右侧插件栏。登录小红书后，点侧边栏的「前往我的收藏页」即可自动跳到你的收藏夹并慢速批量收录图文；日常刷到喜欢的图片也可以直接右键一键收录，无需复制粘贴链接。',
  },
  x: {
    button: '前往 X 收割书签',
    emptyBody:
      '点击下方按钮打开 X 书签页并展开右侧插件栏，按 1.5–3.5 秒拟人节奏批量收割书签中的图文与网站外链；平时刷到喜欢的推文或图片也可以右键一键收录，无需复制粘贴链接。',
  },
  instagram: {
    button: '前往 Instagram 收割已保存',
    emptyBody:
      '点击下方按钮打开 Instagram 并展开右侧插件栏。登录后在侧边栏点「前往已保存页」即可慢速批量收割收藏夹图文；日常看到喜欢的图片也可以右键一键收录，无需复制粘贴链接。',
  },
};

function isSocialEntry(entry: SourceFilter['entry']): entry is SocialPlatform {
  return entry === 'xiaohongshu' || entry === 'x' || entry === 'instagram';
}

type Filter = 'all' | 'pending' | 'ready' | 'noise' | 'needs_manual' | 'failed';

const FILTERS: { id: Filter; label: string; test: (a: AssetItem) => boolean }[] = [
  { id: 'all', label: '全部', test: () => true },
  { id: 'pending', label: '待解析', test: (a) => a.status === 'pending' || a.status === 'analyzing' },
  { id: 'ready', label: '已解析', test: (a) => a.status === 'ready' },
  { id: 'noise', label: '疑似噪音', test: (a) => a.status === 'noise' },
  { id: 'needs_manual', label: '待补录', test: (a) => a.status === 'needs_manual' },
  { id: 'failed', label: '解析失败', test: (a) => a.status === 'failed' },
];

export function InboxView({
  assets: allAssets,
  source,
  onOpenSettings,
}: {
  assets: AssetItem[];
  source: SourceFilter;
  onOpenSettings: () => void;
}) {
  const assets = allAssets.filter((a) => matchesSource(a, source));
  const crumbs = source.entry ? [SOURCE_ENTRY_LABEL[source.entry], ...source.path] : [];
  const [filter, setFilter] = useState<Filter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importType, setImportType] = useState<'links' | 'images' | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [analyzing, setAnalyzing] = useState<AssetItem[] | null>(null);
  const [adding, setAdding] = useState<AssetItem[] | null>(null);
  const [windowId, setWindowId] = useState<number>();
  const socialPlatform = isSocialEntry(source.entry) ? source.entry : null;

  useEffect(() => {
    void browser.windows
      .getCurrent()
      .then((win) => setWindowId(win.id))
      .catch(() => undefined);
  }, []);

  const launchSocialHarvest = (platform: SocialPlatform) => {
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
  const tabs = FILTERS.filter((f) => f.id !== 'failed' || counts.failed > 0 || filter === 'failed');
  const visible = assets.filter(FILTERS.find((f) => f.id === filter)!.test);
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

  const summary =
    assets.length === 0
      ? '还没有素材'
      : [
          `共 ${assets.length} 条`,
          `已解析 ${counts.ready}`,
          counts.pending ? `待解析 ${counts.pending}` : null,
          counts.noise ? `疑似噪音 ${counts.noise}` : null,
          counts.needs_manual ? `待补录 ${counts.needs_manual}` : null,
        ]
          .filter(Boolean)
          .join(' · ');

  return (
    <>
      <header className="mb-10 flex items-end justify-between gap-6">
        <div className="min-w-0">
          {crumbs.length > 1 && (
            <div className="mb-1.5 truncate text-xs text-faint">{crumbs.slice(0, -1).join(' / ')}</div>
          )}
          <h1 className="truncate text-2xl font-semibold tracking-tight">{crumbs.at(-1) ?? '素材收件箱'}</h1>
          <p className="mt-2 text-[13px] text-muted">{summary}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {socialPlatform ? (
            <>
              <Button onClick={() => setImportType('images')}>导入图片</Button>
              <Button
                variant={toAnalyze.length > 0 ? 'secondary' : 'primary'}
                onClick={() => launchSocialHarvest(socialPlatform)}
              >
                {SOCIAL_GUIDE[socialPlatform].button}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => setImportType('links')}>粘贴链接</Button>
              <Button onClick={() => setImportType('images')}>导入图片</Button>
              <Button variant={toAnalyze.length > 0 ? 'secondary' : 'primary'} onClick={() => setImporting(true)}>
                导入 Chrome 书签
              </Button>
            </>
          )}
          {toAnalyze.length > 0 && (
            <Button variant="primary" onClick={() => setAnalyzing(toAnalyze)}>
              解析 {toAnalyze.length} 条
            </Button>
          )}
        </div>
      </header>

      <QueueBar />
      <AnalysisBar />
      <InboxSuggestions assets={allAssets} capsules={capsules} />

      {socialPlatform && assets.length === 0 ? (
        <div className="flex flex-col items-start border-t border-line pt-16">
          <h2 className="text-lg font-medium tracking-tight">
            从你的 {SOCIAL_PLATFORM_LABEL[socialPlatform]} 收藏开始
          </h2>
          <p className="mt-3 max-w-[500px] text-[13px] leading-6 text-muted">
            {SOCIAL_GUIDE[socialPlatform].emptyBody}
          </p>
          <Button variant="primary" className="mt-6" onClick={() => launchSocialHarvest(socialPlatform)}>
            {SOCIAL_GUIDE[socialPlatform].button}
          </Button>
        </div>
      ) : allAssets.length === 0 ? (
        <div className="flex flex-col items-start border-t border-line pt-16">
          <h2 className="text-lg font-medium tracking-tight">从吃灰的书签开始</h2>
          <p className="mt-3 max-w-[460px] text-[13px] leading-6 text-muted">
            挑一个存灵感网站的书签文件夹，Taste Agent 会在后台逐个打开它们，记下真实的字体、色值、圆角、阴影与版式宽度，并保存三屏截图，断网也能查看。
          </p>
          <Button variant="primary" className="mt-6" onClick={() => setImporting(true)}>
            选择书签文件夹
          </Button>
        </div>
      ) : (
        <>
          <div className="mb-8 flex items-end justify-between gap-6 border-b border-line text-[13px]">
            <div className="flex gap-6">
              {tabs.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={[
                    '-mb-px border-b pb-2.5 transition-colors',
                    filter === f.id ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink',
                  ].join(' ')}
                >
                  {f.label}
                  <span className="ml-1.5 font-mono text-[11px] tabular-nums text-faint">{counts[f.id]}</span>
                </button>
              ))}
            </div>
            {selected.size > 0 && (
              <div className="-mt-2 flex items-center gap-1 pb-1.5">
                <span className="mr-2 text-xs text-muted">已选 {selected.size} 条</span>
                <Button
                  disabled={selectedAnalyzable.length === 0}
                  onClick={() => setAnalyzing(selectedAnalyzable)}
                >
                  解析所选
                </Button>
                <Button onClick={() => setAdding(selectedAssets)}>加入胶囊</Button>
                <Button variant="ghost" onClick={() => setSelected(new Set())}>取消选择</Button>
              </div>
            )}
          </div>

          {visible.length === 0 ? (
            <p className="text-[13px] text-muted">这个分类下暂时没有素材。</p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(248px,1fr))] gap-x-6 gap-y-10">
              {visible.map((asset) => (
                <AssetCard
                  key={asset.id}
                  asset={asset}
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
    </>
  );
}
