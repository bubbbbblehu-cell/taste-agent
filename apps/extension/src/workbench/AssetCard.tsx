import type { AssetItem } from '@taste-agent/core';
import { Swatch, hostOf, useBlobUrl } from './ui';

export function AssetCard({ asset, onOpen }: { asset: AssetItem; onOpen: () => void }) {
  const cover = useBlobUrl(asset.localMedia.coverBlobKey);
  const tokens = asset.rawWebTokens;
  const swatches = tokens
    ? [...new Set([...tokens.colors.background.slice(0, 2), ...tokens.colors.text.slice(0, 1), ...tokens.colors.accent.slice(0, 2)])]
    : [];

  return (
    <button type="button" onClick={onOpen} className="group flex flex-col text-left">
      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-md border border-line bg-sunken transition-colors group-hover:border-ink/25">
        {cover ? (
          <img src={cover} alt="" className="h-full w-full object-cover object-top" />
        ) : (
          <div className="flex h-full items-center justify-center px-6 text-center text-xs leading-5 text-faint">
            {asset.status === 'needs_manual' ? '未能自动采集' : '暂无截图'}
          </div>
        )}
      </div>

      <div className="mt-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium">{asset.title}</div>
          <div className="mt-0.5 truncate text-xs text-muted">{hostOf(asset.canonicalUrl)}</div>
        </div>
        {swatches.length > 0 && (
          <div className="mt-1 flex shrink-0 -space-x-1">
            {swatches.map((hex) => (
              <Swatch key={hex} hex={hex} />
            ))}
          </div>
        )}
      </div>

      {asset.status === 'needs_manual' && (
        <div className="mt-1.5 text-xs text-accent">待手动补录</div>
      )}
    </button>
  );
}
