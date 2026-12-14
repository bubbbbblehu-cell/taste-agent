import { formatSourcePath, type AssetItem } from '@taste-agent/core';
import { needsVideoKeyframes } from '../analysis/jobs';
import { acceptSuggestion, dismissSuggestion } from './capsuleActions';
import { Swatch, hostOf, useBlobUrl } from './ui';

function statusLine(asset: AssetItem): { text: string; tone: 'muted' | 'accent' } | null {
  if (needsVideoKeyframes(asset)) {
    return { text: '待补关键帧（需 6 帧拼图后解析）', tone: 'accent' };
  }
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
  layout = 'editorial',
  featured = false,
  showSource,
  selected,
  selecting,
  suggestedCapsuleName,
  onOpen,
  onToggleSelect,
}: {
  asset: AssetItem;
  layout?: 'editorial' | 'moodboard';
  featured?: boolean;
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
  const videoNeedsFrames = needsVideoKeyframes(asset);
  const isMoodboard = layout === 'moodboard';

  return (
      <div
        className={[
          'group flex flex-col',
          isMoodboard ? 'mb-6 break-inside-avoid' : '',
        ].join(' ')}
        data-asset-id={asset.id}
      >
      <div className="relative">
        <button
          type="button"
          onClick={onOpen}
          className={[
            'relative block w-full overflow-hidden rounded-none border bg-paper text-left transition-colors duration-150',
            isMoodboard ? (cover ? '' : 'aspect-[4/3]') : 'aspect-[16/10]',
            selected ? 'border-strong' : 'border-line/80 group-hover:border-strong',
            asset.status === 'noise' ? 'opacity-55' : '',
          ].join(' ')}
        >
          {cover ? (
            <img
              src={cover}
              alt=""
              className={
                isMoodboard
                  ? 'block h-auto w-full object-cover'
                  : 'h-full w-full object-cover object-top'
              }
            />
          ) : (
            <span className="flex h-full min-h-[160px] items-center justify-center px-6 text-center text-xs leading-5 text-faint">
              {asset.status === 'needs_manual' ? '未能自动采集' : '暂无截图'}
            </span>
          )}

          {asset.mediaType === 'video' && (
            <span className="absolute left-2.5 bottom-2.5 rounded-[2px] bg-ink/85 px-1.5 py-0.5 text-[10px] font-medium text-paper">
              {videoNeedsFrames ? '视频 · 待补帧' : '视频 · 6帧'}
            </span>
          )}

          {isMoodboard && (
            <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 bg-ink/80 px-3 py-2.5 text-paper opacity-0 transition-opacity duration-150 group-hover:opacity-100">
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-medium">{asset.title}</span>
                <span className="block truncate text-[10px] text-paper/70">{hostOf(asset.canonicalUrl)}</span>
              </span>
              {swatches.length > 0 && (
                <span className="flex shrink-0 -space-x-0.5">
                  {swatches.slice(0, 4).map((hex) => (
                    <Swatch key={hex} hex={hex} size={9} />
                  ))}
                </span>
              )}
            </span>
          )}
        </button>

        {onToggleSelect && (
          <label
            className={[
              'absolute left-2.5 top-2.5 flex h-6 w-6 cursor-pointer items-center justify-center rounded-[2px] border border-line-mid bg-paper/95 transition-opacity duration-150',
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

      {!isMoodboard && (
        <button type="button" onClick={onOpen} className="mt-3 flex items-start justify-between gap-3 text-left">
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium text-ink transition-colors duration-150">
              {asset.title}
            </span>
            <span className="mt-0.5 block truncate text-[11px] text-faint">
              {hostOf(asset.canonicalUrl)}
              {showSource ? ` · ${formatSourcePath(asset)}` : ''}
            </span>
          </span>
          <span className="mt-0.5 flex shrink-0 items-center gap-2 opacity-60 transition-opacity duration-150 group-hover:opacity-100">
            {score !== null && <span className="font-mono text-[11px] tabular-nums text-muted">{score.toFixed(0)}/10</span>}
            {swatches.length > 0 && (
              <span className="flex -space-x-0.5">
                {swatches.map((hex) => (
                  <Swatch key={hex} hex={hex} size={9} />
                ))}
              </span>
            )}
          </span>
        </button>
      )}

      {status && (
        <div className={['mt-1.5 text-[11px]', status.tone === 'accent' ? 'text-accent' : 'text-muted'].join(' ')}>
          {status.text}
        </div>
      )}

      {asset.capsuleSuggestion && suggestedCapsuleName && (
        <div className="mt-2 flex items-center gap-2 text-[11px]">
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
