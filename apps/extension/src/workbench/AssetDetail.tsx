import { useEffect, useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatSourcePath, PROVIDER_META, type AssetItem, type ProviderId } from '@taste-agent/core';
import { db } from '../storage/db';
import { canAnalyze, needsVideoKeyframes } from '../analysis/jobs';
import { requestVideoKeyframes } from '../messages';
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
const ARCHETYPE_LABEL: Record<NonNullable<NonNullable<AssetItem['dna']>['surfaceArchetype']>, string> = {
  showcase: '展示站 / 作品集',
  editorial: '编辑 / 阅读型',
  product_app: '工具 / 应用界面',
  marketing: '官网 / 落地页',
  graphic: '平面 / 摄影',
};
const DENSITY_LABEL = { airy: '疏朗', balanced: '适中', dense: '紧凑' } as const;
const CONTRAST_LABEL = { low: '低', medium: '中', high: '高' } as const;
const PACING_LABEL = { slow: '慢', medium: '中', fast: '快', rhythmic: '卡点' } as const;
const ROLE_LABEL = { bg: '背景', surface: '表面', text: '文字', accent: '强调' } as const;

function Frame({ blobKey, label }: { blobKey: string; label: string }) {
  const url = useBlobUrl(blobKey);
  return (
    <figure>
      <div className="overflow-hidden rounded-none border border-line bg-paper">
        {url ? <img src={url} alt="" className="block w-full" /> : <div className="aspect-[16/10]" />}
      </div>
      <figcaption className="mt-2 font-mono text-[11px] text-faint">
        {label}
      </figcaption>
    </figure>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_1fr] gap-4 border-t border-line py-3 text-[13px]">
      <div className="text-faint">{label}</div>
      <div className="min-w-0 leading-6 text-ink">{children}</div>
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
    <section className="mt-8">
      <SectionLabel>我的批注</SectionLabel>
      <div className="grid gap-2.5">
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

/**
 * Immersive Gallery Lightbox: left 60% warm-paper visual stage for full-size artwork inspection,
 * right 40% clean white editorial sheet for annotations, Aesthetic DNA, and real CSS tokens.
 */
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
  const [capturingFrames, setCapturingFrames] = useState(false);
  const [captureMsg, setCaptureMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const tokens = asset.rawWebTokens;
  const frames = asset.localMedia.frameBlobKeys?.length
    ? asset.localMedia.frameBlobKeys
    : asset.localMedia.coverBlobKey ? [asset.localMedia.coverBlobKey] : [];
  const sourceUrl = asset.sourceUrl ?? asset.canonicalUrl;
  const videoNeedsFrames = needsVideoKeyframes(asset);
  const canCaptureKeyframes = asset.mediaType === 'video' && /^https?:\/\//i.test(sourceUrl);
  const dna = asset.dna;
  const meta = asset.analysis;
  const inQueue = job?.status === 'queued' || job?.status === 'running';
  const mediaLabel =
    asset.mediaType === 'image' ? '本地图片' : asset.mediaType === 'video' ? '视频画面与拼图' : '视口截图';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 lg:p-8">
      <button type="button" aria-label="关闭" className="fixed inset-0 bg-ink/35" onClick={onClose} />
      <aside className="relative z-10 grid h-[90vh] w-full max-w-[1320px] overflow-hidden rounded-[3px] border border-strong bg-paper lg:grid-cols-[minmax(0,1.45fr)_minmax(380px,460px)]">
        {/* Left: Immersive Warm-Paper Artwork Stage */}
        <div className="min-h-0 overflow-y-auto bg-stage px-6 py-8 lg:px-10 lg:py-10">
          <div className="mb-5 flex items-center justify-between text-[11px] uppercase tracking-[0.06em] text-faint">
            <span>{mediaLabel}</span>
            {frames.length > 0 && <span className="font-mono">{frames.length} 帧</span>}
          </div>
          {frames.length > 0 ? (
            <div className="space-y-8">
              {frames.map((key, i) => (
                <Frame
                  key={key}
                  blobKey={key}
                  label={
                    asset.mediaType === 'image'
                      ? `图片 ${i + 1}`
                      : asset.mediaType === 'video'
                        ? i === 0
                          ? '视频封面'
                          : '关键帧 Storyboard 拼图'
                        : `画面 ${i + 1}`
                  }
                />
              ))}
            </div>
          ) : (
            <div className="flex h-full min-h-[320px] items-center justify-center border border-dashed border-line-mid text-xs text-faint">
              {asset.status === 'needs_manual' ? '未能自动采集画面' : '暂无本地预览画面'}
            </div>
          )}
        </div>

        {/* Right: Quiet White Editorial Info Sheet */}
        <div className="min-h-0 overflow-y-auto border-t border-line bg-paper px-7 py-7 lg:border-l lg:border-t-0 lg:px-8 lg:py-8">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-[20px] font-semibold leading-[1.3] tracking-[-0.01em] text-ink">{asset.title}</h2>
              {/^https?:\/\//i.test(sourceUrl) && (
                <a
                  href={sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-block max-w-full truncate text-[13px] text-muted underline decoration-line underline-offset-4 hover:text-ink"
                >
                  {hostOf(sourceUrl)} ↗
                </a>
              )}
              <div className="mt-1 text-xs text-faint">来源：{formatSourcePath(asset)}</div>
            </div>
            <Button autoFocus={previewFirst} variant="ghost" onClick={onClose}>关闭</Button>
          </div>

          {videoNeedsFrames && (
            <div className="mt-5 rounded-[3px] border border-accent/25 bg-accent-soft px-4 py-3 text-[13px] leading-6 text-accent">
              这条视频目前只有封面，不再支持仅靠封面解析。请点击下方「补抓关键帧」连拍 6 帧拼成 1 张 Storyboard 后，即可准确分析运镜与节奏。
            </div>
          )}
          {asset.status === 'needs_manual' && (
            <div className="mt-5 rounded-[3px] border border-accent/25 bg-accent-soft px-4 py-3 text-[13px] leading-6 text-accent">
              未能自动采集{queueEntry?.message ? `：${queueEntry.message}` : ''}。可以先在普通标签页登录或打开该网站，再点「重新采集」。
            </div>
          )}
          {asset.status === 'failed' && (
            <div className="mt-5 rounded-[3px] border border-accent/25 bg-accent-soft px-4 py-3 text-[13px] leading-6 text-accent">
              解析失败{meta?.error ? `：${meta.error}` : ''}
            </div>
          )}
          {asset.status === 'noise' && (
            <div className="mt-5 flex items-start justify-between gap-4 rounded-[3px] border border-line bg-stage px-4 py-3 text-[13px] leading-6">
              <span className="text-muted">
                模型判断这条可能不是审美素材{meta?.noiseReason ? `：${meta.noiseReason}` : ''}。它不会参与智能分组。
              </span>
              <Button className="shrink-0" onClick={() => restoreFromNoise(asset)}>恢复为有效素材</Button>
            </div>
          )}
          {inQueue && (
            <div className="mt-5 rounded-[3px] border border-line bg-stage px-4 py-3 text-[13px] text-muted">
              {job?.status === 'running' ? '正在解析…' : '已加入解析队列'}
            </div>
          )}

          <section className="mt-5 flex flex-wrap items-center gap-2">
            {canAnalyze(asset) && !inQueue && (
              <Button variant={dna ? 'secondary' : 'primary'} onClick={() => onAnalyze(asset)}>
                {dna || asset.status === 'failed' ? '重新解析' : '解析'}
              </Button>
            )}
            {canCaptureKeyframes && (
              <Button
                variant={videoNeedsFrames ? 'primary' : 'secondary'}
                disabled={capturingFrames}
                title="打开原视频页播放并连拍 6 帧拼成 1 张 Storyboard，用于解析运镜与剪辑节奏"
                onClick={async () => {
                  setCapturingFrames(true);
                  setCaptureMsg(null);
                  try {
                    const win = await browser.windows.getCurrent().catch(() => undefined);
                    const res = await requestVideoKeyframes(asset.id, win?.id);
                    setCaptureMsg({
                      tone: 'ok',
                      text: `已补抓 ${res.frameCount} 帧并合成为 1 张 Storyboard 拼图，点击「解析」即可分析运镜与节奏。`,
                    });
                  } catch (err) {
                    setCaptureMsg({
                      tone: 'err',
                      text: err instanceof Error ? err.message : String(err),
                    });
                  } finally {
                    setCapturingFrames(false);
                  }
                }}
              >
                {capturingFrames ? '正在补抓关键帧…' : frames.length > 1 ? '重抓关键帧' : '补抓关键帧'}
              </Button>
            )}
            <Button onClick={() => onAddToCapsule(asset)}>加入胶囊</Button>
            {capsules.map((c) => (
              <span key={c!.id} className="inline-flex h-8 items-center gap-2 rounded-[3px] border border-line bg-stage px-3 text-xs">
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
          {captureMsg && (
            <p
              role="status"
              className={`mt-3 text-xs leading-5 ${captureMsg.tone === 'ok' ? 'text-ok' : 'text-accent'}`}
            >
              {captureMsg.text}
            </p>
          )}

          <NoteEditor key={asset.id} asset={asset} />

          {dna && (
            <section className="mt-8">
              <SectionLabel>审美 DNA</SectionLabel>
              <p className="mb-4 text-[14px] leading-6 text-ink">{dna.summary}</p>
              {meta?.limitedPrecision && (
                <p className="mb-4 text-xs leading-5 text-muted">
                  旧版仅封面解析结果，建议点击上方「补抓关键帧」并重新解析以获得准确的运镜与节奏分析。
                </p>
              )}
              <Row label="领域 · 评分">
                {DOMAIN_LABEL[dna.domain]}
                {dna.surfaceArchetype && ` · ${ARCHETYPE_LABEL[dna.surfaceArchetype]}`} ·{' '}
                <span className="font-mono text-xs">{dna.aestheticScore}/10</span>
              </Row>
              {dna.aestheticAnchor && (
                <Row label="审美支点">{dna.aestheticAnchor}</Row>
              )}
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
                      <span key={tag} className="rounded-[2px] border border-line bg-stage px-2 py-0.5 text-xs">{tag}</span>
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

          {tokens && (
            <section className="mt-8">
              <SectionLabel>真实 CSS Token</SectionLabel>
              <Row label="标题字体"><MonoList items={tokens.fonts.heading} /></Row>
              <Row label="正文字体"><MonoList items={tokens.fonts.body} /></Row>
              {tokens.typeScale && (
                <Row label="实测字阶">
                  <MonoList
                    items={[
                      tokens.typeScale.heading ? `主标题：${tokens.typeScale.heading}` : null,
                      tokens.typeScale.subheading ? `副标题：${tokens.typeScale.subheading}` : null,
                      tokens.typeScale.body ? `正文：${tokens.typeScale.body}` : null,
                    ].filter((x): x is string => !!x)}
                  />
                </Row>
              )}
              <Row label="背景色"><ColorList colors={tokens.colors.background} /></Row>
              <Row label="文字色"><ColorList colors={tokens.colors.text} /></Row>
              <Row label="强调色"><ColorList colors={tokens.colors.accent} /></Row>
              {tokens.borders && tokens.borders.length > 0 && (
                <Row label="实测边框"><MonoList items={tokens.borders} /></Row>
              )}
              {tokens.containerRadii && tokens.containerRadii.length > 0 ? (
                <>
                  <Row label="容器圆角"><MonoList items={tokens.containerRadii} /></Row>
                  <Row label="控件圆角"><MonoList items={tokens.controlRadii ?? []} /></Row>
                </>
              ) : (
                <Row label="圆角"><MonoList items={tokens.radii} /></Row>
              )}
              <Row label="阴影"><MonoList items={tokens.shadows} /></Row>
              <Row label="内容最大宽度">
                <span className="font-mono text-xs">{tokens.maxWidth ?? '未检测到'}</span>
              </Row>
            </section>
          )}

          <section className="mt-8 flex items-center justify-between border-t border-line pt-5">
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
        </div>
      </aside>
    </div>
  );
}
