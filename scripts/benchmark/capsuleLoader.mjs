import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  SyncIndexSchema,
  TasteCapsuleSchema,
  SyncedReferenceSchema,
  selectAnchorReferences,
  renderHandoffBundle,
} from '../../packages/core/dist/index.js';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

function mimeFromExt(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'image/webp';
}

async function readImagePart(absPath) {
  const stat = await fs.stat(absPath);
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_IMAGE_BYTES) return null;
  const buf = await fs.readFile(absPath);
  return {
    mimeType: mimeFromExt(absPath),
    base64: buf.toString('base64'),
    path: absPath,
    bytes: stat.size,
  };
}

/**
 * Extracts measurable audit rules from the capsule prompt text so the Chrome
 * deterministic auditor reflects the capsule's actual stated constraints.
 */
export function parseAuditExpectations(promptText) {
  const lower = promptText.toLowerCase();
  const hexes = [...new Set(promptText.match(/#[0-9a-fA-F]{6}\b/g) ?? [])].map((h) => h.toUpperCase());

  const forbidShadow =
    /box-shadow\s*:\s*none|must not apply any\s*`?box-shadow|no\s+drop\s+shadow|零投影|禁止.*投影/.test(lower);
  const forbidGradient =
    /no gradients|zero chromatic gradients|must not use[^\n]*gradient|禁止.*渐变/.test(lower);
  const forbidSongti =
    /songti|simsun|nsimsun|宋体/.test(lower);

  // Extract canvas hexes from palette rows or canvas mentions, falling back to light neutral defaults
  const canvasHexes = [];
  for (const line of promptText.split('\n')) {
    if (/canvas|画布|primary flat.*background/i.test(line)) {
      const lineHexes = line.match(/#[0-9a-fA-F]{6}\b/g);
      if (lineHexes) canvasHexes.push(...lineHexes.map((h) => h.toUpperCase()));
    }
  }

  // Extract max accent % (e.g., "≤ 5%" or "<= 10%")
  const accentPctMatch = promptText.match(/(?:≤|<=|below|under)\s*(\d{1,2})\s*%\s*(?:of\s*(?:ui|viewport)|面积)/i);
  const maxAccentRatio = accentPctMatch ? Math.min(0.25, Math.max(0.02, Number(accentPctMatch[1]) / 100)) : 0.08;

  // Extract min showcase whitespace % (e.g., "60%–75%" or ">= 55%")
  const wsMatch = promptText.match(/(?:≥|>=|at least|maintain)\s*(\d{2})\s*%\s*(?:–|-)?(?:\d{2}%)?\s*(?:open|background)?\s*(?:whitespace|留白)/i);
  const minShowcaseWhitespace = wsMatch ? Math.min(0.8, Math.max(0.4, Number(wsMatch[1]) / 100)) : 0.55;

  return {
    forbidShadow,
    forbidGradient,
    forbidSongti,
    canvasHexes: [...new Set(canvasHexes)],
    paletteHexes: hexes,
    maxAccentRatio,
    minShowcaseWhitespace,
  };
}

/**
 * Loads a Taste Capsule from either:
 *   1. A synced local Taste Agent directory (`--sync-dir ~/.taste-agent --capsule <id-or-name>`),
 *      mirroring `packages/mcp-server`'s exact handoff bundle + inline WebP anchor screenshots.
 *   2. A standalone compiled prompt markdown file (`--prompt path/to/TASTE.md`) with optional `--images`.
 */
export async function loadBenchmarkCapsule({
  syncDir,
  capsuleQuery,
  promptFile,
  imageFiles = [],
  target = 'ui_code',
  maxReferences = 3,
}) {
  if (promptFile) {
    const absPrompt = path.resolve(promptFile);
    const promptText = await fs.readFile(absPrompt, 'utf-8');
    const images = [];
    for (const imgPath of imageFiles.slice(0, maxReferences)) {
      const part = await readImagePart(path.resolve(imgPath)).catch(() => null);
      if (part) images.push(part);
    }
    const nameMatch = promptText.match(/^#\s+(.+?)(?:\s+[—-]\s+.*)?$/m);
    return {
      source: 'prompt_file',
      id: path.basename(absPrompt, path.extname(absPrompt)),
      name: nameMatch ? nameMatch[1].trim() : path.basename(absPrompt),
      promptText,
      handoffText: promptText,
      images,
      anchorReferences: [],
      auditExpectations: parseAuditExpectations(promptText),
    };
  }

  const baseDir = path.resolve(syncDir || process.env.TASTE_AGENT_DIR || path.join(os.homedir(), '.taste-agent'));
  const indexRaw = await fs.readFile(path.join(baseDir, 'index.json'), 'utf-8');
  const index = SyncIndexSchema.parse(JSON.parse(indexRaw));

  if (index.capsules.length === 0) {
    throw new Error(`同步目录 ${baseDir} 中没有已同步的审美胶囊。请先在插件工作台点击「同步到本地目录」。`);
  }

  let matched = index.capsules[0];
  if (capsuleQuery) {
    const q = capsuleQuery.toLowerCase();
    const found =
      index.capsules.find((c) => c.id === capsuleQuery) ||
      index.capsules.find((c) => c.name.toLowerCase().includes(q));
    if (!found) {
      const available = index.capsules.map((c) => `${c.name} (${c.id})`).join(', ');
      throw new Error(`找不到胶囊 "${capsuleQuery}"。可用胶囊：${available}`);
    }
    matched = found;
  }

  const capsuleRaw = await fs.readFile(path.join(baseDir, 'capsules', `${matched.id}.json`), 'utf-8');
  const capsule = TasteCapsuleSchema.parse(JSON.parse(capsuleRaw));
  const promptObj = capsule.compiledPrompts[target] || capsule.compiledPrompts.ui_code;
  if (!promptObj?.content) {
    throw new Error(`胶囊「${capsule.name}」还没有编译 ${target} 目标 Prompt。`);
  }

  // Load synced references belonging to this capsule
  const refIds = index.referenceIds ?? [];
  const allRefs = [];
  for (const id of refIds) {
    try {
      const raw = await fs.readFile(path.join(baseDir, 'references', `${id}.json`), 'utf-8');
      allRefs.push(SyncedReferenceSchema.parse(JSON.parse(raw)));
    } catch {
      // Skip incomplete synced references
    }
  }
  const memberIdSet = new Set(capsule.assetIds);
  const members = allRefs.filter((r) => memberIdSet.has(r.id) || r.capsuleIds.includes(capsule.id));
  const anchors = selectAnchorReferences(members, maxReferences);

  const images = [];
  for (const ref of anchors) {
    const rel = ref.mediaPaths?.[0];
    if (!rel) continue;
    const abs = path.resolve(baseDir, rel);
    if (!abs.startsWith(baseDir + path.sep)) continue;
    const part = await readImagePart(abs).catch(() => null);
    if (part) images.push({ ...part, refTitle: ref.title, refUrl: ref.sourceUrl || ref.canonicalUrl });
  }

  const handoffText = renderHandoffBundle(capsule, target, anchors, { maxReferences });

  return {
    source: 'sync_dir',
    syncDir: baseDir,
    id: capsule.id,
    name: capsule.name,
    promptText: promptObj.content,
    handoffText,
    images,
    anchorReferences: anchors.map((r) => ({
      id: r.id,
      title: r.title,
      sourceUrl: r.sourceUrl,
      surfaceArchetype: r.dna?.surfaceArchetype,
      aestheticAnchor: r.dna?.aestheticAnchor,
    })),
    auditExpectations: parseAuditExpectations(promptObj.content),
  };
}
