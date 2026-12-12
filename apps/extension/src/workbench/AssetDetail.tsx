import { useEffect, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { AssetItem } from '@taste-agent/core';
import { db } from '../storage/db';
import { deleteAsset, recollectAsset } from './assetActions';
import { Button, SectionLabel, Swatch, hostOf, useBlobUrl } from './ui';

function Frame({ blobKey, index }: { blobKey: string; index: number }) {
  const url = useBlobUrl(blobKey);
  return (
    <figure>
      <div className="overflow-hidden rounded-md border border-line bg-sunken">
        {url ? <img src={url} alt="" className="block w-full" /> : <div className="aspect-[16/10]" />}
      </div>
      <figcaption className="mt-1.5 font-mono text-[11px] text-faint">
        viewport {String(index + 1).padStart(2, '0')}
      </figcaption>
    </figure>
  );
}

function TokenRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_1fr] gap-4 border-t border-line py-3 text-[13px]">
      <div className="text-muted">{label}</div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function ColorList({ colors }: { colors: string[] }) {
  if (colors.length === 0) return <span className="text-faint">未检测到</span>;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2">
      {colors.map((hex) => (
        <span key={hex} className="inline-flex items-center gap-1.5 font-mono text-xs">
          <Swatch hex={hex} size={14} />
          {hex}
        </span>
      ))}
    </div>
  );
}

function MonoList({ items }: { items: string[] }) {
  if (items.length === 0) return <span className="text-faint">未检测到</span>;
  return (
    <ul className="space-y-1">
      {items.map((item) => (
        <li key={item} className="break-words font-mono text-xs leading-5">{item}</li>
      ))}
    </ul>
  );
}

export function AssetDetail({ asset, onClose }: { asset: AssetItem; onClose: () => void }) {
  const queueEntry = useLiveQuery(
    () => db.queue.filter((q) => q.assetId === asset.id).first(),
    [asset.id]
  );
  const tokens = asset.rawWebTokens;
  const frames = asset.localMedia.frameBlobKeys ?? [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button type="button" aria-label="关闭" className="flex-1 bg-ink/15" onClick={onClose} />
      <aside className="h-full w-full max-w-[720px] overflow-y-auto border-l border-line bg-paper px-10 py-10">
        <div className="flex items-start justify-between gap-6">
          <div className="min-w-0">
            <h2 className="text-xl font-semibold tracking-tight">{asset.title}</h2>
            <a
              href={asset.canonicalUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-block max-w-full truncate text-[13px] text-muted underline decoration-line underline-offset-4 hover:text-ink"
            >
              {hostOf(asset.canonicalUrl)} ↗
            </a>
          </div>
          <Button variant="ghost" onClick={onClose}>关闭</Button>
        </div>

        {asset.status === 'needs_manual' && (
          <div className="mt-6 rounded-md bg-accent-soft px-4 py-3 text-[13px] leading-6 text-accent">
            未能自动采集{queueEntry?.message ? `：${queueEntry.message}` : ''}。可以先在普通标签页登录或打开该网站，再点「重新采集」。
          </div>
        )}

        {frames.length > 0 && (
          <section className="mt-10">
            <SectionLabel>视口截图</SectionLabel>
            <div className="space-y-6">
              {frames.map((key, i) => (
                <Frame key={key} blobKey={key} index={i} />
              ))}
            </div>
          </section>
        )}

        {tokens && (
          <section className="mt-10">
            <SectionLabel>真实 CSS Token</SectionLabel>
            <TokenRow label="标题字体"><MonoList items={tokens.fonts.heading} /></TokenRow>
            <TokenRow label="正文字体"><MonoList items={tokens.fonts.body} /></TokenRow>
            <TokenRow label="背景色"><ColorList colors={tokens.colors.background} /></TokenRow>
            <TokenRow label="文字色"><ColorList colors={tokens.colors.text} /></TokenRow>
            <TokenRow label="强调色"><ColorList colors={tokens.colors.accent} /></TokenRow>
            <TokenRow label="圆角"><MonoList items={tokens.radii} /></TokenRow>
            <TokenRow label="阴影"><MonoList items={tokens.shadows} /></TokenRow>
            <TokenRow label="内容最大宽度">
              <span className="font-mono text-xs">{tokens.maxWidth ?? '未检测到'}</span>
            </TokenRow>
          </section>
        )}

        <section className="mt-10 flex items-center justify-between border-t border-line pt-6">
          <div className="font-mono text-[11px] text-faint">
            {new Date(asset.capturedAt).toLocaleString()} · {asset.sourcePlatform}
          </div>
          <div className="flex gap-1">
            <Button
              onClick={async () => {
                await recollectAsset(asset);
                onClose();
              }}
            >
              重新采集
            </Button>
            <Button
              variant="ghost"
              onClick={async () => {
                await deleteAsset(asset);
                onClose();
              }}
            >
              删除
            </Button>
          </div>
        </section>
      </aside>
    </div>
  );
}
