import type { AssetItem, TasteCapsule } from '@taste-agent/core';

export const SCOPE_ALL = '';
export const SCOPE_ASSIGNED_CAPSULES = '__assigned__';

export const dimensions = [
  { id: 'density', label: '布局密度' },
  { id: 'contrast', label: '视觉对比' },
  { id: 'color', label: '背景用色' },
  { id: 'composition', label: '构图方式' },
  { id: 'type', label: '字体风格' },
  { id: 'surface', label: '表面质感' },
] as const;

export type DimensionId = typeof dimensions[number]['id'];
export type GraphSignalFilter = 'all' | 'dimensions' | 'tags';
export type ExhibitionAsset = AssetItem & { dna: NonNullable<AssetItem['dna']> };

export interface TasteSignal {
  id: string;
  label: string;
  dimension: DimensionId | 'tag';
  assetIds: Set<string>;
}

export interface ExhibitGroup {
  id: string;
  label: string;
  capsuleId?: string;
  assetIds: Set<string>;
}

export interface EvidenceDetail {
  hex?: string;
  text?: string;
}

const densityLabels = { airy: '疏朗布局', balanced: '适中密度', dense: '紧凑布局' } as const;
const contrastLabels = { low: '低对比', medium: '中对比', high: '高对比' } as const;

export function normalizeHex(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return undefined;
}

function parseHexRgb(hex: string): [number, number, number] | undefined {
  const normalized = normalizeHex(hex);
  if (!normalized) return undefined;
  const value = Number.parseInt(normalized.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

export function primaryBackgroundHex(asset: ExhibitionAsset): string | undefined {
  for (const role of ['bg', 'surface'] as const) {
    let bestHex: string | undefined;
    let bestWeight = -1;
    for (const color of asset.dna.palette) {
      if (color.role !== role) continue;
      const hex = normalizeHex(color.hex);
      if (hex && color.weight > bestWeight) {
        bestHex = hex;
        bestWeight = color.weight;
      }
    }
    if (bestHex) return bestHex;
  }
  for (const raw of asset.rawWebTokens?.colors.background ?? []) {
    const hex = normalizeHex(raw);
    if (hex) return hex;
  }
  return undefined;
}

function backgroundTone(asset: ExhibitionAsset): string | undefined {
  const hex = primaryBackgroundHex(asset);
  if (!hex) return undefined;
  const rgb = parseHexRgb(hex);
  if (!rgb) return undefined;
  const [red, green, blue] = rgb;
  if (Math.max(red, green, blue) - Math.min(red, green, blue) >= 36) return '彩色背景';
  const brightness = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  if (brightness >= 192) return '浅色中性背景';
  if (brightness <= 78) return '深色中性背景';
  return '中间调背景';
}

function classify(value: string | undefined, rules: ReadonlyArray<readonly [string, RegExp]>) {
  return value ? rules.find(([, pattern]) => pattern.test(value))?.[0] : undefined;
}

const compositionRules = [
  ['场景式构图', /场景|画布|插画|scene|canvas|diorama/i],
  ['网格构图', /网格|栅格|bento|卡片墙|卡片阵列|多宫格|九宫格|grid/i],
  ['多栏编排', /双[列栏]|多[列栏]|三[列栏]|分栏|分屏|左右(?:分布|布局|并置|对照|结构)|左文右图|左图右文|split[- ]?screen|columns?/i],
  ['不对称构图', /非对称|不对称|错落|打破网格|asymmetr/i],
  ['全屏大图', /全屏|满出血|满屏|大面积背景图|full[- ]?bleed|full[- ]?screen/i],
  ['单一主体', /单一主体|孤立主体|中心主体|独立主体|核心焦点|单一焦点|主视觉居中|单栏居中|单栏|居中对齐|居中构图|居中|focal point|centered|centred|single[- ]?column/i],
] as const;

const typeRules = [
  ['手写字体', /手写|手绘字|书法|笔刷|handwritten|hand[- ]?letter|script\s*font|cursive|caveat|kalam|patrick\s*hand/i],
  ['等宽字体', /等宽|代码体|mono(space)?\b|jetbrains|fira\s*code|ibm\s*plex\s*mono|sf\s*mono|geist\s*mono|space\s*mono|courier|menlo|consolas|roboto\s*mono|source\s*code/i],
  ['无衬线字体', /无衬线|黑体|哥特|几何字体|grotesk|grotesque|sans[ -]?serif|\bsans\b|\binter\b|helvetica|arial|sf\s*pro|segoe|roboto(?!\s*mono|\s*slab)|geist(?!\s*mono)|plus\s*jakarta|manrope|dm\s*sans|work\s*sans|space\s*grotesk|suisse|neue\s*haas|aktiv|avenir|proxima|montserrat|poppins|lato|open\s*sans|noto\s*sans|pingfang|hiragino|yahei|system-ui/i],
  ['衬线字体', /衬线|宋体|明体|罗马体|serif|garamond|georgia|times\s*new|playfair|merriweather|\blora\b|baskerville|bodoni|caslon|didot|editorial\s*new|instrument\s*serif|newsreader|sectra|freight|canela|reckless|source\s*han\s*serif|noto\s*serif/i],
] as const;

const surfaceRules = [
  ['颗粒纹理', /颗粒|噪点|纸[张质]纹理|胶片感|纹理|grain|noise|paper\s*texture/i],
  ['玻璃质感', /玻璃|半透明|磨砂|毛玻璃|glass|backdrop|frosted|translucent/i],
  ['平面质感', /平面|扁平|[无零没有](?:明显)?(?:投影|阴影)|纯色|1px\s*(?:细)?描边|细边框|极细边框|线框|flat|hairline/i],
  ['立体质感', /立体|3d|浮雕|柔和阴影|微阴影|弥散阴影|卡片阴影|阴影|投影|发光|光晕|渐变光|bevel|emboss|elevation|shadow/i],
] as const;

function classifyTypography(asset: ExhibitionAsset): string | undefined {
  const fromDna = classify(asset.dna.visualTraits.typographyMood, typeRules);
  if (fromDna) return fromDna;
  const fonts = asset.rawWebTokens?.fonts;
  if (!fonts) return undefined;
  const combined = [...fonts.heading, ...fonts.body].join(' ');
  return classify(combined, typeRules);
}

function observations(asset: ExhibitionAsset): Array<[DimensionId, string | undefined]> {
  const traits = asset.dna.visualTraits;
  return [
    ['density', densityLabels[traits.density]],
    ['contrast', contrastLabels[traits.contrast]],
    ['color', backgroundTone(asset)],
    ['composition', classify(traits.composition, compositionRules)],
    ['type', classifyTypography(asset)],
    ['surface', classify(traits.surfaceStyle, surfaceRules)],
  ];
}

const normalize = (label: string) => label.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

function collectSignals(assets: ExhibitionAsset[]): TasteSignal[] {
  const byId = new Map<string, TasteSignal>();
  const observedLabels = new Set<string>();
  const add = (dimension: TasteSignal['dimension'], label: string, assetId: string) => {
    const normalized = normalize(label);
    const id = `${dimension}:${normalized}`;
    if (dimension === 'tag' && observedLabels.has(normalized)) return;
    const signal = byId.get(id) ?? { id, dimension, label, assetIds: new Set<string>() };
    signal.assetIds.add(assetId);
    byId.set(id, signal);
    if (dimension !== 'tag') observedLabels.add(normalized);
  };

  for (const asset of assets) {
    for (const [dimension, label] of observations(asset)) {
      if (label) add(dimension, label, asset.id);
    }
  }
  for (const asset of assets) {
    for (const tag of asset.dna.tags) {
      const label = tag.trim();
      if (label) add('tag', label, asset.id);
    }
  }
  return [...byId.values()].sort((a, b) => b.assetIds.size - a.assetIds.size || a.label.localeCompare(b.label, 'zh-CN'));
}

export function evidenceDetailFor(asset: ExhibitionAsset, signal: TasteSignal): EvidenceDetail | undefined {
  const traits = asset.dna.visualTraits;
  switch (signal.dimension) {
    case 'color': {
      const hex = primaryBackgroundHex(asset);
      return hex ? { hex, text: `主背景 ${hex}` } : undefined;
    }
    case 'type': {
      const text = traits.typographyMood?.trim()
        || [...(asset.rawWebTokens?.fonts.heading ?? []), ...(asset.rawWebTokens?.fonts.body ?? [])].slice(0, 2).join(' · ');
      return text ? { text } : undefined;
    }
    case 'composition':
      return traits.composition?.trim() ? { text: traits.composition.trim() } : undefined;
    case 'surface':
      return traits.surfaceStyle?.trim() ? { text: traits.surfaceStyle.trim() } : undefined;
    case 'density':
    case 'contrast':
    case 'tag':
      return asset.dna.summary?.trim() ? { text: asset.dna.summary.trim() } : undefined;
  }
}

export function buildExhibition(assets: AssetItem[], capsules: TasteCapsule[], scopeId: string) {
  const assignedOnly = scopeId === SCOPE_ASSIGNED_CAPSULES;
  const scopeCapsule = assignedOnly ? undefined : capsules.find((capsule) => capsule.id === scopeId);
  const scopeIds = assignedOnly
    ? new Set(capsules.flatMap((capsule) => capsule.assetIds))
    : scopeCapsule
      ? new Set(scopeCapsule.assetIds)
      : undefined;

  const analyzed = assets.filter((asset): asset is ExhibitionAsset =>
    asset.status === 'ready' && asset.mediaType !== 'video' && !!asset.dna && (!scopeIds || scopeIds.has(asset.id))
  );
  const ids = new Set(analyzed.map((asset) => asset.id));
  const assigned = new Set<string>();
  const groups: ExhibitGroup[] = [];

  for (const capsule of scopeCapsule ? [scopeCapsule] : capsules) {
    const assetIds = new Set(capsule.assetIds.filter((id) => ids.has(id)));
    if (assetIds.size === 0) continue;
    for (const id of assetIds) assigned.add(id);
    groups.push({ id: `capsule:${capsule.id}`, capsuleId: capsule.id, label: capsule.name, assetIds });
  }

  if (!assignedOnly) {
    const unassigned = new Set(analyzed.map((asset) => asset.id).filter((id) => !assigned.has(id)));
    if (unassigned.size > 0) groups.push({ id: 'unassigned', label: '尚未归入胶囊', assetIds: unassigned });
  }

  const signals = collectSignals(analyzed);
  const axes = dimensions.map((dimension) => {
    const dimensionSignals = signals.filter((signal) => signal.dimension === dimension.id);
    const signal = dimensionSignals[0];
    const covered = new Set<string>();
    for (const item of dimensionSignals) {
      for (const id of item.assetIds) covered.add(id);
    }
    return {
      ...dimension,
      signal,
      signals: dimensionSignals,
      coveredCount: covered.size,
      ratio: signal && analyzed.length > 0 ? signal.assetIds.size / analyzed.length : 0,
    };
  });
  return { analyzed, groups, signals, axes };
}

export type ExhibitionData = ReturnType<typeof buildExhibition>;

export function sharedEvidence(group: ExhibitGroup, signal: TasteSignal): number {
  let count = 0;
  for (const id of signal.assetIds) {
    if (group.assetIds.has(id)) count++;
  }
  return count;
}

export function extractObservedPalette(members: AssetItem[], limit = 6): string[] {
  const scores = new Map<string, number>();
  for (const asset of members) {
    if (asset.status !== 'ready' || !asset.dna) continue;
    for (const entry of asset.dna.palette) {
      const hex = normalizeHex(entry.hex);
      if (!hex) continue;
      scores.set(hex, (scores.get(hex) ?? 0) + (entry.weight || 0.1));
    }
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([hex]) => hex);
}
