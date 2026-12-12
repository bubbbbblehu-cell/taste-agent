import type { PromptTarget, TasteCapsule } from './schemas.js';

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
