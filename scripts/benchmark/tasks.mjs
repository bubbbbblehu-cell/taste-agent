/**
 * Cross-archetype benchmark task suite for TasteBench (F12).
 *
 * Design principles:
 * 1. Every arm receives the exact same system prompt and user business brief.
 * 2. Baseline wording is natural and fair (never intentionally dumbed down).
 * 3. Covers 3 distinct surface archetypes to measure both native-archetype lift
 *    and cross-surface adaptation discipline.
 */

export const BENCHMARK_TASKS = [
  {
    id: 't1_showcase',
    title: 'Studio Kora — Creative Portfolio',
    titleZh: '创意工作室作品集首页',
    archetype: 'showcase',
    brief: `Build the homepage for "Studio Kora / 2026", an independent digital design and spatial computing studio based in Tokyo & Zurich.

Required content & interactive features:
1. Studio identity ("Studio Kora") and a concise positioning statement (1-2 sentences).
2. Showcase 5 selected works with real interactive click-to-inspect detail view (modal or drawer):
   - "01 · Meridian Vessel" (2026, Spatial Sculpture / Interactive Installation)
   - "02 · Atelier Nord" (2026, Brand Flagship Website)
   - "03 · Mono 04" (2025, Variable Typeface & Kinetic Specimen)
   - "04 · Ceramic Field" (2025, Tactile Exhibition Identity)
   - "05 · Still Motion" (2024, Generative Film & Sound Direction)
3. Year filter or year index navigation (2026 / 2025 / 2024) that highlights or filters the works cleanly.
4. Brief studio note / index section and direct contact email ("hello@studiokora.design").`,
  },
  {
    id: 't2_editorial',
    title: 'Monograph 14 — Editorial Essay',
    titleZh: '建筑与设计长文专刊页',
    archetype: 'editorial',
    brief: `Build a feature essay page for "Monograph Issue 14", an independent architecture and digital craft journal.

Required content & interactive features:
1. Issue header (Issue 14 · Autumn 2026, category "Spatial Interfaces", author "Ren Takahashi", 6 min read).
2. Essay title: "Against Decorative Chrome: Why Flat Surfaces Age Better Than Glass" with a concise deck/subtitle.
3. Three well-paced editorial chapters with real readable prose (2 short paragraphs each):
   - "I. The Weight of Unnecessary Elevation"
   - "II. Paper, Ink, and One Signal Color"
   - "III. Designing for Quiet Longevity"
4. At least one architectural diagram / figure block (rendered cleanly with inline SVG) with a numbered caption and a pull-quote block.
5. Working interactive chapter outline or footnote inspector (clicking a footnote marker [1] / [2] reveals the citation cleanly without breaking layout) plus 3 related issue links at the bottom.`,
  },
  {
    id: 't3_product_app',
    title: 'Folio — Local Reference Workbench',
    titleZh: '本地灵感归档工具工作台',
    archetype: 'product_app',
    brief: `Build a functional web application UI for "Folio", a local-first creative reference library and curation workbench.

Required content & interactive features:
1. Clean application navigation with 3 workspace sections ("Library", "Collections", "Settings") and a primary "+ Add Reference" action.
2. Functional filter toolbar: live text search input, media type filter tabs ("All", "Websites", "Images", "Notes"), and a collection filter dropdown.
3. Main workspace displaying 8 creative reference items (each with custom inline SVG/geometric thumbnail preview, title, domain, tags, and a 2-3 swatch palette indicator).
4. Clicking any item opens an interactive detail inspector where the user can edit a personal note, add/toggle tags, and assign the item to a collection—updating the visible list live in memory.`,
  },
];

export const SHARED_CODEGEN_SYSTEM = `You are a senior frontend designer and engineer building a complete, production-quality, self-contained HTML5 page.

Output contract:
- Return ONE complete HTML5 document starting with <!DOCTYPE html> and ending with </html>.
- Embed all CSS inside <style> and all interactive logic inside <script> (vanilla JS, zero external frameworks or CDNs).
- Do NOT rely on external image URLs or external font CDNs that may fail offline: craft crisp bespoke inline SVG artwork, geometric diagrams, or CSS compositions for every visual placeholder so the page renders flawlessly offline at 1440x900 and responsive viewports.
- All required interactive states (filters, detail modals/inspectors, note/tag editing) must genuinely work when clicked.
- Do not include explanatory prose outside the HTML document (you may wrap the HTML in a single \`\`\`html code block or return raw HTML directly).`;

export function buildArmPrompt({ task, arm, capsule }) {
  const baseTask = `## Task (${task.title} · Surface Archetype: ${task.archetype})

${task.brief}`;

  if (arm === 'baseline') {
    return {
      system: SHARED_CODEGEN_SYSTEM,
      text: `${baseTask}

Design and build this page with high craft, strong visual hierarchy, and clean interactive polish.`,
      images: [],
    };
  }

  if (arm === 'taste_text') {
    return {
      system: SHARED_CODEGEN_SYSTEM,
      text: `${baseTask}

---

## Mandatory Design Taste Specification (Follow Strictly)
Apply the following Taste Capsule specification faithfully. Pay special attention to:
1. Positioning & Design Tokens (palette, typography & webfont fallback safety, spacing, border hierarchy, radius discipline, shadow rules).
2. Adaptation by Surface: this task's surface archetype is \`${task.archetype}\` — adapt layout density, navigation structure, and H1-to-body ratio according to the specification's surface adaptation rules rather than forcing showcase hero geometry onto a utility workbench or vice versa.
3. Anti-Patterns (highest priority) and Pre-Delivery Self-Check: audit every CSS rule before finalizing output.

<design_taste_spec>
${capsule.promptText}
</design_taste_spec>`,
      images: [],
    };
  }

  if (arm === 'taste_multimodal') {
    return {
      system: SHARED_CODEGEN_SYSTEM,
      text: `${baseTask}

---

## Mandatory Multimodal Design Taste Handoff (Follow Strictly)
You have been provided both the full Taste Capsule Handoff Bundle (compiled specification + top anchor references' measured CSS tokens & user notes) AND the attached reference screenshots of those visual anchors.

Instructions:
1. Study the attached reference images to absorb their true whitespace proportion, color restraint, visual weight, and typographic pacing—not just the words.
2. Follow all Design Tokens, Webfont Fallback Safety Rules, Anti-Patterns, and Pre-Delivery Self-Check items strictly.
3. Respect Surface Adaptation for \`${task.archetype}\`: preserve the invariant aesthetic soul (canvas, ink hierarchy, flatness, accent restraint, typography clarity) while using layout & navigation ergonomics appropriate for \`${task.archetype}\`.
4. Do NOT copy brand names, logos, or literal copyrighted artwork from the reference screenshots—translate their aesthetic principles to "${task.title}".

<taste_handoff_bundle>
${capsule.handoffText}
</taste_handoff_bundle>`,
      images: capsule.images ?? [],
    };
  }

  throw new Error(`Unknown benchmark arm: ${arm}`);
}

/**
 * Extracts clean HTML5 source from an LLM response (handling optional markdown fences).
 */
export function extractHtmlDocument(rawText) {
  const text = String(rawText ?? '').trim();
  const fenced = text.match(/```(?:html)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  const doctypeIdx = candidate.search(/<!doctype\s+html/i);
  const htmlIdx = candidate.search(/<html[\s>]/i);
  const start = doctypeIdx >= 0 ? doctypeIdx : htmlIdx;
  const endMatch = candidate.match(/<\/html>/i);
  if (start >= 0 && endMatch) {
    return candidate.slice(start, endMatch.index + endMatch[0].length).trim();
  }
  if (start >= 0) return candidate.slice(start).trim();
  return candidate;
}
