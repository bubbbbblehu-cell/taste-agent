import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../storage/db';
import { AssetCard } from './AssetCard';
import { AssetDetail } from './AssetDetail';
import { BookmarkImportDialog } from './BookmarkImportDialog';
import { QueueBar } from './QueueBar';
import { Button } from './ui';

type Filter = 'all' | 'collected' | 'needs_manual';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'collected', label: '已采集' },
  { id: 'needs_manual', label: '待补录' },
];

export function InboxView() {
  const assets = useLiveQuery(() => db.assets.orderBy('capturedAt').reverse().toArray(), [], []);
  const [filter, setFilter] = useState<Filter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const needsManual = assets.filter((a) => a.status === 'needs_manual').length;
  const visible = assets.filter((a) => {
    if (filter === 'needs_manual') return a.status === 'needs_manual';
    if (filter === 'collected') return a.status !== 'needs_manual';
    return true;
  });
  const opened = assets.find((a) => a.id === openId);

  return (
    <>
      <header className="mb-10 flex items-end justify-between gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">素材收件箱</h1>
          <p className="mt-2 text-[13px] text-muted">
            {assets.length === 0
              ? '还没有素材'
              : `共 ${assets.length} 条 · 待解析 ${assets.length - needsManual} · 待补录 ${needsManual}`}
          </p>
        </div>
        <Button variant="primary" onClick={() => setImporting(true)}>
          导入 Chrome 书签
        </Button>
      </header>

      <QueueBar />

      {assets.length === 0 ? (
        <div className="flex flex-col items-start border-t border-line pt-16">
          <h2 className="text-lg font-medium tracking-tight">从吃灰的书签开始</h2>
          <p className="mt-3 max-w-[460px] text-[13px] leading-6 text-muted">
            挑一个存灵感网站的书签文件夹，Taste Agent 会在一个独立窗口里逐个打开它们，记下真实的字体、色值、圆角、阴影与版式宽度，并保存三屏截图，断网也能查看。
          </p>
          <Button variant="primary" className="mt-6" onClick={() => setImporting(true)}>
            选择书签文件夹
          </Button>
        </div>
      ) : (
        <>
          <div className="mb-8 flex gap-6 border-b border-line text-[13px]">
            {FILTERS.map((f) => (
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
              </button>
            ))}
          </div>

          {visible.length === 0 ? (
            <p className="text-[13px] text-muted">这个分类下暂时没有素材。</p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(248px,1fr))] gap-x-6 gap-y-10">
              {visible.map((asset) => (
                <AssetCard key={asset.id} asset={asset} onOpen={() => setOpenId(asset.id)} />
              ))}
            </div>
          )}
        </>
      )}

      {opened && <AssetDetail asset={opened} onClose={() => setOpenId(null)} />}
      {importing && <BookmarkImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}
