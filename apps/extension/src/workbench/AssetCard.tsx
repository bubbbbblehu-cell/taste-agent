import { formatSourcePath, type AssetItem } from '@taste-agent/core';
import { acceptSuggestion, dismissSuggestion } from './capsuleActions';
import { Swatch, hostOf, useBlobUrl } from './ui';

function statusLine(asset: AssetItem): { text: string; tone: 'muted' | 'accent' } | null {
  switch (asset.status) {
    case 'needs_manual':
      return { text: '待手动补录', tone: 'accent' };
    case 'analyzing':
      return { text: '解析中…', tone: 'muted' };
    case 'failed':
      return { text: '解析失败', tone: 'accent' };
    case 'noise':
      return { text: '疑似噪音', tone: 'muted' };
    default:
      return null;
  }
}

export function AssetCard({
  asset,
  showSource,
  selected,
  selecting,
  suggestedCapsuleName,
  onOpen,
  onToggleSelect,
}: {
  asset: AssetItem;
  showSource?: boolean;
  selected?: boolean;
  /** Some card is selected, so checkboxes stay visible on every card. */
  selecting?: boolean;
  suggestedCapsuleName?: string;
  onOpen: () => void;
  onToggleSelect?: () => void;
}) {
  const cover = useBlobUrl(asset.localMedia.coverBlobKey);
  const tokens = asset.rawWebTokens;
  const swatches = tokens
    ? [...new Set([...tokens.colors.background.slice(0, 2), ...tokens.colors.text.slice(0, 1), ...tokens.colors.accent.slice(0, 2)])]
    : (asset.dna?.palette.slice(0, 5).map((p) => p.hex) ?? []);
  const status = statusLine(asset);
  const score = asset.dna && asset.status !== 'noise' ? asset.dna.aestheticScore : null;

  return (
    <div className="group flex flex-col" data-asset-id={asset.id}>
      <div className="relative">
        <button
          type="button"
          onClick={onOpen}
          className={[
            'block aspect-[16/10] w-full overflow-hidden rounded-md border bg-sunken text-left transition-colors',
            selected ? 'border-ink' : 'border-line group-hover:border-ink/25',
            asset.status === 'noise' ? 'opacity-60' : '',
          ].join(' ')}
        >
          {cover ? (
            <img src={cover} alt="" className="h-full w-full object-cover object-top" />
          ) : (
            <span className="flex h-full items-center justify-center px-6 text-center text-xs leading-5 text-faint">
              {asset.status === 'needs_manual' ? '未能自动采集' : '暂无截图'}
            </span>
          )}
        </button>
        {onToggleSelect && (
          <label
            className={[
              'absolute left-2 top-2 flex h-6 w-6 cursor-pointer items-center justify-center rounded bg-paper/90 ring-1 ring-line transition-opacity',
              selected || selecting ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
            ].join(' ')}
          >
            <input
              type="checkbox"
              aria-label="选择"
              className="accent-[var(--color-ink)]"
              checked={!!selected}
              onChange={onToggleSelect}
            />
          </label>
        )}
      </div>

      <button type="button" onClick={onOpen} className="mt-3 flex items-start justify-between gap-3 text-left">
        <span className="min-w-0">
          <span className="block truncate text-[13px] font-medium">{asset.title}</span>
          <span className="mt-0.5 block truncate text-xs text-muted">{hostOf(asset.canonicalUrl)}</span>
          {showSource && <span className="mt-0.5 block truncate text-xs text-faint">{formatSourcePath(asset)}</span>}
        </span>
        <span className="mt-0.5 flex shrink-0 items-center gap-2">
          {score !== null && <span className="font-mono text-[11px] tabular-nums text-muted">{score.toFixed(0)}/10</span>}
          {swatches.length > 0 && (
            <span className="flex -space-x-1">
              {swatches.map((hex) => (
                <Swatch key={hex} hex={hex} />
              ))}
            </span>
          )}
        </span>
      </button>

      {status && (
        <div className={['mt-1.5 text-xs', status.tone === 'accent' ? 'text-accent' : 'text-muted'].join(' ')}>
          {status.text}
        </div>
      )}

      {asset.capsuleSuggestion && suggestedCapsuleName && (
        <div className="mt-2 flex items-center gap-2 text-xs">
          <span className="min-w-0 truncate text-muted" title={asset.capsuleSuggestion.reason}>
            建议归入「{suggestedCapsuleName}」
          </span>
          <button type="button" className="shrink-0 font-medium text-ink hover:underline" onClick={() => void acceptSuggestion(asset)}>
            加入
          </button>
          <button type="button" className="shrink-0 text-faint hover:text-ink" onClick={() => void dismissSuggestion(asset)}>
            忽略
          </button>
        </div>
      )}
    </div>
  );
}
