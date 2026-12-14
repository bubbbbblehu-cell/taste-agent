import { useState } from 'react';
import type { AssetItem, CapsuleProposal, TasteCapsule, TokenUsage } from '@taste-agent/core';
import type { InboxAssignment } from './inboxSuggestionActions';
import { Button, Modal, Thumb, formatUsage, inputClass, textareaClass } from './ui';

const MEDIA_LABEL: Record<TasteCapsule['primaryMedia'], string> = { website: '网站', video: '视频', mixed: '混合' };

export function MediaSelect({ value, onChange }: { value: TasteCapsule['primaryMedia']; onChange: (v: TasteCapsule['primaryMedia']) => void }) {
  return (
    <div className="flex shrink-0 gap-1">
      {(Object.keys(MEDIA_LABEL) as TasteCapsule['primaryMedia'][]).map((m) => (
        <button
          key={m}
          type="button"
          onClick={() => onChange(m)}
          className={[
            'h-7 whitespace-nowrap rounded-[3px] px-2.5 text-xs transition-colors duration-150',
            value === m ? 'border border-strong bg-strong text-paper' : 'border border-transparent text-faint hover:bg-sunken hover:text-ink',
          ].join(' ')}
        >
          {MEDIA_LABEL[m]}
        </button>
      ))}
    </div>
  );
}

interface DraftProposal extends CapsuleProposal {
  accepted: boolean;
}

export function GroupingDialog({
  proposals: initial,
  usage,
  assets,
  existing,
  onConfirm,
  onClose,
}: {
  proposals: CapsuleProposal[];
  usage?: TokenUsage;
  assets: Map<string, AssetItem>;
  existing?: { assignments: InboxAssignment[]; capsules: TasteCapsule[] };
  onConfirm: (proposals: CapsuleProposal[], assignments: InboxAssignment[]) => Promise<void>;
  onClose: () => void;
}) {
  const [drafts, setDrafts] = useState<DraftProposal[]>(() => initial.map((p) => ({ ...p, accepted: true })));
  const [assignments, setAssignments] = useState(existing?.assignments ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const chosenAssignments = assignments.filter((assignment) => assignment.capsuleId).length;
  const patch = (i: number, p: Partial<DraftProposal>) => setDrafts((prev) => prev.map((d, j) => (j === i ? { ...d, ...p } : d)));
  const accepted = drafts.filter((d) => d.accepted && d.assetIds.length > 0 && d.name.trim());

  return (
    <Modal
      eyebrow="智能分组"
      title={existing ? '调整分组建议' : `AI 建议了 ${initial.length} 个胶囊`}
      width={760}
      onClose={onClose}
      footer={
        <>
          <span className="text-xs text-faint" role={error ? 'alert' : undefined}>
            {error || (usage ? `本次用量 ${formatUsage(usage)}`
              : `新建 ${accepted.length} 个胶囊 · 归入已有 ${chosenAssignments} 条`)}
          </span>
          <div className="flex gap-1">
            <Button variant="ghost" onClick={onClose}>{existing ? '返回' : '放弃'}</Button>
            <Button
              variant="primary"
              disabled={saving || (!existing && accepted.length === 0)}
              onClick={async () => {
                setSaving(true);
                try {
                  await onConfirm(accepted, assignments);
                  onClose();
                } catch (error) {
                  setError(error instanceof Error ? error.message : String(error));
                } finally {
                  setSaving(false);
                }
              }}
            >
              {existing ? '保存调整' : `创建 ${accepted.length} 个胶囊`}
            </Button>
          </div>
        </>
      }
    >
      {existing && assignments.length > 0 && (
        <section className={drafts.length ? 'mb-5 border-b border-line pb-5' : undefined}>
          <h3 className="mb-3 text-sm font-medium">归入已有胶囊</h3>
          <ul className="space-y-3">
            {assignments.map((assignment) => {
              const title = assets.get(assignment.assetId)?.title;
              return (
                <li key={assignment.assetId} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_13rem]">
                  <div className="min-w-0">
                    <p className="truncate text-[13px]">{title}</p>
                    {assignment.reason && <p className="mt-1 text-xs text-muted">{assignment.reason}</p>}
                  </div>
                  <select
                    aria-label={`「${title}」归入哪个胶囊`}
                    className={inputClass}
                    value={assignment.capsuleId}
                    onChange={(event) => {
                      const capsuleId = event.target.value;
                      setAssignments((prev) => prev.map((a) => a.assetId === assignment.assetId ? { ...a, capsuleId } : a));
                    }}
                  >
                    <option value="">保留在收件箱</option>
                    {existing.capsules.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {existing && drafts.length > 0 && <h3 className="mb-3 text-sm font-medium">新建胶囊</h3>}
      <div className="divide-y divide-line">
        {drafts.map((d, i) => (
          <section key={i} className={['py-5 first:pt-0 last:pb-0', d.accepted ? '' : 'opacity-50'].join(' ')}>
            <div className="flex items-start gap-3">
              <input
                type="checkbox"
                aria-label="采用"
                className="mt-2.5 accent-[var(--color-ink)]"
                checked={d.accepted}
                onChange={(e) => patch(i, { accepted: e.target.checked })}
              />
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex items-center gap-3">
                  <input aria-label="胶囊名称" className={`${inputClass} font-medium`} value={d.name} onChange={(e) => patch(i, { name: e.target.value })} />
                  <MediaSelect value={d.primaryMedia} onChange={(primaryMedia) => patch(i, { primaryMedia })} />
                </div>
                <textarea aria-label="胶囊描述" rows={2} className={textareaClass} value={d.description} onChange={(e) => patch(i, { description: e.target.value })} />
                {d.rationale && <p className="text-xs leading-5 text-muted">分组理由：{d.rationale}</p>}
                <div className="flex flex-wrap gap-2 pt-1">
                  {d.assetIds.map((id) => {
                    const asset = assets.get(id);
                    if (!asset) return null;
                    return (
                      <span key={id} className="group relative w-[104px]">
                        <Thumb blobKey={asset.localMedia.coverBlobKey} className="aspect-[16/10] w-full" />
                        <span className="mt-1 block truncate text-[11px] text-muted">{asset.title}</span>
                        <button
                          type="button"
                          aria-label="移出"
                          className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-[2px] border border-line-mid bg-paper text-[11px] text-muted hover:border-strong hover:text-ink"
                          onClick={() => patch(i, { assetIds: d.assetIds.filter((x) => x !== id) })}
                        >
                          ✕
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
