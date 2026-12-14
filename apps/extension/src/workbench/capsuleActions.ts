import {
  PROMPT_TARGET_LABEL,
  appendPromptVersion,
  compileTargetPrompt,
  distillConstitution,
  newId,
  suggestCapsules,
  TasteCapsuleSchema,
  type AssetItem,
  type CapsuleProposal,
  type ConstitutionRule,
  type DistillResult,
  type PromptLanguage,
  type PromptTarget,
  type TasteCapsule,
  type TokenUsage,
} from '@taste-agent/core';
import { db, getModelSettings, recordTokenUsage } from '../storage/db';

export type RuleKind = 'principles' | 'antiPatterns';

const now = () => new Date().toISOString();

export function emptyConstitution(): TasteCapsule['constitution'] {
  return { positioning: '', principles: [], antiPatterns: [], tokenSummary: { palette: [] } };
}

export function hasConstitution(capsule: TasteCapsule): boolean {
  const c = capsule.constitution;
  return !!c.positioning || c.principles.length > 0 || c.antiPatterns.length > 0;
}

/** Analyzed members that the last AI distillation has not seen. */
export function undistilledCount(capsule: TasteCapsule, members: AssetItem[]): number {
  const seen = new Set(capsule.distilledAssetIds);
  return members.filter((m) => m.status === 'ready' && !seen.has(m.id)).length;
}

export async function membersOf(capsule: TasteCapsule): Promise<AssetItem[]> {
  return (await db.assets.bulkGet(capsule.assetIds)).filter((a): a is AssetItem => !!a);
}

async function linkAssets(capsuleId: string, assetIds: string[]): Promise<void> {
  const assets = (await db.assets.bulkGet(assetIds)).filter((a): a is AssetItem => !!a);
  for (const asset of assets) {
    await db.assets.put({
      ...asset,
      capsuleIds: [...new Set([...asset.capsuleIds, capsuleId])],
      capsuleSuggestion: undefined,
    });
  }
}

export async function createCapsule(input: {
  name: string;
  description: string;
  primaryMedia: TasteCapsule['primaryMedia'];
  assetIds: string[];
}): Promise<string> {
  const capsule = TasteCapsuleSchema.parse({
    id: newId(),
    name: input.name.trim() || '未命名胶囊',
    description: input.description.trim(),
    primaryMedia: input.primaryMedia,
    assetIds: [...new Set(input.assetIds)],
    constitution: emptyConstitution(),
    compiledPrompts: {},
    promptLanguage: 'en',
    distilledAssetIds: [],
    updatedAt: now(),
  } satisfies TasteCapsule);
  await db.transaction('rw', db.capsules, db.assets, async () => {
    await db.capsules.put(capsule);
    await linkAssets(capsule.id, capsule.assetIds);
  });
  return capsule.id;
}

export async function createCapsulesFromProposals(proposals: CapsuleProposal[]): Promise<void> {
  for (const p of proposals) await createCapsule(p);
}

export async function addAssetsToCapsule(capsuleId: string, assetIds: string[]): Promise<void> {
  await db.transaction('rw', db.capsules, db.assets, async () => {
    const capsule = await db.capsules.get(capsuleId);
    if (!capsule) return;
    await db.capsules.update(capsuleId, {
      assetIds: [...new Set([...capsule.assetIds, ...assetIds])],
      updatedAt: now(),
    });
    await linkAssets(capsuleId, assetIds);
  });
}

export async function removeAssetFromCapsule(capsuleId: string, assetId: string): Promise<void> {
  await db.transaction('rw', db.capsules, db.assets, async () => {
    const capsule = await db.capsules.get(capsuleId);
    if (capsule) {
      await db.capsules.update(capsuleId, {
        assetIds: capsule.assetIds.filter((id) => id !== assetId),
        distilledAssetIds: capsule.distilledAssetIds.filter((id) => id !== assetId),
        updatedAt: now(),
      });
    }
    const asset = await db.assets.get(assetId);
    if (asset) await db.assets.update(assetId, { capsuleIds: asset.capsuleIds.filter((id) => id !== capsuleId) });
  });
}

export async function deleteCapsule(capsuleId: string): Promise<void> {
  await db.transaction('rw', db.capsules, db.assets, async () => {
    await db.capsules.delete(capsuleId);
    await db.assets
      .filter((a) => a.capsuleIds.includes(capsuleId) || a.capsuleSuggestion?.capsuleId === capsuleId)
      .modify((a) => {
        a.capsuleIds = a.capsuleIds.filter((id) => id !== capsuleId);
        if (a.capsuleSuggestion?.capsuleId === capsuleId) delete a.capsuleSuggestion;
      });
  });
}

export async function acceptSuggestion(asset: AssetItem): Promise<void> {
  if (asset.capsuleSuggestion) await addAssetsToCapsule(asset.capsuleSuggestion.capsuleId, [asset.id]);
}

export async function dismissSuggestion(asset: AssetItem): Promise<void> {
  await db.assets.update(asset.id, { capsuleSuggestion: undefined });
}

export async function updateCapsuleMeta(
  capsuleId: string,
  patch: Partial<Pick<TasteCapsule, 'name' | 'description' | 'primaryMedia' | 'promptLanguage'>>
): Promise<void> {
  await db.capsules.update(capsuleId, { ...patch, updatedAt: now() });
}

// ---------- AI steps ----------

async function compileConfig() {
  const config = (await getModelSettings()).compile;
  if (!config.apiKey.trim() || !config.model.trim()) {
    throw new Error('还没有配置编译模型，请先在设置页填写 API Key 和模型名。');
  }
  return config;
}

export async function proposeCapsules(
  scope: 'unassigned' | 'all' = 'unassigned'
): Promise<{ proposals: CapsuleProposal[]; usage: TokenUsage }> {
  const config = await compileConfig();
  const assets = await db.assets
    .filter((a) => a.status === 'ready' && (scope === 'all' || a.capsuleIds.length === 0))
    .toArray();
  const existing = await db.capsules.toArray();
  const res = await suggestCapsules(config, assets, existing);
  await recordTokenUsage({
    operation: 'group',
    label: `${scope === 'all' ? '全库发现分组' : '智能分组建议'}（${assets.length} 条）`,
    config,
    usage: res.usage,
  }).catch(() => undefined);
  return res;
}

export async function distillCapsule(
  capsuleId: string
): Promise<Pick<DistillResult, 'usage' | 'adjustedRules' | 'revisedUserRules' | 'warnings'>> {
  const config = await compileConfig();
  const capsule = await db.capsules.get(capsuleId);
  if (!capsule) throw new Error('胶囊不存在');
  const members = await membersOf(capsule);
  const { constitution, ...result } = await distillConstitution(config, capsule, members);
  await recordTokenUsage({
    operation: 'distill',
    label: capsule.name,
    config,
    usage: result.usage,
    capsuleId: capsule.id,
  }).catch(() => undefined);
  const latest = (await db.capsules.get(capsuleId)) ?? capsule;
  // Rules pinned or written while the request was in flight must survive too.
  const keptLate = (kind: RuleKind) =>
    latest.constitution[kind].filter(
      (r) => (r.pinned || r.userAuthored) && !constitution[kind].some((x) => x.id === r.id)
    );
  await db.capsules.update(capsuleId, {
    constitution: {
      ...constitution,
      principles: [...keptLate('principles'), ...constitution.principles],
      antiPatterns: [...keptLate('antiPatterns'), ...constitution.antiPatterns],
    },
    distilledAssetIds: members.filter((m) => m.status === 'ready').map((m) => m.id),
    constitutionUpdatedAt: now(),
    updatedAt: now(),
  });
  return result;
}

export async function compileCapsuleTarget(
  capsuleId: string,
  target: PromptTarget,
  language: PromptLanguage
): Promise<{ usage: TokenUsage; warnings: string[] }> {
  const config = await compileConfig();
  const capsule = await db.capsules.get(capsuleId);
  if (!capsule) throw new Error('胶囊不存在');
  if (!hasConstitution(capsule)) throw new Error('请先提炼审美宪法');
  const { content, usage, warnings } = await compileTargetPrompt(config, capsule, await membersOf(capsule), target, language);
  await recordTokenUsage({
    operation: 'compile',
    label: `${capsule.name} · ${PROMPT_TARGET_LABEL[target]}`,
    config,
    usage,
    capsuleId: capsule.id,
  }).catch(() => undefined);
  await savePromptVersion(capsuleId, target, content, { userEdited: false, language });
  return { usage, warnings };
}

export async function savePromptVersion(
  capsuleId: string,
  target: PromptTarget,
  content: string,
  options: { userEdited: boolean; language?: PromptLanguage }
): Promise<void> {
  await db.transaction('rw', db.capsules, async () => {
    const capsule = await db.capsules.get(capsuleId);
    if (!capsule) return;
    const previous = capsule.compiledPrompts[target];
    const next = appendPromptVersion(previous, content, { userEdited: options.userEdited });
    await db.capsules.update(capsuleId, {
      compiledPrompts: {
        ...capsule.compiledPrompts,
        [target]: { ...next, language: options.language ?? previous?.language },
      },
      updatedAt: now(),
    });
  });
}

/** Rolling back records the old content as a new version, so the rollback itself can be undone. */
export async function rollbackPrompt(capsuleId: string, target: PromptTarget, version: number): Promise<void> {
  const capsule = await db.capsules.get(capsuleId);
  const entry = capsule?.compiledPrompts[target];
  const snapshot = entry?.history.find((h) => h.version === version);
  if (!snapshot) return;
  await savePromptVersion(capsuleId, target, snapshot.content, {
    userEdited: snapshot.userEdited,
    language: snapshot.language,
  });
}

// ---------- constitution edits ----------

async function editConstitution(
  capsuleId: string,
  edit: (c: TasteCapsule['constitution']) => TasteCapsule['constitution']
): Promise<void> {
  await db.transaction('rw', db.capsules, async () => {
    const capsule = await db.capsules.get(capsuleId);
    if (!capsule) return;
    await db.capsules.update(capsuleId, {
      constitution: edit(capsule.constitution),
      constitutionUpdatedAt: now(),
      updatedAt: now(),
    });
  });
}

export const setPositioning = (capsuleId: string, positioning: string) =>
  editConstitution(capsuleId, (c) => ({ ...c, positioning }));

export const setTokenNotes = (capsuleId: string, patch: Partial<TasteCapsule['constitution']['tokenSummary']>) =>
  editConstitution(capsuleId, (c) => ({ ...c, tokenSummary: { ...c.tokenSummary, ...patch } }));

export const addRule = (capsuleId: string, kind: RuleKind, text: string) =>
  editConstitution(capsuleId, (c) => ({
    ...c,
    [kind]: [...c[kind], { id: newId(), text: text.trim(), pinned: false, userAuthored: true }],
  }));

export const updateRule = (capsuleId: string, kind: RuleKind, id: string, patch: Partial<Omit<ConstitutionRule, 'id'>>) =>
  editConstitution(capsuleId, (c) => ({ ...c, [kind]: c[kind].map((r) => (r.id === id ? { ...r, ...patch } : r)) }));

/** A hand edit makes the wording the user's own, so re-distilling keeps it. */
export const editRuleText = (capsuleId: string, kind: RuleKind, id: string, text: string) =>
  updateRule(capsuleId, kind, id, { text, userAuthored: true, revisedFrom: undefined });

export const restoreRuleText = (capsuleId: string, kind: RuleKind, rule: ConstitutionRule) =>
  rule.revisedFrom ? editRuleText(capsuleId, kind, rule.id, rule.revisedFrom) : Promise.resolve();

export const deleteRule = (capsuleId: string, kind: RuleKind, id: string) =>
  editConstitution(capsuleId, (c) => ({ ...c, [kind]: c[kind].filter((r) => r.id !== id) }));
