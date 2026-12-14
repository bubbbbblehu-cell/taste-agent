import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { MIN_ASSETS_FOR_GROUPING, type AssetItem, type CapsuleProposal, type TasteCapsule } from '@taste-agent/core';
import { GroupingDialog } from './GroupingDialog';
import {
  canSuggest,
  confirmInboxSuggestions,
  generateInboxSuggestions,
  hasActiveAnalysis,
  pendingSuggestionBatch,
  readInboxSuggestionDraft,
  recoverInterruptedSuggestions,
  type InboxAssignment,
} from './inboxSuggestionActions';
import { Button } from './ui';

export function useInboxSuggestionRunner(): void {
  const batchId = useLiveQuery(pendingSuggestionBatch);

  useEffect(() => {
    void recoverInterruptedSuggestions().catch(console.error);
  }, []);

  useEffect(() => {
    if (batchId) void generateInboxSuggestions(batchId).catch(console.error);
  }, [batchId]);
}

interface Review {
  draftId?: string;
  proposals: CapsuleProposal[];
  assignments: InboxAssignment[];
}

export function InboxSuggestions({ assets, capsules }: { assets: AssetItem[]; capsules: TasteCapsule[] }) {
  const draft = useLiveQuery(readInboxSuggestionDraft);
  const analyzing = useLiveQuery(hasActiveAnalysis, [], false);
  const [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const capsuleNames = new Map(capsules.map((capsule) => [capsule.id, capsule.name]));
  const eligible = assets.filter(canSuggest);
  const assignments = eligible.flatMap((asset) => {
    const suggestion = asset.capsuleSuggestion;
    return suggestion && capsuleNames.has(suggestion.capsuleId) ? [{
      assetId: asset.id,
      suggestedCapsuleId: suggestion.capsuleId,
      capsuleId: suggestion.capsuleId,
      reason: suggestion.reason,
    }] : [];
  });
  const remaining = new Set(eligible.filter((asset) => !asset.capsuleSuggestion).map((asset) => asset.id));
  const proposals = (draft?.proposals ?? []).map((p) => ({
    ...p,
    assetIds: p.assetIds.filter((id) => remaining.has(id)),
  })).filter((p) => p.assetIds.length > 0);
  const assignmentCounts = new Map<string, number>();
  for (const { capsuleId } of assignments) {
    assignmentCounts.set(capsuleId, (assignmentCounts.get(capsuleId) ?? 0) + 1);
  }

  const generating = draft?.status === 'generating';
  const available = proposals.length + assignments.length > 0;
  const canGenerate = remaining.size >= MIN_ASSETS_FOR_GROUPING || (remaining.size > 0 && capsules.length > 0);
  const failure = error || (draft?.status === 'error' ? draft.message : '');
  if (!generating && !available && eligible.length === 0 && !failure && !notice && !review) return null;

  const waitingForMore = remaining.size > 0 && remaining.size < MIN_ASSETS_FOR_GROUPING && capsules.length === 0;

  function snapshot(): Review {
    return { draftId: draft?.id, proposals, assignments };
  }

  async function apply({ draftId, proposals, assignments }: Review): Promise<void> {
    const { created, assigned } = await confirmInboxSuggestions(draftId, proposals, assignments);
    setNotice(created || assigned ? `已新建 ${created} 个胶囊，归入已有胶囊 ${assigned} 条` : '已保存调整');
  }

  async function confirm(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await apply(snapshot());
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  async function generate(): Promise<void> {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await generateInboxSuggestions();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="分组建议" className="mb-8 rounded-[3px] border border-line bg-paper px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[14px] font-medium">分组建议</h2>
          <p className="mt-1 text-xs leading-5 text-muted" role="status">
            {generating ? '正在根据已解析素材生成建议…'
              : analyzing ? '解析进行中，全部完成后将自动生成建议…'
                : available ? `建议新建 ${proposals.length} 个胶囊 · 归入已有胶囊 ${assignments.length} 条`
                  : notice || (waitingForMore
                    ? `还需 ${MIN_ASSETS_FOR_GROUPING - remaining.size} 条已解析素材生成新胶囊建议`
                    : draft?.status === 'ready' ? '目前没有新的可用建议' : '可为已解析素材生成建议')}
          </p>
        </div>
        {!generating && (
          <div className="flex flex-wrap gap-2">
            {(!available || failure) && canGenerate && (
              <Button disabled={analyzing || busy} onClick={() => void generate()}>
                {failure ? '重试' : '生成建议'}
              </Button>
            )}
            {available && (
              <>
                <Button disabled={busy} onClick={() => setReview(snapshot())}>查看和调整</Button>
                <Button variant="primary" disabled={busy} onClick={() => void confirm()}>确认建议</Button>
              </>
            )}
          </div>
        )}
      </div>
      {!generating && available && (
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 border-t border-line pt-3 text-xs leading-5 text-muted">
          {proposals.map(({ name, assetIds }, i) => <li key={i}>新建「{name}」 · {assetIds.length} 条</li>)}
          {[...assignmentCounts].map(([id, count]) => <li key={id}>归入「{capsuleNames.get(id)}」 · {count} 条</li>)}
        </ul>
      )}
      {failure && <p className="mt-2 text-xs leading-5 text-accent" role="alert">{failure}</p>}
      {review && (
        <GroupingDialog
          proposals={review.proposals}
          assets={byId}
          existing={{ assignments: review.assignments, capsules }}
          onConfirm={(proposals, assignments) => apply({ ...review, proposals, assignments })}
          onClose={() => setReview(null)}
        />
      )}
    </section>
  );
}
