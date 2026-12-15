import { z } from 'zod';
import { generateJson, ZERO_USAGE, type TokenUsage } from './llm.js';
import type { ProviderConfig } from './providers.js';
import {
  CalibrationSuggestionSchema,
  type AssetItem,
  type CalibrationPairRecord,
  type CalibrationSuggestion,
  type TasteCapsule,
} from './schemas.js';

export interface CalibrationPairCandidate {
  left: AssetItem;
  right: AssetItem;
  contrastScore: number;
  axisHint: string;
}

export interface TraitPreferenceStat {
  dimension: string;
  label: string;
  wins: number;
  losses: number;
  winRate: number;
}

export interface CalibrationSynthesis {
  headline: string;
  principles: CalibrationSuggestion[];
  antiPatterns: CalibrationSuggestion[];
  usage: TokenUsage;
}

function hexLuminance(hex: string | undefined): number | null {
  if (!hex) return null;
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function canvasToneOf(asset: AssetItem): 'light' | 'dark' | 'unknown' {
  const bgHex =
    asset.rawWebTokens?.colors.background[0] ??
    asset.dna?.palette.find((p) => p.role === 'bg')?.hex ??
    asset.dna?.palette[0]?.hex;
  const lum = hexLuminance(bgHex);
  if (lum === null) return 'unknown';
  return lum >= 0.55 ? 'light' : 'dark';
}

function hasVisualMedia(asset: AssetItem): boolean {
  return Boolean(asset.localMedia.coverBlobKey || asset.localMedia.frameBlobKeys?.length);
}

function hasShadows(asset: AssetItem): boolean | null {
  if (!asset.rawWebTokens) return null;
  return asset.rawWebTokens.shadows.length > 0;
}

/**
 * Computes visual contrast & information gain between two assets so A/B calibration
 * surfaces meaningful aesthetic tensions instead of redundant near-duplicates.
 */
function scorePairContrast(
  a: AssetItem,
  b: AssetItem,
  targetCapsuleId?: string
): { score: number; axes: string[] } {
  let score = 0;
  const axes: string[] = [];

  if (targetCapsuleId) {
    const aIn = a.capsuleIds.includes(targetCapsuleId);
    const bIn = b.capsuleIds.includes(targetCapsuleId);
    // Strongly favor 1 member from target capsule vs 1 outside asset to sharpen capsule boundaries
    if (aIn !== bIn) {
      score += 4.5;
    } else if (aIn && bIn) {
      score += 1.5;
    }
  }

  const toneA = canvasToneOf(a);
  const toneB = canvasToneOf(b);
  if (toneA !== 'unknown' && toneB !== 'unknown' && toneA !== toneB) {
    score += 3;
    axes.push('画布明暗');
  }

  if (a.dna && b.dna) {
    if (a.dna.visualTraits.density !== b.dna.visualTraits.density) {
      score += 3;
      axes.push('留白密度');
    }
    if (a.dna.visualTraits.contrast !== b.dna.visualTraits.contrast) {
      score += 2;
      axes.push('视觉对比');
    }
    if (
      a.dna.surfaceArchetype &&
      b.dna.surfaceArchetype &&
      a.dna.surfaceArchetype !== b.dna.surfaceArchetype
    ) {
      score += targetCapsuleId ? 1 : 2;
      axes.push('页面原型');
    }
    if (
      a.dna.visualTraits.typographyMood &&
      b.dna.visualTraits.typographyMood &&
      a.dna.visualTraits.typographyMood !== b.dna.visualTraits.typographyMood
    ) {
      score += 1.5;
      axes.push('字体气质');
    }
    if (
      a.dna.visualTraits.surfaceStyle &&
      b.dna.visualTraits.surfaceStyle &&
      a.dna.visualTraits.surfaceStyle !== b.dna.visualTraits.surfaceStyle
    ) {
      score += 1.5;
      axes.push('表面质感');
    }
    if (
      a.dna.visualTraits.composition &&
      b.dna.visualTraits.composition &&
      a.dna.visualTraits.composition !== b.dna.visualTraits.composition
    ) {
      score += 1;
      axes.push('构图结构');
    }
  }

  const shA = hasShadows(a);
  const shB = hasShadows(b);
  if (shA !== null && shB !== null && shA !== shB) {
    score += 2;
    axes.push('扁平与投影');
  }

  // Slight bonus if both have analyzed DNA so synthesis has rich tokens
  if (a.dna && b.dna) score += 1;

  return { score, axes };
}

/**
 * Stage 1 (Zero Tokens, Instant): Selects up to `count` (default 6) high-contrast
 * asset pairs from the user's local library for pairwise A/B calibration.
 */
export function buildCalibrationPairs(
  assets: readonly AssetItem[],
  options: { targetCapsuleId?: string; count?: number; seed?: number } = {}
): CalibrationPairCandidate[] {
  const count = Math.max(1, Math.min(10, options.count ?? 6));
  const pool = assets.filter((a) => a.status !== 'noise' && hasVisualMedia(a));
  if (pool.length < 2) return [];

  // Prefer analyzed assets when we have enough; fall back to all visual assets if library is small
  const analyzed = pool.filter((a) => a.status === 'ready' && a.dna);
  const workingPool = analyzed.length >= 4 ? analyzed : pool;

  // Build candidate pairs (cap pool to top 40 recent/high-score items to keep O(n^2) instant)
  const capped = [...workingPool]
    .sort((a, b) => {
      if (options.targetCapsuleId) {
        const aIn = a.capsuleIds.includes(options.targetCapsuleId);
        const bIn = b.capsuleIds.includes(options.targetCapsuleId);
        if (aIn !== bIn) return Number(bIn) - Number(aIn);
      }
      return (b.dna?.aestheticScore ?? 5) - (a.dna?.aestheticScore ?? 5);
    })
    .slice(0, 40);

  const seed = options.seed ?? Date.now();
  const allPairs: CalibrationPairCandidate[] = [];

  for (let i = 0; i < capped.length; i++) {
    for (let j = i + 1; j < capped.length; j++) {
      const a = capped[i];
      const b = capped[j];
      const { score, axes } = scorePairContrast(a, b, options.targetCapsuleId);
      // Deterministically randomize left/right placement so capsule members aren't always on the left
      const flip = ((i * 31 + j * 17 + seed) & 1) === 1;
      const left = flip ? b : a;
      const right = flip ? a : b;
      const jitter = (((i * 13 + j * 7 + seed) % 10) - 5) * 0.05;
      allPairs.push({
        left,
        right,
        contrastScore: Number((score + jitter).toFixed(2)),
        axisHint: axes.slice(0, 2).join(' · ') || '整体质感对比',
      });
    }
  }

  allPairs.sort((a, b) => b.contrastScore - a.contrastScore);

  const selected: CalibrationPairCandidate[] = [];
  const appearances = new Map<string, number>();
  const maxAppearances = capped.length >= count * 2 ? 1 : 2;

  for (const pair of allPairs) {
    const la = appearances.get(pair.left.id) ?? 0;
    const ra = appearances.get(pair.right.id) ?? 0;
    if (la >= maxAppearances || ra >= maxAppearances) continue;
    selected.push(pair);
    appearances.set(pair.left.id, la + 1);
    appearances.set(pair.right.id, ra + 1);
    if (selected.length >= count) break;
  }

  // Relax cap slightly if library only has 3–4 items
  if (selected.length < Math.min(count, Math.floor((capped.length * (capped.length - 1)) / 2))) {
    const usedKeys = new Set(selected.map((p) => [p.left.id, p.right.id].sort().join('::')));
    for (const pair of allPairs) {
      const key = [pair.left.id, pair.right.id].sort().join('::');
      if (usedKeys.has(key)) continue;
      selected.push(pair);
      usedKeys.add(key);
      if (selected.length >= count) break;
    }
  }

  return selected;
}

const DENSITY_ZH: Record<string, string> = {
  airy: '大留白（Airy）',
  balanced: '均衡密度（Balanced）',
  dense: '高密度（Dense）',
};

const CONTRAST_ZH: Record<string, string> = {
  high: '高对比度',
  medium: '中等对比',
  low: '低对比柔和',
};

const TONE_ZH: Record<string, string> = {
  light: '浅色画布',
  dark: '深色画布',
};

/**
 * Stage 2a (Zero Tokens, Instant): Summarizes explicit visual trait win-rates from
 * the user's pairwise choices. Works even without any API key configured.
 */
export function summarizeCalibrationTraits(
  pairs: readonly CalibrationPairRecord[],
  assetsById: ReadonlyMap<string, AssetItem>
): TraitPreferenceStat[] {
  const stats = new Map<string, { dimension: string; label: string; wins: number; losses: number }>();
  const bump = (key: string, dimension: string, label: string, isWin: boolean) => {
    const cur = stats.get(key) ?? { dimension, label, wins: 0, losses: 0 };
    if (isWin) cur.wins += 1;
    else cur.losses += 1;
    stats.set(key, cur);
  };

  const traitsOf = (asset: AssetItem): Array<[string, string, string]> => {
    const out: Array<[string, string, string]> = [];
    const tone = canvasToneOf(asset);
    if (tone !== 'unknown') out.push([`tone:${tone}`, '画布明暗', TONE_ZH[tone]]);
    if (asset.dna?.visualTraits.density) {
      const d = asset.dna.visualTraits.density;
      out.push([`density:${d}`, '留白密度', DENSITY_ZH[d] ?? d]);
    }
    if (asset.dna?.visualTraits.contrast) {
      const c = asset.dna.visualTraits.contrast;
      out.push([`contrast:${c}`, '视觉对比', CONTRAST_ZH[c] ?? c]);
    }
    const sh = hasShadows(asset);
    if (sh !== null) {
      out.push([`shadow:${sh ? 'yes' : 'no'}`, '投影偏好', sh ? '有投影层次' : '零投影扁平']);
    }
    return out;
  };

  for (const p of pairs) {
    if (p.choice === 'skip') continue;
    const left = assetsById.get(p.leftAssetId);
    const right = assetsById.get(p.rightAssetId);
    if (!left || !right) continue;

    if (p.choice === 'neither') {
      for (const [k, dim, lbl] of [...traitsOf(left), ...traitsOf(right)]) {
        bump(k, dim, lbl, false);
      }
      continue;
    }

    const winner = p.choice === 'left' ? left : right;
    const loser = p.choice === 'left' ? right : left;
    const winMap = new Map(traitsOf(winner).map(([k, d, l]) => [k, { d, l }]));
    const loseMap = new Map(traitsOf(loser).map(([k, d, l]) => [k, { d, l }]));

    // Only count contrasting traits (ignore traits identical on both sides)
    for (const [k, { d, l }] of winMap) {
      if (!loseMap.has(k)) bump(k, d, l, true);
    }
    for (const [k, { d, l }] of loseMap) {
      if (!winMap.has(k)) bump(k, d, l, false);
    }
  }

  return [...stats.values()]
    .filter((s) => s.wins + s.losses >= 1)
    .map((s) => ({
      ...s,
      winRate: Number((s.wins / (s.wins + s.losses)).toFixed(2)),
    }))
    .sort((a, b) => b.wins - a.wins || b.winRate - a.winRate)
    .slice(0, 6);
}

const SynthesisResponseSchema = z.object({
  headline: z.string().min(4).max(160),
  principles: z.array(CalibrationSuggestionSchema).max(4),
  antiPatterns: z.array(CalibrationSuggestionSchema).max(4),
});

const CALIBRATION_SYSTEM = `你是 Taste Agent 的审美校准分析师。
你会收到用户刚完成的若干组「A vs B 二选一」盲选对比记录，以及每件作品的结构化 AestheticDNA 与实测 CSS Token。
你的任务是从用户的真实二选一行为中反推出**可落地的审美正向原则**与**高价值 Anti-Patterns 禁令**。

严格要求：
1. 禁止空洞形容词（如“高级感”“现代简约”“很有美感”），必须落到具体的视觉与工程特征（如画布明暗与色值倾向、留白节奏、边框/阴影处理、字体气质、构图方式、是否套卡片盒）。
2. 优先提炼用户在多组对比中反复选择或反复排斥的真实差异（例如：连选 3 次零投影暖白画布、避开深色卡片堆砌）。
3. 如果提供了目标胶囊已有的原则与禁令，不要重复提出意思相同的条款，只补充**新增的、更锋利的边界条款**。
4. 全部使用简洁克制的简体中文。
5. 仅输出合法 JSON：
{
  "headline": "一句话概括本轮校准最核心的审美倾向（如：明显偏向浅色大留白与零投影克制结构，排斥高饱和渐变卡片）",
  "principles": [
    { "text": "具体可执行原则", "evidence": "来自 X 组对比选择" }
  ],
  "antiPatterns": [
    { "text": "明确禁止项（以「禁止」或「避免」开头）", "evidence": "来自 X 组落败/拒绝样本" }
  ]
}`;

function compactAssetBrief(asset: AssetItem): Record<string, unknown> {
  return {
    title: asset.title,
    archetype: asset.dna?.surfaceArchetype,
    anchor: asset.dna?.aestheticAnchor,
    summary: asset.dna?.summary,
    palette: asset.dna?.palette.slice(0, 4).map((p) => `${p.role}:${p.hex}`),
    traits: asset.dna?.visualTraits,
    tokens: asset.rawWebTokens
      ? {
          bg: asset.rawWebTokens.colors.background.slice(0, 2),
          accent: asset.rawWebTokens.colors.accent.slice(0, 2),
          fonts: [...asset.rawWebTokens.fonts.heading.slice(0, 1), ...asset.rawWebTokens.fonts.body.slice(0, 1)],
          radii: asset.rawWebTokens.radii.slice(0, 3),
          shadowCount: asset.rawWebTokens.shadows.length,
        }
      : undefined,
  };
}

/**
 * Stage 2b (Single Text-Only LLM Call — ZERO images per AGENTS.md cost rule):
 * Translates the user's pairwise A/B decisions into concrete, checkable
 * constitution principles and Anti-Patterns.
 */
export async function synthesizeCalibrationRules(input: {
  config: ProviderConfig;
  pairs: readonly CalibrationPairRecord[];
  assetsById: ReadonlyMap<string, AssetItem>;
  capsule?: TasteCapsule;
  signal?: AbortSignal;
}): Promise<CalibrationSynthesis> {
  const decisive = input.pairs.filter((p) => p.choice !== 'skip');
  if (decisive.length === 0) {
    return {
      headline: '本轮全部跳过，暂无可提炼的新规则。',
      principles: [],
      antiPatterns: [],
      usage: ZERO_USAGE,
    };
  }

  const lines: string[] = [];
  if (input.capsule) {
    lines.push(`【目标校准胶囊：${input.capsule.name}】`);
    if (input.capsule.constitution.positioning) {
      lines.push(`当前定位：${input.capsule.constitution.positioning}`);
    }
    if (input.capsule.constitution.principles.length > 0) {
      lines.push(
        `已有原则（请勿重复）：${input.capsule.constitution.principles.map((p) => p.text).slice(0, 8).join('；')}`
      );
    }
    if (input.capsule.constitution.antiPatterns.length > 0) {
      lines.push(
        `已有禁令（请勿重复）：${input.capsule.constitution.antiPatterns.map((a) => a.text).slice(0, 8).join('；')}`
      );
    }
    lines.push('');
  }

  lines.push(`【本轮 A/B 对比选择记录（共 ${decisive.length} 组有效选择）】`);
  decisive.forEach((p, idx) => {
    const left = input.assetsById.get(p.leftAssetId);
    const right = input.assetsById.get(p.rightAssetId);
    if (!left || !right) return;
    const verdict =
      p.choice === 'left'
        ? '用户选了【左】，放弃了【右】'
        : p.choice === 'right'
          ? '用户选了【右】，放弃了【左】'
          : '用户【两边都不要】（双向拒绝）';
    lines.push(`第 ${idx + 1} 组（对比轴：${p.axisHint}）→ ${verdict}`);
    lines.push(`  左: ${JSON.stringify(compactAssetBrief(left))}`);
    lines.push(`  右: ${JSON.stringify(compactAssetBrief(right))}`);
  });

  const res = await generateJson(
    input.config,
    {
      system: CALIBRATION_SYSTEM,
      text: lines.join('\n'),
      // STRICTLY zero images: text-only JSON synthesis per AGENTS.md Rule #4
      temperature: 0.25,
      maxOutputTokens: 1600,
      signal: input.signal,
    },
    SynthesisResponseSchema,
    1
  );

  return {
    headline: res.data.headline.trim(),
    principles: res.data.principles,
    antiPatterns: res.data.antiPatterns,
    usage: res.usage,
  };
}
