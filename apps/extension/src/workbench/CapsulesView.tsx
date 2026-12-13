import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { MIN_ASSETS_FOR_GROUPING, type AssetItem, type CapsuleProposal, type TasteCapsule, type TokenUsage } from '@taste-agent/core';
import { db } from '../storage/db';
import { createCapsule, createCapsulesFromProposals, proposeCapsules } from './capsuleActions';
import { Button, Modal, Thumb, inputClass, textareaClass } from './ui';
import { GroupingDialog, MediaSelect } from './GroupingDialog';

export { MediaSelect } from './GroupingDialog';

const MEDIA_LABEL: Record<TasteCapsule['primaryMedia'], string> = { website: '网站', video: '视频', mixed: '混合' };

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

function CapsuleCard({ capsule, assets, onOpen }: { capsule: TasteCapsule; assets: Map<string, AssetItem>; onOpen: () => void }) {
  const covers = capsule.assetIds
    .map((id) => assets.get(id)?.localMedia.coverBlobKey)
    .filter((k): k is string => !!k)
    .slice(0, 4);
  const c = capsule.constitution;
  const compiled = Object.keys(capsule.compiledPrompts).length;
  const distilled = !!c.positioning || c.principles.length > 0;

  return (
    <button type="button" onClick={onOpen} className="group flex flex-col text-left" data-capsule-id={capsule.id}>
      <div className="grid aspect-[16/10] w-full grid-cols-2 grid-rows-2 gap-px overflow-hidden rounded-md border border-line bg-line transition-colors group-hover:border-ink/25">
        {[0, 1, 2, 3].map((i) =>
          covers[i] ? <Thumb key={i} blobKey={covers[i]} className="h-full w-full rounded-none border-0" /> : <span key={i} className="bg-sunken" />
        )}
      </div>
      <div className="mt-3 flex items-baseline justify-between gap-3">
        <span className="truncate text-[14px] font-medium">{capsule.name}</span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-faint">{capsule.assetIds.length} 条</span>
      </div>
      {capsule.description && <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted">{capsule.description}</p>}
      <p className="mt-1.5 text-xs text-faint">
        {distilled ? `${c.principles.length} 条原则 · ${c.antiPatterns.length} 条禁令` : '尚未提炼宪法'}
        {compiled > 0 && ` · 已编译 ${compiled} 个目标`}
      </p>
    </button>
  );
}

export function CapsulesView({ assets, onOpenCapsule }: { assets: AssetItem[]; onOpenCapsule: (id: string) => void }) {
  const capsules = useLiveQuery(() => db.capsules.orderBy('updatedAt').reverse().toArray(), [], []);
  const [creating, setCreating] = useState(false);
  const [grouping, setGrouping] = useState<'idle' | 'loading'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ proposals: CapsuleProposal[]; usage: TokenUsage } | null>(null);
  const byId = new Map(assets.map((a) => [a.id, a]));
  const unassigned = assets.filter((a) => a.status === 'ready' && a.capsuleIds.length === 0).length;

  const group = async () => {
    setGrouping('loading');
    setError(null);
    try {
      const res = await proposeCapsules();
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
      <header className="mb-10 flex items-end justify-between gap-6">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">审美胶囊</h1>
          <p className="mt-2 text-[13px] text-muted">
            {capsules.length} 个胶囊 · {unassigned} 条已解析素材尚未归入胶囊
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button onClick={() => setCreating(true)}>新建胶囊</Button>
          <Button
            variant="primary"
            disabled={grouping === 'loading' || unassigned < MIN_ASSETS_FOR_GROUPING}
            title={unassigned < MIN_ASSETS_FOR_GROUPING ? `至少需要 ${MIN_ASSETS_FOR_GROUPING} 条未归入的已解析素材` : undefined}
            onClick={group}
          >
            {grouping === 'loading' ? '正在分组…' : '智能分组'}
          </Button>
        </div>
      </header>

      {error && <p className="mb-8 rounded-md bg-accent-soft px-4 py-3 text-[13px] leading-6 text-accent">{error}</p>}

      {capsules.length === 0 ? (
        <div className="flex flex-col items-start border-t border-line pt-16">
          <h2 className="text-lg font-medium tracking-tight">把素材归成几种审美</h2>
          <p className="mt-3 max-w-[480px] text-[13px] leading-6 text-muted">
            一个胶囊是一种自洽的审美语境，例如「暗色极简产品官网」。解析 {MIN_ASSETS_FOR_GROUPING} 条以上素材后，点「智能分组」让 AI 参考你的书签分类给出 2–5 个胶囊建议；也可以手动新建。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(248px,1fr))] gap-x-6 gap-y-10">
          {capsules.map((c) => (
            <CapsuleCard key={c.id} capsule={c} assets={byId} onOpen={() => onOpenCapsule(c.id)} />
          ))}
        </div>
      )}

      {creating && (
        <NewCapsuleDialog
          onClose={(id) => {
            setCreating(false);
            if (id) onOpenCapsule(id);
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