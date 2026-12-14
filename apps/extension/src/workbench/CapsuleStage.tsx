import { useEffect, useState } from 'react';
import { formatSourcePath, type AssetItem, type TasteCapsule } from '@taste-agent/core';
import { extractObservedPalette, normalizeHex } from './exhibitionData';
import { Button, Swatch, hostOf, useBlobUrl } from './ui';

function framesOf(asset: AssetItem): string[] {
  if (asset.localMedia.frameBlobKeys?.length) return asset.localMedia.frameBlobKeys;
  return asset.localMedia.coverBlobKey ? [asset.localMedia.coverBlobKey] : [];
}

function StageWork({
  asset,
  lead = false,
  onOpen,
}: {
  asset: AssetItem;
  lead?: boolean;
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
}) {
  const frames = framesOf(asset);
  const [frameIndex, setFrameIndex] = useState(0);
  const safeIndex = frameIndex < frames.length ? frameIndex : 0;
  const image = useBlobUrl(frames[safeIndex]);
  const source = asset.sourceUrl ?? asset.canonicalUrl;
  const sourceText = /^https?:\/\//i.test(source) ? hostOf(source) : formatSourcePath(asset);
  const likes = asset.userNote?.likes?.trim();
  const dislikes = asset.userNote?.dislikes?.trim();
  const isWebsite = asset.mediaType === 'website';

  useEffect(() => {
    setFrameIndex(0);
  }, [asset.id]);

  return (
    <div className="min-w-0 self-start">
      <div className="relative">
        <button
          type="button"
          data-stage-work={asset.id}
          className="group block w-full min-w-0 text-left outline-offset-4"
          onClick={(event) => onOpen(asset.id, event.currentTarget)}
        >
          <span className="relative grid aspect-[16/10] place-items-center overflow-hidden rounded-none border border-line bg-paper transition-colors duration-150 group-hover:border-strong">
            {image ? (
              <img
                src={image}
                alt=""
                className={
                  isWebsite
                    ? 'absolute inset-0 h-full w-full object-cover object-top'
                    : 'absolute inset-0 h-full w-full object-contain'
                }
              />
            ) : (
              <span className="px-3 text-center text-xs text-faint">暂无预览</span>
            )}
            {!lead && frames.length > 1 && (
              <span className="absolute bottom-2 right-2 rounded-[2px] border border-line-mid bg-paper px-1.5 py-0.5 font-mono text-[10px] text-ink">
                {frames.length} 屏
              </span>
            )}
          </span>
          <span className="flex items-start justify-between gap-2 border-b border-line-mid/70 py-3.5 transition-colors duration-150 group-hover:border-strong">
            <span className="min-w-0">
              <span
                className={`block break-words font-semibold text-ink ${lead ? 'text-[18px] leading-[1.3]' : 'text-[14px]'}`}
              >
                {asset.title}
              </span>
              <span className="mt-1 block truncate font-mono text-[11px] text-faint">{sourceText}</span>
              {likes && (
                <span className="mt-1.5 block line-clamp-1 text-xs text-muted">喜欢 · {likes}</span>
              )}
              {dislikes && (
                <span className="mt-0.5 block line-clamp-1 text-xs text-accent">避开 · {dislikes}</span>
              )}
            </span>
            <span aria-hidden="true" className="mt-0.5 shrink-0 text-base text-faint transition-colors duration-150 group-hover:text-ink">
              →
            </span>
          </span>
        </button>
      </div>

      {lead && frames.length > 1 && (
        <div className="mt-2 flex items-center justify-between text-xs text-muted">
          <span className="font-mono text-[11px] tabular-nums">
            {isWebsite ? '视口截图' : '本地画面'} {safeIndex + 1} / {frames.length}
          </span>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="上一张画面"
              className="rounded-[3px] border border-line-mid bg-paper px-2 py-0.5 text-[11px] text-ink transition-colors duration-150 hover:border-strong disabled:opacity-40"
              disabled={safeIndex === 0}
              onClick={() => setFrameIndex((i) => Math.max(0, i - 1))}
            >
              上一屏
            </button>
            <button
              type="button"
              aria-label="下一张画面"
              className="rounded-[3px] border border-line-mid bg-paper px-2 py-0.5 text-[11px] text-ink transition-colors duration-150 hover:border-strong disabled:opacity-40"
              disabled={safeIndex >= frames.length - 1}
              onClick={() => setFrameIndex((i) => Math.min(frames.length - 1, i + 1))}
            >
              下一屏
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function PaletteChips({ palette }: { palette: string[] }) {
  const [copiedHex, setCopiedHex] = useState<string | null>(null);

  const copyHex = async (hex: string) => {
    try {
      await navigator.clipboard.writeText(hex);
      setCopiedHex(hex);
      window.setTimeout(() => setCopiedHex((current) => (current === hex ? null : current)), 1400);
    } catch {
      // Clipboard may be unavailable in restricted contexts; ignore silently.
    }
  };

  return (
    <ul className="mt-2.5 flex flex-wrap gap-2">
      {palette.map((hex) => (
        <li key={hex}>
          <button
            type="button"
            title={`点击复制 ${hex}`}
            onClick={() => void copyHex(hex)}
            className="inline-flex items-center gap-2 rounded-[3px] border border-line-mid bg-paper px-2.5 py-1.5 font-mono text-xs text-ink transition-colors duration-150 hover:border-strong"
          >
            <Swatch hex={hex} size={15} />
            <span>{copiedHex === hex ? '已复制' : hex}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function CapsuleStage({
  capsule,
  members,
  onOpen,
  onOpenWorkbench,
}: {
  capsule: TasteCapsule;
  members: AssetItem[];
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
  onOpenWorkbench: () => void;
}) {
  // Use the capsule's member order within each set, giving works with previews the main stage.
  const exhibits = members.filter((asset) => asset.localMedia.coverBlobKey || asset.localMedia.frameBlobKeys?.length);
  const withPreview = new Set(exhibits.map((asset) => asset.id));
  const [lead, ...others] = [...exhibits, ...members.filter((asset) => !withPreview.has(asset.id))];

  const { positioning, principles, tokenSummary } = capsule.constitution;
  const representativePrinciples = [
    ...principles.filter((rule) => rule.pinned),
    ...principles.filter((rule) => !rule.pinned),
  ].slice(0, 3);

  const capsulePalette = [
    ...new Set(
      tokenSummary.palette
        .map((hex) => normalizeHex(hex) ?? hex.trim().toUpperCase())
        .filter((hex) => hex.length > 0)
    ),
  ];
  const hasConstitution = Boolean(positioning.trim() || principles.length > 0 || capsulePalette.length > 0);
  const observedPalette = hasConstitution ? [] : extractObservedPalette(members);
  const displayedPalette = capsulePalette.length > 0 ? capsulePalette : observedPalette;
  const annotatedCount = members.filter(
    (asset) => !!(asset.userNote?.likes?.trim() || asset.userNote?.dislikes?.trim())
  ).length;

  return (
    <section aria-labelledby="stage-title" className="py-2">
      <header className="mb-10 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <h1
            id="stage-title"
            className="font-display break-words text-[clamp(2.5rem,4.5vw,3.75rem)] leading-[1.1] font-extrabold tracking-[-0.02em] text-ink"
          >
            {capsule.name}
          </h1>
          {capsule.description && (
            <p className="mt-3 max-w-[680px] text-[15px] leading-6 text-muted">{capsule.description}</p>
          )}
        </div>
        <span className="pb-1 font-mono text-xs tabular-nums text-faint">
          {members.length} 件作品{annotatedCount > 0 ? ` · ${annotatedCount} 件有批注` : ''}
        </span>
      </header>

      {lead ? (
        <div className={`grid gap-8 ${others.length ? 'lg:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)]' : ''}`}>
          <StageWork key={lead.id} asset={lead} lead onOpen={onOpen} />
          {others.length > 0 && (
            <ul className="grid content-start gap-6 sm:max-lg:grid-cols-2">
              {others.slice(0, 2).map((asset) => (
                <li key={asset.id}>
                  <StageWork asset={asset} onOpen={onOpen} />
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="border-t border-line-mid py-16">
          <p className="text-sm text-muted">将素材加入胶囊后，就可以在这里浏览作品。</p>
          <Button className="mt-4" onClick={onOpenWorkbench}>
            回到工作台添加素材
          </Button>
        </div>
      )}

      {members.length > 0 && (
        <div className="mt-12 flex flex-wrap gap-x-12 gap-y-8 border-t border-line-mid pt-8">
          <div className="min-w-0 flex-[2_1_360px]">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[11px] font-medium uppercase tracking-[0.04em] text-faint">代表原则</h2>
              {principles.length > representativePrinciples.length && (
                <button
                  type="button"
                  onClick={onOpenWorkbench}
                  className="text-xs text-muted underline-offset-4 hover:text-ink hover:underline"
                >
                  共 {principles.length} 条 · 在工作台查看全部
                </button>
              )}
            </div>
            {positioning.trim() && (
              <p className="mt-3 text-[15px] leading-6 font-medium text-ink">{positioning}</p>
            )}
            {representativePrinciples.length > 0 ? (
              <ul className="mt-4 space-y-2.5">
                {representativePrinciples.map((rule) => (
                  <li key={rule.id} className="flex items-start gap-2.5 text-[14px] leading-6 text-ink">
                    <span aria-hidden="true" className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-[1px] bg-accent" />
                    <span className="min-w-0 flex-1">
                      {rule.text}
                      {rule.pinned && (
                        <span className="ml-2 inline-block rounded-[2px] border border-accent/30 bg-accent-soft px-1.5 py-0.5 align-middle text-[10px] font-medium text-accent">
                          已锁定
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            ) : !positioning.trim() ? (
              <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted">
                <span>尚未提炼审美宪法。</span>
                <button
                  type="button"
                  onClick={onOpenWorkbench}
                  className="text-xs font-medium text-ink underline underline-offset-4"
                >
                  前往工作台提炼
                </button>
              </div>
            ) : null}
          </div>

          {displayedPalette.length > 0 && (
            <div className="min-w-0 flex-1">
              <h2 className="text-[11px] font-medium uppercase tracking-[0.04em] text-faint">
                {capsulePalette.length > 0 ? '胶囊色板' : '素材观察色板（尚未提炼宪法）'}
              </h2>
              <PaletteChips palette={displayedPalette} />
            </div>
          )}
        </div>
      )}

      {others.length > 2 && (
        <section className="mt-14 border-t border-line-mid pt-8">
          <h2 className="mb-6 text-[11px] font-medium uppercase tracking-[0.04em] text-faint">更多作品</h2>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,240px),1fr))] gap-6">
            {others.slice(2).map((asset) => (
              <li key={asset.id}>
                <StageWork asset={asset} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
