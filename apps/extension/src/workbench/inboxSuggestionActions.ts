import {
  assignToCapsules,
  InboxSuggestionDraftSchema,
  MIN_ASSETS_FOR_GROUPING,
  suggestCapsules,
  type AssetItem,
  type CapsuleProposal,
  type InboxSuggestionDraft,
  type TasteCapsule,
} from '@taste-agent/core';
import { ANALYSIS_RUN_KEY, db, getModelSettings, recordTokenUsage, type AnalysisRun } from '../storage/db';
import { addAssetsToCapsule, createCapsulesFromProposals } from './capsuleActions';

const DRAFT_KEY = 'inboxSuggestionDraft';
const LOCK = 'taste-agent-inbox-suggestions';

export function canSuggest(asset: AssetItem): boolean {
  return asset.status === 'ready' && !!asset.dna && asset.capsuleIds.length === 0;
}

async function unassignedAssets(): Promise<AssetItem[]> {
  return db.assets.where('status').equals('ready').filter(canSuggest).toArray();
}

export async function readInboxSuggestionDraft(): Promise<InboxSuggestionDraft | undefined> {
  const record = await db.settings.get(DRAFT_KEY);
  const parsed = InboxSuggestionDraftSchema.safeParse(record?.value);
  return parsed.success ? parsed.data : undefined;
}

async function saveDraft(draft: InboxSuggestionDraft): Promise<void> {
  await db.settings.put({ key: DRAFT_KEY, value: InboxSuggestionDraftSchema.parse(draft) });
}

async function latestRun(): Promise<AnalysisRun | undefined> {
  return (await db.settings.get(ANALYSIS_RUN_KEY))?.value as AnalysisRun | undefined;
}

export async function hasActiveAnalysis(): Promise<boolean> {
  return (await db.analysis.where('status').anyOf('queued', 'running').count()) > 0;
}

function analyzedInBatch(asset: AssetItem, batchId: string): boolean {
  return !!asset.analysis && asset.analysis.analyzedAt >= batchId;
}

export async function pendingSuggestionBatch(): Promise<string | undefined> {
  const run = await latestRun();
  if (!run?.suggestAfterAnalysis || await hasActiveAnalysis()) return undefined;
  const draft = await readInboxSuggestionDraft();
  if (draft?.batchId === run.startedAt) return undefined;
  const assets = await unassignedAssets();
  return assets.some((asset) => analyzedInBatch(asset, run.startedAt)) ? run.startedAt : undefined;
}

async function suggestExisting(assets: AssetItem[], capsules: TasteCapsule[]): Promise<void> {
  const fresh = assets.filter((asset) => !asset.capsuleSuggestion);
  if (!fresh.length || !capsules.length) return;
  const { parse } = await getModelSettings();
  const allAssets = new Map((await db.assets.toArray()).map((asset) => [asset.id, asset]));
  const { assignments, usage } = await assignToCapsules(parse, fresh, capsules, (capsule) =>
    capsule.assetIds.flatMap((id) => {
      const asset = allAssets.get(id);
      return asset ? [asset] : [];
    })
  );
  await recordTokenUsage({
    operation: 'assign',
    label: `新素材归档建议（${fresh.length} 条）`,
    config: parse,
    usage,
  }).catch(() => undefined);

  await db.transaction('rw', db.assets, db.capsules, async () => {
    for (const { assetId, capsuleId, reason } of assignments) {
      const asset = await db.assets.get(assetId);
      if (asset && canSuggest(asset) && !asset.capsuleSuggestion && await db.capsules.get(capsuleId)) {
        await db.assets.update(assetId, { capsuleSuggestion: { capsuleId, reason } });
      }
    }
  });
}

/** The workbench calls the models so a slow response can outlive the analysis service worker. */
export async function generateInboxSuggestions(batchId?: string): Promise<void> {
  await navigator.locks.request(LOCK, async () => {
    if (await hasActiveAnalysis()) return;
    if (batchId && await pendingSuggestionBatch() !== batchId) return;

    const previous = await readInboxSuggestionDraft();
    const run = await latestRun();
    const assets = await unassignedAssets();
    const fresh = batchId ? assets.filter((asset) => analyzedInBatch(asset, batchId)) : assets;
    const capsules = await db.capsules.toArray();
    const draft: InboxSuggestionDraft = {
      id: crypto.randomUUID(),
      batchId: batchId ?? run?.startedAt,
      status: 'generating',
      proposals: previous?.proposals ?? [],
    };
    await saveDraft(draft);

    try {
      await suggestExisting(fresh, capsules);
      const remaining = (await unassignedAssets()).filter((asset) => !asset.capsuleSuggestion);
      const newGroupingInput = !batchId || remaining.some((asset) => analyzedInBatch(asset, batchId));
      if (newGroupingInput && remaining.length >= MIN_ASSETS_FOR_GROUPING) {
        const { compile } = await getModelSettings();
        if (!compile.model.trim() || !compile.apiKey.trim()) {
          throw new Error('请先在设置填写编译模型和 API Key。');
        }
        const result = await suggestCapsules(compile, remaining, capsules);
        await recordTokenUsage({
          operation: 'group',
          label: `收件箱分组建议（${remaining.length} 条）`,
          config: compile,
          usage: result.usage,
        }).catch(() => undefined);
        draft.proposals = result.proposals;
      }
      await saveDraft({ ...draft, status: 'ready' });
    } catch (error) {
      await saveDraft({
        ...draft,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
}

export async function recoverInterruptedSuggestions(): Promise<void> {
  await navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    const draft = await readInboxSuggestionDraft();
    if (draft?.status === 'generating') {
      await saveDraft({ ...draft, status: 'error', message: '上次生成分组建议时工作台已关闭，请重试。' });
    }
  });
}

export interface InboxAssignment {
  assetId: string;
  suggestedCapsuleId: string;
  /** An empty target leaves the material in the inbox. */
  capsuleId: string;
  reason?: string;
}

export async function confirmInboxSuggestions(
  draftId: string | undefined,
  proposals: CapsuleProposal[],
  assignments: InboxAssignment[],
): Promise<{ created: number; assigned: number }> {
  return db.transaction('rw', db.settings, db.assets, db.capsules, async () => {
    const latest = await readInboxSuggestionDraft();
    const reviewed = latest?.id === draftId && latest?.status !== 'generating' ? latest : undefined;
    if (proposals.length && !reviewed) throw new Error('分组建议已更新，请重新查看后确认。');
    const current = new Map((await unassignedAssets()).map((asset) => [asset.id, asset]));
    let assigned = 0;

    for (const assignment of assignments) {
      const asset = current.get(assignment.assetId);
      if (asset?.capsuleSuggestion?.capsuleId !== assignment.suggestedCapsuleId) continue;
      if (!assignment.capsuleId) {
        await db.assets.update(assignment.assetId, { capsuleSuggestion: undefined });
      } else if (await db.capsules.get(assignment.capsuleId)) {
        await addAssetsToCapsule(assignment.capsuleId, [assignment.assetId]);
        assigned++;
      }
      current.delete(assignment.assetId);
    }

    const valid = reviewed
      ? proposals.map((proposal) => ({
          ...proposal,
          assetIds: proposal.assetIds.filter((id) => current.has(id) && !current.get(id)?.capsuleSuggestion),
        })).filter((proposal) => proposal.name.trim() && proposal.assetIds.length > 0)
      : [];
    await createCapsulesFromProposals(valid);
    if (reviewed) await saveDraft({ ...reviewed, id: crypto.randomUUID(), proposals: [] });
    return { created: valid.length, assigned };
  });
}
