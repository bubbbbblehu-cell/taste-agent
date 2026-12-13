import { useEffect, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatSourcePath, PROVIDER_META, type AssetItem, type ProviderId } from '@taste-agent/core';
import { db } from '../storage/db';
import { canAnalyze } from '../analysis/jobs';
import { deleteAsset, recollectAsset, restoreFromNoise, saveUserNote } from './assetActions';
import { removeAssetFromCapsule } from './capsuleActions';
import { Button, SectionLabel, Swatch, formatUsage, hostOf, textareaClass, useBlobUrl } from './ui';

const DOMAIN_LABEL: Record<NonNullable<AssetItem['dna']>['domain'], string> = {
  web_ui: '网页界面',
  mobile_ui: '移动端界面',
  video_film: '影视',
  motion_graphic: '动态图形',
  editorial_graphic: '平面编排',
  photography: '摄影',
  other: '其他',
};
const DENSITY_LABEL = { airy: '疏朗', balanced: '适中', dense: '紧凑' } as const;
const CONTRAST_LABEL = { low: '低', medium: '中', high: '高' } as const;
const PACING_LABEL = { slow: '慢', medium: '中', fast: '快', rhythmic: '卡点' } as const;
const ROLE_LABEL = { bg: '背景', surface: '表面', text: '文字', accent: '强调' } as const;

function Frame({ blobKey, label }: { blobKey: string; label: string }) {
  const url = useBlobUrl(blobKey);
  return (
    <figure>
      <div className="overflow-hidden rounded-md border border-line bg-sunken">
        {url ? <img src={url} alt="" className="block w-full" /> : <div className="aspect-[16/10]" />}
      </div>
      <figcaption className="mt-1.5 font-mono text-[11px] text-faint">
        {label}
      </figcaption>
    </figure>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_1fr] gap-4 border-t border-line py-3 text-[13px]">
      <div className="text-muted">{label}</div>
      <div className="min-w-0 leading-6">{children}</div>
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

function NoteEditor({ asset }: { asset: AssetItem }) {
  const [likes, setLikes] = useState(asset.userNote?.likes ?? '');
  const [dislikes, setDislikes] = useState(asset.userNote?.dislikes ?? '');
  const dirty = likes !== (asset.userNote?.likes ?? '') || dislikes !== (asset.userNote?.dislikes ?? '');
  return (
    <section className="mt-10">
      <SectionLabel>我的批注</SectionLabel>
      <div className="grid gap-3">
        <textarea
          rows={2}
          className={textareaClass}
          placeholder="喜欢它哪里？例如：标题字重很克制，留白像杂志"
          value={likes}
          onChange={(e) => setLikes(e.target.value)}
        />
        <textarea
          rows={2}
          className={textareaClass}
          placeholder="不喜欢哪里？会变成这个胶囊的禁令候选"
          value={dislikes}
          onChange={(e) => setDislikes(e.target.value)}
        />
      </div>
      <div className="mt-2 flex items-center justify-between text-xs text-faint">
        <span>批注会作为最高优先级的线索参与解析与提炼。</span>
        <Button disabled={!dirty} onClick={() => saveUserNote(asset, { likes, dislikes })}>保存批注</Button>
      </div>
    </section>
  );
}

export function AssetDetail({
  asset,
  previewFirst = false,
  onClose,
  onAnalyze,
  onAddToCapsule,
}: {
  asset: AssetItem;
  previewFirst?: boolean;
  onClose: () => void;
  onAnalyze: (asset: AssetItem) => void;
  onAddToCapsule: (asset: AssetItem) => void;
}) {
  const queueEntry = useLiveQuery(() => db.queue.filter((q) => q.assetId === asset.id).first(), [asset.id]);
  const job = useLiveQuery(() => db.analysis.get(asset.id), [asset.id]);
  const capsules = useLiveQuery(async () => (await db.capsules.bulkGet(asset.capsuleIds)).filter((c) => !!c), [asset.capsuleIds], []);
  const tokens = asset.rawWebTokens;
  const frames = asset.localMedia.frameBlobKeys?.length
    ? asset.localMedia.frameBlobKeys
    : asset.localMedia.coverBlobKey ? [asset.localMedia.coverBlobKey] : [];
  const sourceUrl = asset.sourceUrl ?? asset.canonicalUrl;
  const dna = asset.dna;
  const meta = asset.analysis;
  const inQueue = job?.status === 'queued' || job?.status === 'running';
  const screenshots = frames.length > 0 && (
    <section className="mt-10">
      <SectionLabel>{asset.mediaType === 'image' ? '本地图片' : '视口截图'}</SectionLabel>
      <div className="space-y-6">
        {frames.map((key, i) => (
          <Frame key={key} blobKey={key} label={`${asset.mediaType === 'image' ? '图片' : '画面'} ${i + 1}`} />
        ))}
      </div>
    </section>
  );
  const notes = <NoteEditor key={asset.id} asset={asset} />;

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
            {/^https?:\/\//i.test(sourceUrl) && <a
              href={sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-1 inline-block max-w-full truncate text-[13px] text-muted underline decoration-line underline-offset-4 hover:text-ink"
            >
              {hostOf(sourceUrl)} ↗
            </a>}
            <div className="mt-1 text-xs text-faint">来源：{formatSourcePath(asset)}</div>
          </div>
          <Button autoFocus={previewFirst} variant="ghost" onClick={onClose}>关闭</Button>
        </div>

        {asset.status === 'needs_manual' && (
          <div className="mt-6 rounded-md bg-accent-soft px-4 py-3 text-[13px] leading-6 text-accent">
            未能自动采集{queueEntry?.message ? `：${queueEntry.message}` : ''}。可以先在普通标签页登录或打开该网站，再点「重新采集」。
          </div>
        )}
        {asset.status === 'failed' && (
          <div className="mt-6 rounded-md bg-accent-soft px-4 py-3 text-[13px] leading-6 text-accent">
            解析失败{meta?.error ? `：${meta.error}` : ''}
          </div>
        )}
        {asset.status === 'noise' && (
          <div className="mt-6 flex items-start justify-between gap-4 rounded-md bg-sunken px-4 py-3 text-[13px] leading-6">
            <span className="text-muted">
              模型判断这条可能不是审美素材{meta?.noiseReason ? `：${meta.noiseReason}` : ''}。它不会参与智能分组。
            </span>
            <Button className="shrink-0" onClick={() => restoreFromNoise(asset)}>恢复为有效素材</Button>
          </div>
        )}
        {inQueue && (
          <div className="mt-6 rounded-md bg-sunken px-4 py-3 text-[13px] text-muted">
            {job?.status === 'running' ? '正在解析…' : '已加入解析队列'}
          </div>
        )}

        <section className="mt-6 flex flex-wrap items-center gap-2">
          {canAnalyze(asset) && !inQueue && (
            <Button variant={dna ? 'secondary' : 'primary'} onClick={() => onAnalyze(asset)}>
              {dna || asset.status === 'failed' ? '重新解析' : '解析'}
            </Button>
          )}
          <Button onClick={() => onAddToCapsule(asset)}>加入胶囊</Button>
          {capsules.map((c) => (
            <span key={c!.id} className="inline-flex h-8 items-center gap-2 rounded-md bg-sunken px-3 text-xs">
              {c!.name}
              <button
                type="button"
                aria-label={`移出 ${c!.name}`}
                className="text-faint hover:text-ink"
                onClick={() => removeAssetFromCapsule(c!.id, asset.id)}
              >
                ✕
              </button>
            </span>
          ))}
        </section>

        {previewFirst && <>{screenshots}{notes}</>}

        {dna && (
          <section className="mt-10">
            <SectionLabel>审美 DNA</SectionLabel>
            <p className="mb-4 text-[15px] leading-7">{dna.summary}</p>
            {meta?.limitedPrecision && (
              <p className="mb-4 text-xs leading-5 text-muted">
                精度有限：只根据封面、文案和作者解析，节奏与镜头运动是推测的。
              </p>
            )}
            <Row label="领域 · 评分">
              {DOMAIN_LABEL[dna.domain]} · <span className="font-mono text-xs">{dna.aestheticScore}/10</span>
            </Row>
            <Row label="配色">
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {dna.palette.map((p) => (
                  <span key={`${p.role}-${p.hex}`} className="inline-flex items-center gap-1.5 font-mono text-xs">
                    <Swatch hex={p.hex} size={14} />
                    {p.hex}
                    <span className="font-sans text-faint">{ROLE_LABEL[p.role]}</span>
                  </span>
                ))}
              </div>
            </Row>
            <Row label="视觉特征">
              密度{DENSITY_LABEL[dna.visualTraits.density]} · 对比{CONTRAST_LABEL[dna.visualTraits.contrast]}
              {dna.visualTraits.typographyMood && <div className="text-muted">字体：{dna.visualTraits.typographyMood}</div>}
              {dna.visualTraits.surfaceStyle && <div className="text-muted">质感：{dna.visualTraits.surfaceStyle}</div>}
              {dna.visualTraits.composition && <div className="text-muted">构图：{dna.visualTraits.composition}</div>}
            </Row>
            {dna.videoTraits && (
              <Row label="视频特征">
                节奏{PACING_LABEL[dna.videoTraits.pacing]}
                {dna.videoTraits.cameraMovement.length > 0 && ` · ${dna.videoTraits.cameraMovement.join('、')}`}
                <div className="text-muted">调色：{dna.videoTraits.colorGrading}</div>
                <div className="text-muted">剪辑：{dna.videoTraits.editingStyle}</div>
                {dna.videoTraits.subtitleStyle && <div className="text-muted">字幕：{dna.videoTraits.subtitleStyle}</div>}
              </Row>
            )}
            {dna.inferredAntiPatterns.length > 0 && (
              <Row label="推断禁令">
                <ul className="space-y-1">
                  {dna.inferredAntiPatterns.map((rule) => (
                    <li key={rule}>{rule}</li>
                  ))}
                </ul>
              </Row>
            )}
            {dna.tags.length > 0 && (
              <Row label="标签">
                <div className="flex flex-wrap gap-1.5">
                  {dna.tags.map((tag) => (
                    <span key={tag} className="rounded bg-sunken px-2 py-0.5 text-xs">{tag}</span>
                  ))}
                </div>
              </Row>
            )}
            {meta && (
              <p className="mt-3 font-mono text-[11px] leading-5 text-faint">
                {PROVIDER_META[meta.provider as ProviderId]?.label ?? meta.provider} · {meta.model} ·{' '}
                {formatUsage(meta.usage)} · {new Date(meta.analyzedAt).toLocaleString()}
              </p>
            )}
          </section>
        )}

        {!previewFirst && <>{notes}{screenshots}</>}

        {tokens && (
          <section className="mt-10">
            <SectionLabel>真实 CSS Token</SectionLabel>
            <Row label="标题字体"><MonoList items={tokens.fonts.heading} /></Row>
            <Row label="正文字体"><MonoList items={tokens.fonts.body} /></Row>
            <Row label="背景色"><ColorList colors={tokens.colors.background} /></Row>
            <Row label="文字色"><ColorList colors={tokens.colors.text} /></Row>
            <Row label="强调色"><ColorList colors={tokens.colors.accent} /></Row>
            <Row label="圆角"><MonoList items={tokens.radii} /></Row>
            <Row label="阴影"><MonoList items={tokens.shadows} /></Row>
            <Row label="内容最大宽度">
              <span className="font-mono text-xs">{tokens.maxWidth ?? '未检测到'}</span>
            </Row>
          </section>
        )}

        <section className="mt-10 flex items-center justify-between border-t border-line pt-6">
          <div className="font-mono text-[11px] text-faint">{new Date(asset.capturedAt).toLocaleString()}</div>
          <div className="flex gap-1">
            {asset.mediaType === 'website' && (
              <Button
                onClick={async () => {
                  await recollectAsset(asset);
                  onClose();
                }}
              >
                重新采集
              </Button>
            )}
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
