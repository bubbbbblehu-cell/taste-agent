import {
  MAX_PROMPT_VERSIONS,
  type AssetItem,
  type CompiledPromptEntry,
  type PromptTarget,
  type TasteCapsule,
} from './schemas.js';

/**
 * Records a new compiled version for one target: the current version moves into
 * history and history is trimmed so at most MAX_PROMPT_VERSIONS versions remain.
 */
export function appendPromptVersion(
  previous: CompiledPromptEntry | undefined,
  content: string,
  options: { userEdited?: boolean; now?: string } = {}
): CompiledPromptEntry {
  const updatedAt = options.now ?? new Date().toISOString();
  const userEdited = options.userEdited ?? false;
  if (!previous) return { version: 1, content, userEdited, updatedAt, history: [] };

  const { history, ...current } = previous;
  return {
    version: previous.version + 1,
    content,
    userEdited,
    updatedAt,
    history: [...history, current].slice(-(MAX_PROMPT_VERSIONS - 1)),
  };
}

/**
 * Fallback deterministic Markdown renderer when a capsule has not yet been
 * LLM-compiled for a specific target, ensuring downstream MCP agents always
 * receive actionable principles and anti-patterns.
 */
export function renderCapsuleMarkdown(
  capsule: TasteCapsule,
  target: PromptTarget
): string {
  const existing = capsule.compiledPrompts[target];
  if (existing?.content.trim()) {
    return existing.content;
  }

  const lines: string[] = [
    `# Taste Capsule: ${capsule.name}`,
    ``,
    `> Target: \`${target}\` | Primary Media: \`${capsule.primaryMedia}\``,
    ``,
    `## Positioning`,
    capsule.constitution.positioning || capsule.description,
    ``,
    `## Core Design Principles (Do's)`,
    ...capsule.constitution.principles.map(
      (p) => `- ${p.pinned ? '[PINNED] ' : ''}${p.text}`
    ),
    ``,
    `## Anti-Patterns (Strict Don'ts)`,
    ...capsule.constitution.antiPatterns.map(
      (a) => `- ${a.pinned ? '[PINNED] ' : ''}${a.text}`
    ),
  ];

  const { palette, typographyNotes, pacingNotes } =
    capsule.constitution.tokenSummary;
  if (palette.length > 0 || typographyNotes || pacingNotes) {
    lines.push(``, `## Concrete Tokens`);
    if (palette.length > 0) lines.push(`- Palette: ${palette.join(', ')}`);
    if (typographyNotes) lines.push(`- Typography: ${typographyNotes}`);
    if (pacingNotes) lines.push(`- Video Pacing: ${pacingNotes}`);
  }

  return lines.join('\n');
}

function hasNote(asset: AssetItem): boolean {
  return Boolean(asset.userNote?.likes?.trim() || asset.userNote?.dislikes?.trim());
}

function hasMedia(asset: AssetItem): boolean {
  return Boolean(asset.localMedia.coverBlobKey || asset.localMedia.frameBlobKeys?.length);
}

/**
 * Picks the strongest visual anchor references in a capsule for downstream handoff.
 * Prioritizes non-noise items with user annotations, highest aestheticScore, and available media.
 */
export function selectAnchorReferences<T extends AssetItem>(
  members: readonly T[],
  limit = 3
): T[] {
  if (limit <= 0) return [];
  return [...members]
    .filter((m) => m.status !== 'noise')
    .sort((a, b) => {
      const mediaDiff = Number(hasMedia(b)) - Number(hasMedia(a));
      if (mediaDiff !== 0) return mediaDiff;
      const noteDiff = Number(hasNote(b)) - Number(hasNote(a));
      if (noteDiff !== 0) return noteDiff;
      return (b.dna?.aestheticScore ?? 0) - (a.dna?.aestheticScore ?? 0);
    })
    .slice(0, limit);
}

function formatMeasuredTokens(asset: AssetItem): string[] {
  const t = asset.rawWebTokens;
  if (!t) return [];
  const lines: string[] = [];
  if (t.fonts.heading.length || t.fonts.body.length) {
    lines.push(
      `- Measured Fonts: heading=[${t.fonts.heading.slice(0, 2).join('; ')}] | body=[${t.fonts.body.slice(0, 2).join('; ')}]`
    );
  }
  if (t.typeScale) {
    const parts = [
      t.typeScale.heading ? `h1 ${t.typeScale.heading}` : null,
      t.typeScale.subheading ? `h2 ${t.typeScale.subheading}` : null,
      t.typeScale.body ? `body ${t.typeScale.body}` : null,
    ].filter((x): x is string => !!x);
    if (parts.length) lines.push(`- Measured Type Scale: ${parts.join(' | ')}`);
  }
  const colorParts = [
    t.colors.background.length ? `bg ${t.colors.background.slice(0, 3).join(', ')}` : null,
    t.colors.text.length ? `text ${t.colors.text.slice(0, 3).join(', ')}` : null,
    t.colors.accent.length ? `accent ${t.colors.accent.slice(0, 2).join(', ')}` : null,
  ].filter((x): x is string => !!x);
  if (colorParts.length) lines.push(`- Measured Colors: ${colorParts.join(' | ')}`);
  if (t.borders?.length) lines.push(`- Measured Borders: ${t.borders.slice(0, 3).join(', ')}`);
  if (t.containerRadii?.length || t.controlRadii?.length) {
    lines.push(
      `- Measured Radii: container=[${(t.containerRadii ?? []).join(', ') || '0px'}] | control=[${(t.controlRadii ?? []).join(', ') || 'none'}]`
    );
  } else if (t.radii.length) {
    lines.push(`- Measured Radii: ${t.radii.slice(0, 3).join(', ')}`);
  }
  if (t.shadows.length) lines.push(`- Measured Shadows: ${t.shadows.slice(0, 2).join(' ; ')}`);
  if (t.maxWidth) lines.push(`- Measured Max Width: ${t.maxWidth}`);
  return lines;
}

export interface HandoffBundleOptions<T extends AssetItem> {
  maxReferences?: number;
  mediaPathOf?: (asset: T) => string[];
}

/**
 * Renders the compiled prompt plus concrete visual anchor references (user notes,
 * aesthetic anchor, measured CSS tokens, and local image paths when available)
 * so downstream agents never design from abstract text alone.
 */
export function renderHandoffBundle<T extends AssetItem>(
  capsule: TasteCapsule,
  target: PromptTarget,
  members: readonly T[],
  options: HandoffBundleOptions<T> = {}
): string {
  const base = renderCapsuleMarkdown(capsule, target).trim();
  const anchors = selectAnchorReferences(members, options.maxReferences ?? 3);
  if (anchors.length === 0) return base;

  const blocks = anchors.map((asset, i) => {
    const lines: string[] = [];
    const url = asset.sourceUrl ?? asset.canonicalUrl;
    const archetype = asset.dna?.surfaceArchetype ? ` (${asset.dna.surfaceArchetype})` : '';
    lines.push(`### Anchor ${i + 1}: ${asset.title}${archetype}`);
    if (/^https?:\/\//i.test(url)) lines.push(`- Source: ${url}`);
    if (asset.dna?.aestheticAnchor) lines.push(`- Aesthetic Anchor: ${asset.dna.aestheticAnchor}`);
    if (asset.dna?.summary) lines.push(`- Summary: ${asset.dna.summary}`);
    if (asset.userNote?.likes?.trim()) lines.push(`- User Likes (highest priority): ${asset.userNote.likes.trim()}`);
    if (asset.userNote?.dislikes?.trim()) lines.push(`- User Dislikes (hard ban): ${asset.userNote.dislikes.trim()}`);
    lines.push(...formatMeasuredTokens(asset));
    const mediaPaths = options.mediaPathOf?.(asset) ?? [];
    if (mediaPaths.length > 0) {
      lines.push(`- Local Reference Images: ${mediaPaths.join(', ')}`);
    }
    return lines.join('\n');
  });

  return [
    base,
    '',
    '---',
    '',
    '## Concrete Visual Anchors & Measured Tokens',
    'Inspect the attached reference screenshots (or local image files) alongside these measured values so spatial rhythm, proportion, and restraint match the real works rather than generic templates.',
    '',
    blocks.join('\n\n'),
  ].join('\n');
}
