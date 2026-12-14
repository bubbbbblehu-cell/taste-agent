import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { MIN_ASSETS_FOR_GROUPING, type AssetItem, type CapsuleProposal, type TasteCapsule, type TokenUsage } from '@taste-agent/core';
import { db } from '../storage/db';
import { createCapsule, createCapsulesFromProposals, proposeCapsules } from './capsuleActions';
import { extractObservedPalette, normalizeHex } from './exhibitionData';
import { Button, Modal, Swatch, Thumb, inputClass, textareaClass } from './ui';
import { GroupingDialog, MediaSelect } from './GroupingDialog';

export { MediaSelect } from './GroupingDialog';

function NewCapsuleDialog({ onClose }: { onClose: (id?: string) => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [media, setMedia] = useState<TasteCapsule['primaryMedia']>('website');

  return (
    <Modal
      eyebrow="审美胶囊"
      title="新建胶囊"
      width={480}
      onClose={() => onClose()}
      footer={
        <>
          <span className="text-xs text-faint">建好后在胶囊里添加素材。</span>
          <div className="flex gap-1">
            <Button variant="ghost" onClick={() => onClose()}>取消</Button>
            <Button
              variant="primary"
              disabled={!name.trim()}
              onClick={async () => onClose(await createCapsule({ name, description, primaryMedia: media, assetIds: [] }))}
            >
              创建
            </Button>
          </div>
        </>
      }
    >
      <div className="grid gap-3">
        <input autoFocus className={inputClass} placeholder="名称，例如：暖调胶片感生活 Vlog" value={name} onChange={(e) => setName(e.target.value)} />
        <textarea rows={2} className={textareaClass} placeholder="适用场景与核心特征（可选）" value={description} onChange={(e) => setDescription(e.target.value)} />
        <MediaSelect value={media} onChange={setMedia} />
      </div>
    </Modal>
  );
}

function CapsuleMonographBand({
  capsule,
  index,
  assets,
  onOpenStage,
  onOpenWorkbench,
}: {
  capsule: TasteCapsule;
  index: number;
  assets: Map<string, AssetItem>;
  onOpenStage: () => void;
  onOpenWorkbench: () => void;
}) {
  const members = capsule.assetIds.map((id) => assets.get(id)).filter((a): a is AssetItem => !!a);
  const covers = members
    .map((a) => a.localMedia.coverBlobKey ?? a.localMedia.frameBlobKeys?.[0])
    .filter((k): k is string => !!k)
    .slice(0, 3);
  const c = capsule.constitution;
  const compiled = Object.keys(capsule.compiledPrompts).length;
  const distilled = !!c.positioning || c.principles.length > 0;
  const palette = c.tokenSummary.palette.length > 0
    ? [...new Set(c.tokenSummary.palette.map((h) => normalizeHex(h) ?? h.trim().toUpperCase()))].slice(0, 6)
    : extractObservedPalette(members).slice(0, 6);

  return (
    <article className="group grid gap-8 border-t border-line py-10 first:border-t-0 first:pt-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.75fr)] lg:gap-12">
      <div className="flex min-w-0 flex-col justify-between gap-6">
        <div>
          <div className="flex items-center justify-between gap-3 text-[11px] font-mono uppercase tracking-[0.06em] text-faint">
            <span>{String(index + 1).padStart(2, '0')}</span>
            <span>{capsule.assetIds.length} 件作品</span>
          </div>

          <button
            type="button"
            data-capsule-id={capsule.id}
            onClick={onOpenStage}
            className="mt-3 block w-full text-left"
          >
            <h2 className="font-display break-words text-[26px] font-bold leading-[1.2] tracking-[-0.02em] text-ink transition-colors duration-150 group-hover:text-ink/80">
              {capsule.name}
            </h2>
          </button>

          {(c.positioning || capsule.description) && (
            <p className="mt-3 line-clamp-3 text-[13px] leading-6 text-muted">
              {c.positioning || capsule.description}
            </p>
          )}

          {palette.length > 0 && (
            <div className="mt-5 flex flex-wrap items-center gap-1.5">
              {palette.map((hex) => (
                <Swatch key={hex} hex={hex} size={14} />
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line/70 pt-4 text-xs">
          <span className="text-faint">
            {distilled ? `${c.principles.length} 条原则 · ${c.antiPatterns.length} 条禁令` : '尚未提炼宪法'}
            {compiled > 0 && ` · 已编译 ${compiled} 个目标`}
          </span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={onOpenStage}
              className="font-medium text-ink underline-offset-4 hover:underline"
            >
              进入舞台 →
            </button>
            <button
              type="button"
              onClick={onOpenWorkbench}
              className="text-faint transition-colors duration-150 hover:text-ink"
            >
              工作室
            </button>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenStage}
        aria-label={`浏览「${capsule.name}」作品舞台`}
        className="block w-full text-left"
      >
        {covers.length === 0 ? (
          <div className="flex aspect-[21/10] w-full items-center justify-center border border-dashed border-line-mid bg-paper/50 text-xs text-faint">
            尚未添加作品画面
          </div>
        ) : covers.length === 1 ? (
          <Thumb blobKey={covers[0]} className="aspect-[16/10] w-full border-line/80 transition-colors duration-150 group-hover:border-strong" />
        ) : (
          <div className="grid grid-cols-12 gap-3">
            <Thumb
              blobKey={covers[0]}
              className="col-span-8 aspect-[16/10] w-full border-line/80 transition-colors duration-150 group-hover:border-strong"
            />
            <div className="col-span-4 grid grid-rows-2 gap-3">
              <Thumb blobKey={covers[1]} className="h-full w-full border-line/80" />
              {covers[2] ? (
                <Thumb blobKey={covers[2]} className="h-full w-full border-line/80" />
              ) : (
                <span className="block h-full w-full border border-line/60 bg-paper/40" />
              )}
            </div>
          </div>
        )}
      </button>
    </article>
  );
}

export function CapsulesView({
  assets,
  onOpenCapsule,
}: {
  assets: AssetItem[];
  onOpenCapsule: (id: string, stage?: boolean) => void;
}) {
  const capsules = useLiveQuery(() => db.capsules.orderBy('updatedAt').reverse().toArray(), [], []);
  const [creating, setCreating] = useState(false);
  const [grouping, setGrouping] = useState<'idle' | 'unassigned' | 'all'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ proposals: CapsuleProposal[]; usage: TokenUsage } | null>(null);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const readyTotal = assets.filter((a) => a.status === 'ready').length;
  const unassigned = assets.filter((a) => a.status === 'ready' && a.capsuleIds.length === 0).length;

  const group = async (scope: 'unassigned' | 'all') => {
    setGrouping(scope);
    setError(null);
    try {
      const res = await proposeCapsules(scope);
      if (res.proposals.length === 0) setError('模型没有给出可用的分组，可以多解析一些素材后再试。');
      else setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGrouping('idle');
    }
  };

  return (
    <>
      <header className="mb-12 flex flex-wrap items-end justify-between gap-6 border-b border-line pb-7">
        <div className="min-w-0">
          <p className="text-[11px] uppercase tracking-[0.08em] text-faint">MONOGRAPH ARCHIVE</p>
          <h1 className="font-display mt-2 text-[clamp(2rem,3.2vw,2.75rem)] font-bold leading-[1.15] tracking-[-0.02em] text-ink">
            审美胶囊
          </h1>
          <p className="mt-2.5 text-[13px] text-muted">
            {capsules.length} 本审美画册 · {unassigned} 件已解析作品尚未归入
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button onClick={() => setCreating(true)}>新建胶囊</Button>
          {capsules.length > 0 && readyTotal >= MIN_ASSETS_FOR_GROUPING && (
            <Button
              disabled={grouping !== 'idle'}
              title="对全库所有已解析素材（含已归组素材）跨介质重新发现新的美学胶囊，不破坏已有胶囊"
              onClick={() => void group('all')}
            >
              {grouping === 'all' ? '正在分析全库…' : '全库发现分组'}
            </Button>
          )}
          <Button
            variant="primary"
            disabled={grouping !== 'idle' || unassigned < MIN_ASSETS_FOR_GROUPING}
            title={unassigned < MIN_ASSETS_FOR_GROUPING ? `至少需要 ${MIN_ASSETS_FOR_GROUPING} 条未归入的已解析素材` : undefined}
            onClick={() => void group('unassigned')}
          >
            {grouping === 'unassigned' ? '正在分组…' : '智能分组'}
          </Button>
        </div>
      </header>

      {error && <p className="mb-8 rounded-[3px] border border-accent/25 bg-accent-soft px-4 py-3 text-[13px] leading-6 text-accent">{error}</p>}

      {capsules.length === 0 ? (
        <div className="mx-auto flex max-w-[520px] flex-col items-start py-20">
          <h2 className="font-display text-2xl font-bold leading-[1.2] tracking-[-0.02em]">把作品归成几本自洽的审美画册</h2>
          <p className="mt-4 text-[14px] leading-6 text-muted">
            每个胶囊是一种独立的视觉语境，例如「暖白瑞士无衬线作品集」。解析 {MIN_ASSETS_FOR_GROUPING} 件以上作品后，点击「智能分组」自动策展，或手动新建一本空白画册。
          </p>
        </div>
      ) : (
        <div>
          {capsules.map((c, i) => (
            <CapsuleMonographBand
              key={c.id}
              capsule={c}
              index={i}
              assets={byId}
              onOpenStage={() => onOpenCapsule(c.id, true)}
              onOpenWorkbench={() => onOpenCapsule(c.id, false)}
            />
          ))}
        </div>
      )}

      {creating && (
        <NewCapsuleDialog
          onClose={(id) => {
            setCreating(false);
            if (id) onOpenCapsule(id, false);
          }}
        />
      )}
      {result && (
        <GroupingDialog
          proposals={result.proposals}
          usage={result.usage}
          assets={byId}
          onConfirm={createCapsulesFromProposals}
          onClose={() => setResult(null)}
        />
      )}
    </>
  );
}
