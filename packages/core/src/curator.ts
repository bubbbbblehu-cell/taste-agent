import { z } from 'zod';
import { generateJson, type ImagePart, type TokenUsage } from './llm.js';
import type { ProviderConfig } from './providers.js';
import {
  SurfaceArchetypeSchema,
  type AssetItem,
  type CuratorFeedback,
  type CuratorSource,
  type CuratorSourceKind,
  type TasteCapsule,
} from './schemas.js';
import { canonicalizeUrl } from './url.js';

export interface RawFeedEntry {
  sourceId: string;
  sourceName: string;
  url: string;
  title: string;
  summary?: string;
  imageUrl?: string;
  tags?: string[];
  publishedAt?: string;
}

export interface PrefilteredCandidate extends RawFeedEntry {
  canonicalUrl: string;
  coarseScore: number;
}

/**
 * Curated, zero-auth, high-purity public design sources (websites, graphic design,
 * visual editorial, and independent showcase galleries). All fetched locally inside
 * the Chrome extension with zero server-side scraping or social credentials.
 */
export const DEFAULT_CURATOR_SOURCES: CuratorSource[] = [
  {
    id: 'src_minimal_gallery',
    name: 'Minimal Gallery',
    url: 'https://minimal.gallery/feed/',
    kind: 'rss',
    description: '极简克制、留白考究的独立网站画廊（RSS）',
    tags: ['website', 'minimal', 'editorial', 'portfolio'],
    enabled: true,
    builtin: true,
  },
  {
    id: 'src_mindsparkle',
    name: 'Mindsparkle Mag',
    url: 'https://mindsparklemag.com/feed/',
    kind: 'rss',
    description: '独立网站 Site of the Day、品牌与平面视觉精选（RSS）',
    tags: ['website', 'showcase', 'brand', 'typography'],
    enabled: true,
    builtin: true,
  },
  {
    id: 'src_minimalissimo',
    name: 'Minimalissimo',
    url: 'https://minimalissimo.com/feed',
    kind: 'rss',
    description: '极简数字设计、空间建筑与器物美学精选（RSS）',
    tags: ['minimal', 'editorial', 'architecture', 'digital'],
    enabled: true,
    builtin: true,
  },
  {
    id: 'src_bpando',
    name: 'BP&O',
    url: 'https://bpando.org/feed/',
    kind: 'rss',
    description: '顶级品牌识别、版式网格与平面印刷设计专刊（RSS）',
    tags: ['editorial', 'graphic', 'typography', 'identity'],
    enabled: true,
    builtin: true,
  },
  {
    id: 'src_abduzeedo',
    name: 'Abduzeedo',
    url: 'https://abduzeedo.com/rss.xml',
    kind: 'rss',
    description: '界面设计、3D 视觉与实验排版精选（RSS）',
    tags: ['ui', '3d', 'typography', 'visual'],
    enabled: true,
    builtin: true,
  },
  {
    id: 'src_colossal',
    name: 'Colossal',
    url: 'https://www.thisiscolossal.com/feed/',
    kind: 'rss',
    description: '视觉艺术、装置、材质与摄影灵感（RSS）',
    tags: ['art', 'visual', 'material', 'installation'],
    enabled: false,
    builtin: true,
  },
  {
    id: 'src_designboom',
    name: 'Designboom',
    url: 'https://www.designboom.com/feed/',
    kind: 'rss',
    description: '空间、产品与前沿跨媒介视觉设计（RSS）',
    tags: ['design', 'architecture', 'product', 'visual'],
    enabled: false,
    builtin: true,
  },
];

/**
 * Normalizes a user-supplied source URL and detects whether it is an Are.na public
 * channel, an RSS/Atom feed, or a public showcase gallery page.
 */
export function inferCuratorSource(rawUrl: string, customName?: string): {
  url: string;
  kind: CuratorSourceKind;
  name: string;
} {
  const trimmed = rawUrl.trim();
  const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('信源链接只支持 http:// 或 https://');
  }

  const host = parsed.hostname.replace(/^www\./i, '');
  const pathLower = parsed.pathname.toLowerCase();

  // Are.na public channel URL: https://www.are.na/<user>/<channel-slug>
  if (host === 'are.na' || host === 'api.are.na') {
    const segs = parsed.pathname.split('/').filter(Boolean);
    const slug =
      host === 'api.are.na' && segs[0] === 'v2' && segs[1] === 'channels'
        ? segs[2]
        : segs.length >= 2
          ? segs[1]
          : segs[0];
    if (!slug) throw new Error('请粘贴完整的 Are.na 公开频道链接（如 https://www.are.na/user/channel-slug）');
    return {
      url: `https://api.are.na/v2/channels/${encodeURIComponent(slug)}/contents?per=24`,
      kind: 'arena_channel',
      name: customName?.trim() || `Are.na · ${slug}`,
    };
  }

  const looksRss =
    /\/(feed|rss|atom)(\/|$)/i.test(pathLower) ||
    /\.(rss|xml|atom)$/i.test(pathLower) ||
    host.includes('feeds.');

  return {
    url: parsed.toString(),
    kind: looksRss ? 'rss' : 'gallery_html',
    name: customName?.trim() || host,
  };
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9\u4e00-\u9fff]+/i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

/**
 * Stage 1 (Zero Vision Tokens): Deduplicates raw public feed items against existing
 * library assets and historical dismissed/disliked URLs, scores them lightly against
 * capsule / scene keywords and negative feedback, and caps per-source representation
 * so Stage 2 visual reranking stays compact (<= 12 items) and ultra-low cost.
 */
export function coarsePrefilterCandidates(input: {
  entries: readonly RawFeedEntry[];
  existingUrls: ReadonlySet<string>;
  feedback: readonly CuratorFeedback[];
  capsule?: TasteCapsule;
  capsules?: readonly TasteCapsule[];
  sceneQuery?: string;
  limit?: number;
  maxPerSource?: number;
}): PrefilteredCandidate[] {
  const limit = Math.max(4, Math.min(16, input.limit ?? 12));
  const maxPerSource = Math.max(2, input.maxPerSource ?? 4);
  const activeCapsules = input.capsules?.length ? input.capsules : input.capsule ? [input.capsule] : [];

  const dismissedUrls = new Set(
    input.feedback
      .filter((f) => f.verdict === 'skipped' || f.verdict === 'disliked' || f.verdict === 'saved')
      .map((f) => f.canonicalUrl)
  );

  const positiveTokens = new Set<string>();
  if (input.sceneQuery) {
    for (const tok of tokenize(input.sceneQuery)) positiveTokens.add(tok);
  }
  for (const cap of activeCapsules) {
    const bag = [
      cap.name,
      cap.description,
      cap.constitution.positioning,
      ...cap.constitution.principles.map((p) => p.text),
      cap.constitution.tokenSummary.typographyNotes ?? '',
    ].join(' ');
    for (const tok of tokenize(bag)) positiveTokens.add(tok);
  }

  const negativeTokens = new Set<string>();
  for (const fb of input.feedback) {
    if (fb.verdict !== 'disliked') continue;
    for (const tok of tokenize(`${fb.reason ?? ''} ${fb.tags.join(' ')}`)) {
      negativeTokens.add(tok);
    }
  }
  for (const cap of activeCapsules) {
    for (const ap of cap.constitution.antiPatterns) {
      for (const tok of tokenize(ap.text)) negativeTokens.add(tok);
    }
  }

  const seenCanonical = new Set<string>();
  const scored: PrefilteredCandidate[] = [];

  for (const entry of input.entries) {
    if (!entry.url || !entry.title.trim()) continue;
    const canonicalUrl = canonicalizeUrl(entry.url);
    if (!canonicalUrl) continue;
    if (seenCanonical.has(canonicalUrl)) continue;
    if (input.existingUrls.has(canonicalUrl) || dismissedUrls.has(canonicalUrl)) continue;
    seenCanonical.add(canonicalUrl);

    let score = 0;
    // Strongly prefer items that already have a real preview image URL for Stage 2 vision check
    if (entry.imageUrl) score += 3;

    const haystack = tokenize(`${entry.title} ${entry.summary ?? ''} ${(entry.tags ?? []).join(' ')} ${entry.sourceName}`);
    const haySet = new Set(haystack);

    for (const tok of positiveTokens) {
      if (haySet.has(tok)) score += 1.5;
    }
    for (const tok of negativeTokens) {
      if (haySet.has(tok)) score -= 1.2;
    }

    scored.push({ ...entry, canonicalUrl, coarseScore: Number(score.toFixed(2)) });
  }

  scored.sort((a, b) => b.coarseScore - a.coarseScore);

  // Enforce per-source diversity cap so one prolific RSS feed doesn't crowd out others
  const picked: PrefilteredCandidate[] = [];
  const perSource = new Map<string, number>();
  for (const item of scored) {
    const cnt = perSource.get(item.sourceId) ?? 0;
    if (cnt >= maxPerSource) continue;
    perSource.set(item.sourceId, cnt + 1);
    picked.push(item);
    if (picked.length >= limit) break;
  }

  // If diversity cap left slots open, backfill from remaining top items
  if (picked.length < limit) {
    const pickedUrls = new Set(picked.map((p) => p.canonicalUrl));
    for (const item of scored) {
      if (pickedUrls.has(item.canonicalUrl)) continue;
      picked.push(item);
      if (picked.length >= limit) break;
    }
  }

  return picked;
}

/**
 * Picks 1-2 forgotten high-taste gems from the user's own local library ("旧藏唤醒"),
 * favoring high-scoring analyzed assets not yet assigned to the target capsule (or any capsule).
 */
export function selectOldGemsForResurface(
  assets: readonly AssetItem[],
  options: { targetCapsuleId?: string; limit?: number } = {}
): AssetItem[] {
  const limit = options.limit ?? 2;
  if (limit <= 0) return [];

  const eligible = assets.filter((a) => {
    if (a.status !== 'ready' || !a.dna) return false;
    if ((a.dna.aestheticScore ?? 0) < 7) return false;
    if (!a.localMedia.coverBlobKey && !a.localMedia.frameBlobKeys?.length) return false;
    if (options.targetCapsuleId && a.capsuleIds.includes(options.targetCapsuleId)) return false;
    return true;
  });

  // Prioritize unassigned gems first, then older captures with high aesthetic score
  return [...eligible]
    .sort((a, b) => {
      const unassignedDiff = Number(b.capsuleIds.length === 0) - Number(a.capsuleIds.length === 0);
      if (unassignedDiff !== 0) return unassignedDiff;
      const scoreDiff = (b.dna?.aestheticScore ?? 0) - (a.dna?.aestheticScore ?? 0);
      if (scoreDiff !== 0) return scoreDiff;
      return a.capturedAt.localeCompare(b.capturedAt);
    })
    .slice(0, limit);
}

const RankedPickSchema = z.object({
  label: z.string(),
  matchScore: z.number().min(1).max(10),
  reason: z.string().min(4).max(240),
  matchedPrinciples: z.array(z.string().max(120)).max(3).default([]),
  surfaceArchetype: SurfaceArchetypeSchema.optional(),
});

const CuratorRerankResponseSchema = z.object({
  picks: z.array(RankedPickSchema).max(10),
});

export interface VisualRerankItem {
  candidate: PrefilteredCandidate;
  image?: ImagePart;
}

export interface VisualRerankPick {
  candidate: PrefilteredCandidate;
  matchScore: number;
  reason: string;
  matchedPrinciples: string[];
  surfaceArchetype?: z.infer<typeof SurfaceArchetypeSchema>;
}

const CURATOR_SYSTEM = `你是 Taste Agent 的「主动审美策展人（Curator）」。
你的职责是：替用户真实「看图 + 看上下文」筛选一批公开设计候选作品，只留下真正符合用户审美基因（或当前指定场景需求）且不触犯反偏好禁令的高纯度作品。

严格规则：
1. 你会收到若干编号为 C1, C2, ... 的候选作品信息，以及按编号顺序附带的缩略图（标注「有图」的候选对应附带的图片顺序）。
2. 请严格对照用户的【审美定位】【正向原则】【Anti-Patterns 禁令】【历史避雷反馈】以及【当前定向场景（如有）】进行打分（1–10 分）。
3. 严禁把触犯 Anti-Patterns 或明显像通用廉价模板的候选排入高分；宁缺毋滥。
4. 只返回最值得推荐的 Top 候选（最多 maxPick 条，按 matchScore 从高到低排序）。
5. 每条 reason 必须用简洁、具体的简体中文说明「为什么推给你」（例如点出留白比例、色系克制、排版张力或与某条原则/场景的具体呼应），禁止空洞形容词（如“很有高级感”“很好看”）。
6. 仅输出合法 JSON：
{
  "picks": [
    {
      "label": "C1",
      "matchScore": 8.5,
      "reason": "极浅暖灰画布配大字阶黑体与单点红标，零投影，直接呼应你的留白与克制色板原则。",
      "matchedPrinciples": ["零投影扁平层级", "单点强调色克制"],
      "surfaceArchetype": "showcase"
    }
  ]
}`;

function formatProfileBlock(input: {
  capsule?: TasteCapsule;
  capsules?: readonly TasteCapsule[];
  allCapsules?: readonly TasteCapsule[];
  sceneQuery?: string;
  recentDislikes: readonly CuratorFeedback[];
}): string {
  const lines: string[] = [];

  if (input.sceneQuery?.trim()) {
    lines.push('【当前指定需求（最高优先级）】');
    lines.push(input.sceneQuery.trim());
    lines.push('');
  }

  const focused = input.capsules?.length ? input.capsules : input.capsule ? [input.capsule] : [];

  if (focused.length === 1) {
    const cap = focused[0];
    lines.push(`【目标审美胶囊：${cap.name}】`);
    if (cap.constitution.positioning) {
      lines.push(`- 审美定位：${cap.constitution.positioning}`);
    }
    if (cap.constitution.principles.length > 0) {
      lines.push('- 正向原则（优先命中）：');
      for (const p of cap.constitution.principles.slice(0, 8)) {
        lines.push(`  * ${p.pinned ? '[锁定] ' : ''}${p.text}`);
      }
    }
    if (cap.constitution.antiPatterns.length > 0) {
      lines.push('- Anti-Patterns 禁令（触犯即扣分/淘汰）：');
      for (const a of cap.constitution.antiPatterns.slice(0, 8)) {
        lines.push(`  * ${a.pinned ? '[锁定] ' : ''}${a.text}`);
      }
    }
    if (cap.constitution.tokenSummary.palette.length > 0) {
      lines.push(`- 偏好色板：${cap.constitution.tokenSummary.palette.slice(0, 6).join(', ')}`);
    }
    lines.push('');
  } else if (focused.length > 1) {
    lines.push(`【用户勾选的 ${focused.length} 个参考胶囊（按勾选胶囊原则与禁令综合筛选）】`);
    for (const c of focused.slice(0, 5)) {
      const topP = c.constitution.principles.slice(0, 4).map((p) => p.text).join('；');
      const topA = c.constitution.antiPatterns.slice(0, 4).map((a) => a.text).join('；');
      lines.push(`- 胶囊「${c.name}」：${c.constitution.positioning || c.description}`);
      if (topP) lines.push(`  正向原则：${topP}`);
      if (topA) lines.push(`  禁令：${topA}`);
    }
    lines.push('');
  } else if (input.allCapsules && input.allCapsules.length > 0) {
    lines.push('【用户综合审美胶囊画像】');
    for (const c of input.allCapsules.slice(0, 5)) {
      const topP = c.constitution.principles.slice(0, 3).map((p) => p.text).join('；');
      const topA = c.constitution.antiPatterns.slice(0, 3).map((a) => a.text).join('；');
      lines.push(`- 胶囊「${c.name}」：${c.constitution.positioning || c.description}`);
      if (topP) lines.push(`  喜欢：${topP}`);
      if (topA) lines.push(`  排斥：${topA}`);
    }
    lines.push('');
  } else {
    lines.push('【审美基线】偏好克制、有明确视觉秩序与原创工艺的设计作品，排斥通用紫蓝渐变模板与杂乱堆砌。');
    lines.push('');
  }

  const dislikes = input.recentDislikes.filter((d) => d.verdict === 'disliked').slice(0, 10);
  if (dislikes.length > 0) {
    lines.push('【用户近期历史避雷反馈（务必避开类似风格）】');
    for (const d of dislikes) {
      lines.push(`- 不喜欢「${d.title}」：${d.reason || '风格不符'}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Stage 2 (Low-cost Flash Visual Rerank): Sends compressed <=512px WebP thumbnails
 * of prefiltered candidates in ONE batched multimodal call to rank & explain the
 * top 6-8 matches.
 */
export async function rerankCandidatesVisually(input: {
  config: ProviderConfig;
  items: readonly VisualRerankItem[];
  capsule?: TasteCapsule;
  capsules?: readonly TasteCapsule[];
  allCapsules?: readonly TasteCapsule[];
  sceneQuery?: string;
  recentDislikes?: readonly CuratorFeedback[];
  maxPick?: number;
  signal?: AbortSignal;
}): Promise<{ picks: VisualRerankPick[]; usage: TokenUsage }> {
  const maxPick = Math.max(1, Math.min(8, input.maxPick ?? 7));
  if (input.items.length === 0) {
    return { picks: [], usage: { inputTokens: 0, outputTokens: 0 } };
  }

  const labelMap = new Map<string, VisualRerankItem>();
  const images: ImagePart[] = [];
  const candidateLines: string[] = [];

  input.items.forEach((item, idx) => {
    const label = `C${idx + 1}`;
    labelMap.set(label, item);
    let imgTag = '无图（仅凭标题摘要判断）';
    if (item.image) {
      images.push(item.image);
      imgTag = `附带第 ${images.length} 张图`;
    }
    const summary = item.candidate.summary ? ` | 摘要：${item.candidate.summary.slice(0, 140)}` : '';
    const tags = item.candidate.tags?.length ? ` | 标签：${item.candidate.tags.slice(0, 5).join(', ')}` : '';
    candidateLines.push(
      `${label} [${imgTag}] 标题：${item.candidate.title} | 来源：${item.candidate.sourceName}${tags}${summary}`
    );
  });

  const text = [
    formatProfileBlock({
      capsule: input.capsule,
      capsules: input.capsules,
      allCapsules: input.allCapsules,
      sceneQuery: input.sceneQuery,
      recentDislikes: input.recentDislikes ?? [],
    }),
    `【待筛选候选清单（共 ${input.items.length} 条，请精选最多 ${maxPick} 条最匹配的）】`,
    ...candidateLines,
  ].join('\n');

  const res = await generateJson(
    input.config,
    {
      system: CURATOR_SYSTEM,
      text,
      images,
      temperature: 0.2,
      maxOutputTokens: 2048,
      signal: input.signal,
    },
    CuratorRerankResponseSchema,
    1
  );

  const usedLabels = new Set<string>();
  const picks: VisualRerankPick[] = [];
  for (const p of res.data.picks) {
    const key = p.label.trim().toUpperCase();
    if (usedLabels.has(key)) continue;
    const matched = labelMap.get(key);
    if (!matched) continue;
    usedLabels.add(key);
    picks.push({
      candidate: matched.candidate,
      matchScore: Number(p.matchScore.toFixed(1)),
      reason: p.reason.trim(),
      matchedPrinciples: p.matchedPrinciples,
      surfaceArchetype: p.surfaceArchetype,
    });
    if (picks.length >= maxPick) break;
  }

  picks.sort((a, b) => b.matchScore - a.matchScore);
  return { picks, usage: res.usage };
}
