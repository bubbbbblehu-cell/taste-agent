#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ExternalFeedbackItemSchema,
  ExternalInboxItemSchema,
  ExternalRuleItemSchema,
  SafeFilenameSchema,
  SyncedFeedFileSchema,
  SyncedReferenceSchema,
  SyncRecordIdSchema,
  PromptTargetSchema,
  SyncIndexSchema,
  TasteCapsuleSchema,
  canonicalizeUrl,
  renderHandoffBundle,
  selectAnchorReferences,
  type ExternalRuleItem,
  type TasteCapsule,
} from '@taste-agent/core';
import { z } from 'zod';
import { runDeterministicCritique } from './audit.js';

type SyncedReference = z.infer<typeof SyncedReferenceSchema>;

const BASE_DIR = path.resolve(process.env.TASTE_AGENT_DIR || path.join(os.homedir(), '.taste-agent'));
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_INBOX_IMAGE_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

class UnsafePathError extends Error {}

/**
 * Resolves `<BASE_DIR>/<subdir>/<id>.json`, rejecting IDs that could escape
 * BASE_DIR (e.g. "../", absolute paths, separators).
 */
function resolveRecordPath(subdir: 'capsules' | 'references', id: string): string {
  if (!SyncRecordIdSchema.safeParse(id).success) throw new UnsafePathError(`Invalid id: ${JSON.stringify(id)}`);
  const resolved = path.resolve(BASE_DIR, subdir, `${id}.json`);
  if (!resolved.startsWith(path.join(BASE_DIR, subdir) + path.sep)) {
    throw new UnsafePathError(`Path escapes ${BASE_DIR}`);
  }
  return resolved;
}

function errorResult(text: string) {
  return { content: [{ type: 'text' as const, text }], isError: true };
}

async function readJsonFile<T>(
  filePath: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>
): Promise<T> {
  const safePath = await resolveExistingPath(filePath);
  const raw = await fs.readFile(safePath, 'utf-8');
  return schema.parse(JSON.parse(raw));
}

async function resolveExistingPath(filePath: string): Promise<string> {
  const [root, resolved] = await Promise.all([fs.realpath(BASE_DIR), fs.realpath(filePath)]);
  const relative = path.relative(root, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new UnsafePathError('File resolves outside the sync directory');
  }
  return resolved;
}

async function listReferenceFiles() {
  try {
    const index = await readJsonFile(path.join(BASE_DIR, 'index.json'), SyncIndexSchema).catch(() => undefined);
    const ids = index?.referenceIds ?? (await fs.readdir(
      await resolveExistingPath(path.join(BASE_DIR, 'references'))
    )).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));
    const items = [];
    for (const id of ids) {
      try {
        items.push(await readJsonFile(resolveRecordPath('references', id), SyncedReferenceSchema));
      } catch {
        // A damaged or partially synced reference should not block other results.
      }
    }
    return items;
  } catch {
    return [];
  }
}

async function localMediaPaths(paths: string[]): Promise<string[]> {
  const resolved = await Promise.all(paths.map((item) =>
    resolveExistingPath(path.join(BASE_DIR, item)).catch(() => undefined)
  ));
  return resolved.filter((item): item is string => item !== undefined);
}

async function readInlineImage(relativePath: string): Promise<{ type: 'image'; data: string; mimeType: string } | null> {
  try {
    const safePath = await resolveExistingPath(path.join(BASE_DIR, relativePath));
    const stat = await fs.stat(safePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_INLINE_IMAGE_BYTES) return null;
    const buf = await fs.readFile(safePath);
    const ext = path.extname(safePath).toLowerCase();
    const mimeType = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/webp';
    return { type: 'image', data: buf.toString('base64'), mimeType };
  } catch {
    return null;
  }
}

/**
 * Ensures `<BASE_DIR>/inbox` (and optional `media` subdir) exists and resolves strictly inside `BASE_DIR`.
 */
async function ensureSafeInboxDir(subdir?: 'media'): Promise<string> {
  await fs.mkdir(BASE_DIR, { recursive: true });
  const realRoot = await fs.realpath(BASE_DIR);
  const target = subdir ? path.join(realRoot, 'inbox', subdir) : path.join(realRoot, 'inbox');
  await fs.mkdir(target, { recursive: true });
  const realTarget = await fs.realpath(target);
  const rel = path.relative(realRoot, realTarget);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new UnsafePathError('Inbox directory resolves outside TASTE_AGENT_DIR');
  }
  return realTarget;
}

function makeSafeFilename(prefix: string, hint: string | undefined, ext: string): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'item';
  const cleanHint = (hint ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  const cleanExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  const candidate = [cleanPrefix, stamp, cleanHint || undefined, rand].filter(Boolean).join('-') + cleanExt;
  return SafeFilenameSchema.parse(candidate);
}

async function writeInboxJson(prefix: string, hint: string | undefined, payload: unknown): Promise<{ filename: string; fullPath: string }> {
  const inboxDir = await ensureSafeInboxDir();
  const filename = makeSafeFilename(prefix, hint, '.json');
  const fullPath = path.join(inboxDir, filename);
  if (!fullPath.startsWith(inboxDir + path.sep)) {
    throw new UnsafePathError('Inbox file escapes inbox directory');
  }
  await fs.writeFile(fullPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf-8', flag: 'wx' });
  return { filename, fullPath };
}

async function stageInboxImageFromPath(sourceImagePath: string, titleHint?: string): Promise<string> {
  const resolved = path.resolve(sourceImagePath);
  const stat = await fs.stat(resolved);
  if (!stat.isFile()) throw new Error('image_path must point to a regular file');
  if (stat.size === 0 || stat.size > MAX_INBOX_IMAGE_BYTES) {
    throw new Error(`Image size must be between 1 byte and ${MAX_INBOX_IMAGE_BYTES / (1024 * 1024)}MB`);
  }
  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    throw new Error(`Unsupported image extension "${ext}". Allowed: .png, .jpg, .jpeg, .webp, .gif`);
  }
  const mediaDir = await ensureSafeInboxDir('media');
  const filename = makeSafeFilename('img', titleHint, ext);
  const destPath = path.join(mediaDir, filename);
  if (!destPath.startsWith(mediaDir + path.sep)) {
    throw new UnsafePathError('Media file escapes inbox/media directory');
  }
  await fs.copyFile(resolved, destPath);
  return filename;
}

async function stageInboxImageFromBase64(
  rawBase64: string,
  mimeTypeHint?: string,
  titleHint?: string
): Promise<string> {
  const dataUrlMatch = rawBase64.trim().match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  const mime = (dataUrlMatch ? dataUrlMatch[1] : mimeTypeHint || 'image/png').toLowerCase();
  const b64 = dataUrlMatch ? dataUrlMatch[2] : rawBase64.trim();
  const ext =
    mime === 'image/jpeg' || mime === 'image/jpg'
      ? '.jpg'
      : mime === 'image/webp'
        ? '.webp'
        : mime === 'image/gif'
          ? '.gif'
          : '.png';
  const buf = Buffer.from(b64, 'base64');
  if (buf.length === 0 || buf.length > MAX_INBOX_IMAGE_BYTES) {
    throw new Error(`Decoded image size must be between 1 byte and ${MAX_INBOX_IMAGE_BYTES / (1024 * 1024)}MB`);
  }
  const mediaDir = await ensureSafeInboxDir('media');
  const filename = makeSafeFilename('img', titleHint, ext);
  const destPath = path.join(mediaDir, filename);
  if (!destPath.startsWith(mediaDir + path.sep)) {
    throw new UnsafePathError('Media file escapes inbox/media directory');
  }
  await fs.writeFile(destPath, buf, { flag: 'wx' });
  return filename;
}

async function listAllCapsules(): Promise<TasteCapsule[]> {
  try {
    const index = await readJsonFile(path.join(BASE_DIR, 'index.json'), SyncIndexSchema).catch(() => undefined);
    const ids =
      index?.capsules.map((c) => c.id) ??
      (await fs.readdir(await resolveExistingPath(path.join(BASE_DIR, 'capsules'))))
        .filter((name) => name.endsWith('.json'))
        .map((name) => name.slice(0, -5));
    const capsules: TasteCapsule[] = [];
    for (const id of ids) {
      try {
        capsules.push(await readJsonFile(resolveRecordPath('capsules', id), TasteCapsuleSchema));
      } catch {
        // Skip unreadable capsules gracefully.
      }
    }
    return capsules;
  } catch {
    return [];
  }
}

async function listPendingInboxRules(capsule?: TasteCapsule): Promise<ExternalRuleItem[]> {
  try {
    const inboxDir = await resolveExistingPath(path.join(BASE_DIR, 'inbox'));
    const names = (await fs.readdir(inboxDir)).filter((n) => n.endsWith('.json'));
    const rules: ExternalRuleItem[] = [];
    for (const name of names) {
      try {
        const parsed = ExternalRuleItemSchema.safeParse(
          JSON.parse(await fs.readFile(path.join(inboxDir, name), 'utf-8'))
        );
        if (!parsed.success) continue;
        const rule = parsed.data;
        if (!capsule) {
          rules.push(rule);
          continue;
        }
        const idMatch = rule.capsuleId && rule.capsuleId === capsule.id;
        const nameMatch =
          rule.capsuleName &&
          (capsule.name.toLowerCase().includes(rule.capsuleName.trim().toLowerCase()) ||
            rule.capsuleName.trim().toLowerCase().includes(capsule.name.toLowerCase()));
        const globalRule = !rule.capsuleId && !rule.capsuleName;
        if (idMatch || nameMatch || globalRule) rules.push(rule);
      } catch {
        // Ignore malformed or non-rule inbox entries.
      }
    }
    return rules;
  } catch {
    return [];
  }
}

const TASK_SYNONYM_GROUPS: string[][] = [
  ['showcase', 'portfolio', 'studio', 'gallery', 'exhibition', '作品集', '展示', '画廊', '展厅', '作品先出场', '首屏'],
  ['editorial', 'magazine', 'article', 'blog', 'reading', '编辑', '杂志', '专栏', '长文', '阅读', '排版'],
  ['product_app', 'workbench', 'dashboard', 'tool', 'saas', 'app', 'admin', '工作台', '工具', '后台', '应用', '表单', '列表'],
  ['dark', 'code', 'terminal', 'cyber', 'shader', 'ascii', 'motion', '暗黑', '代码', '终端', '实验', '动态'],
  ['illustration', 'hand-drawn', 'storybook', 'playful', 'bright', '手绘', '绘本', '插画', '明快', '可爱', '卡通'],
  ['minimal', 'clean', 'whitespace', 'flat', '极简', '留白', '扁平', '克制', '白底'],
];

function extractSearchTokens(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens = new Set<string>();
  for (const m of lower.matchAll(/[a-z0-9_-]{2,}/g)) {
    tokens.add(m[0]);
  }
  for (const m of lower.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const chunk = m[0];
    tokens.add(chunk);
    for (let i = 0; i < chunk.length - 1; i++) {
      tokens.add(chunk.slice(i, i + 2));
    }
  }
  // Expand with bilingual synonyms for better cross-language capsule matching
  for (const group of TASK_SYNONYM_GROUPS) {
    if (group.some((term) => lower.includes(term))) {
      for (const term of group) tokens.add(term);
    }
  }
  return [...tokens];
}

function scoreCapsuleForTask(
  capsule: TasteCapsule,
  memberRefs: SyncedReference[],
  tokens: string[],
  target: string,
  surfaceType?: string
): { score: number; matchedTerms: string[] } {
  const titleText = `${capsule.name} ${capsule.description ?? ''} ${capsule.constitution.positioning}`.toLowerCase();
  const bodyText = [
    ...capsule.constitution.principles.map((p) => p.text),
    ...capsule.constitution.antiPatterns.map((a) => a.text),
    ...memberRefs.flatMap((r) => [
      r.title,
      r.dna?.surfaceArchetype ?? '',
      r.dna?.aestheticAnchor ?? '',
      r.dna?.summary ?? '',
      ...(r.dna?.tags ?? []),
    ]),
  ]
    .join(' ')
    .toLowerCase();

  let score = 0;
  const matchedTerms: string[] = [];

  for (const tok of tokens) {
    if (titleText.includes(tok)) {
      score += 4;
      if (matchedTerms.length < 8) matchedTerms.push(tok);
    } else if (bodyText.includes(tok)) {
      score += 1.5;
      if (matchedTerms.length < 8) matchedTerms.push(tok);
    }
  }

  if (surfaceType) {
    const hasArchetype = memberRefs.some((r) => r.dna?.surfaceArchetype === surfaceType);
    if (hasArchetype) score += 6;
  }

  if (target === 'ui_code' && (capsule.primaryMedia === 'website' || capsule.primaryMedia === 'mixed')) {
    score += 3;
  } else if (target === 'video_gen' && (capsule.primaryMedia === 'video' || capsule.primaryMedia === 'mixed')) {
    score += 3;
  } else if (target === 'image_gen' && capsule.primaryMedia === 'mixed') {
    score += 3;
  }

  // Prefer capsules that already have compiled prompts for the requested target
  if (capsule.compiledPrompts?.[target as keyof typeof capsule.compiledPrompts]?.content) {
    score += 2;
  }

  // Slight boost for richer capsules
  score += Math.min(capsule.assetIds.length, 10) * 0.2;

  return { score: Math.round(score * 10) / 10, matchedTerms };
}

const server = new McpServer({
  name: 'taste-agent',
  version: '0.3.0',
});

server.tool(
  'list_taste_capsules',
  'List all personal Taste Capsules synced from Taste Agent.',
  {},
  async () => {
    const indexPath = path.join(BASE_DIR, 'index.json');
    try {
      const index = await readJsonFile(indexPath, SyncIndexSchema);
      return {
        content: [{ type: 'text', text: JSON.stringify(index, null, 2) }],
      };
    } catch {
      return {
        content: [
          {
            type: 'text',
            text: `No synced capsules found in ${BASE_DIR}. Open Taste Agent workbench and click "Sync to Local MCP Directory" first.`,
          },
        ],
      };
    }
  }
);

server.tool(
  'get_capsule_prompt',
  'Get the compiled aesthetic prompt, anti-patterns, measured CSS tokens, and inline reference screenshots for a specific Taste Capsule.',
  {
    capsule_id: z.string().describe('The Taste Capsule ID from list_taste_capsules'),
    target: PromptTargetSchema.default('ui_code').describe(
      'Target downstream workflow: ui_code | video_gen | image_gen | general'
    ),
    include_images: z.boolean().default(true).describe(
      'Include inline WebP reference screenshots for top anchor works so the agent can visually inspect proportions and restraint.'
    ),
    max_references: z.number().int().min(0).max(5).default(3).describe(
      'Maximum number of top visual anchor references to attach (0–5).'
    ),
  },
  async ({ capsule_id, target, include_images, max_references }) => {
    let capsulePath: string;
    try {
      capsulePath = resolveRecordPath('capsules', capsule_id);
    } catch (err) {
      if (err instanceof UnsafePathError) return errorResult(err.message);
      throw err;
    }
    try {
      const capsule = await readJsonFile(capsulePath, TasteCapsuleSchema);
      const memberRefs = [];
      for (const assetId of capsule.assetIds) {
        try {
          memberRefs.push(await readJsonFile(resolveRecordPath('references', assetId), SyncedReferenceSchema));
        } catch {
          // Skip missing or unsynced member references gracefully.
        }
      }

      const anchors = selectAnchorReferences(memberRefs, max_references);
      const mediaPathMap = new Map<string, string[]>();
      for (const ref of anchors) {
        mediaPathMap.set(ref.id, await localMediaPaths(ref.mediaPaths));
      }

      const handoff = renderHandoffBundle(capsule, target, anchors, {
        maxReferences: max_references,
        mediaPathOf: (ref) => mediaPathMap.get(ref.id) ?? [],
      });

      const content: ContentBlock[] = [{ type: 'text', text: handoff }];

      if (include_images) {
        for (const [idx, ref] of anchors.entries()) {
          const primaryPath = ref.mediaPaths[0];
          if (!primaryPath) continue;
          const img = await readInlineImage(primaryPath);
          if (!img) continue;
          content.push({
            type: 'text',
            text: `[Reference Image ${idx + 1}: ${ref.title}${ref.dna?.aestheticAnchor ? ` — ${ref.dna.aestheticAnchor}` : ''}]`,
          });
          content.push(img);
        }
      }

      return { content };
    } catch (error) {
      return errorResult(error instanceof UnsafePathError ? error.message : 'Capsule unavailable. Sync the workbench and try again.');
    }
  }
);

server.tool(
  'search_capsule_references',
  'Search saved website, image and video references by keyword, surface archetype (showcase/editorial/product_app/marketing/graphic), aesthetic anchor, color, or tag.',
  {
    query: z.string().describe('Search terms (mood, archetype, color, component, camera style, tag)'),
    capsule_id: z.string().optional().describe('Optional capsule ID to narrow the search'),
    limit: z.number().int().min(1).max(10).default(5),
  },
  async ({ query, capsule_id, limit }) => {
    const allAssets = await listReferenceFiles();
    const tokens = query
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    const scoped = capsule_id
      ? allAssets.filter((a) => a.capsuleIds.includes(capsule_id))
      : allAssets;

    const scored = scoped
      .map((asset) => {
        const haystack = [
          asset.title,
          asset.sourcePlatform,
          asset.mediaType,
          asset.dna?.surfaceArchetype ?? '',
          asset.dna?.aestheticAnchor ?? '',
          asset.userNote?.likes ?? '',
          asset.userNote?.dislikes ?? '',
          asset.dna?.summary ?? '',
          ...(asset.dna?.tags ?? []),
        ]
          .join(' ')
          .toLowerCase();

        const hits = tokens.reduce((acc, tok) => acc + (haystack.includes(tok) ? 1 : 0), 0);
        return { asset, hits };
      })
      .filter((entry) => entry.hits > 0 || tokens.length === 0)
      .sort((a, b) => b.hits - a.hits || (b.asset.dna?.aestheticScore ?? 0) - (a.asset.dna?.aestheticScore ?? 0))
      .slice(0, limit)
      .map(async ({ asset }) => ({
        id: asset.id,
        title: asset.title,
        mediaType: asset.mediaType,
        surfaceArchetype: asset.dna?.surfaceArchetype,
        aestheticAnchor: asset.dna?.aestheticAnchor,
        sourcePlatform: asset.sourcePlatform,
        canonicalUrl: asset.canonicalUrl,
        sourceUrl: asset.sourceUrl,
        mediaPaths: await localMediaPaths(asset.mediaPaths),
        summary: asset.dna?.summary,
        tags: asset.dna?.tags ?? [],
        userNote: asset.userNote,
      }));

    return {
      content: [{ type: 'text', text: JSON.stringify(await Promise.all(scored), null, 2) }],
    };
  }
);

server.tool(
  'get_reference_detail',
  'Read the full AestheticDNA, measured CSS tokens, notes, local paths, and inline screenshots of a saved reference.',
  {
    asset_id: z.string().describe('Asset ID returned by search_capsule_references'),
    include_images: z.boolean().default(true).describe('Include inline WebP screenshots for visual inspection.'),
  },
  async ({ asset_id, include_images }) => {
    let refPath: string;
    try {
      refPath = resolveRecordPath('references', asset_id);
    } catch (err) {
      if (err instanceof UnsafePathError) return errorResult(err.message);
      throw err;
    }
    try {
      const asset = await readJsonFile(refPath, SyncedReferenceSchema);
      const detail = { ...asset, mediaPaths: await localMediaPaths(asset.mediaPaths) };
      const content: ContentBlock[] = [{ type: 'text', text: JSON.stringify(detail, null, 2) }];

      if (include_images) {
        for (const [idx, rel] of asset.mediaPaths.slice(0, 3).entries()) {
          const img = await readInlineImage(rel);
          if (!img) continue;
          content.push({ type: 'text', text: `[Frame ${idx + 1} of ${asset.title}]` });
          content.push(img);
        }
      }

      return { content };
    } catch (error) {
      return errorResult(error instanceof UnsafePathError ? error.message : 'Reference unavailable. Sync the workbench and try again.');
    }
  }
);

server.tool(
  'get_taste_feed',
  'Read the latest synced Taste Feed discoveries (high-taste references matched to your Taste Capsules) along with inline WebP preview images.',
  {
    status: z.enum(['pending', 'all']).default('pending').describe('Filter candidates by status (default: pending unread picks).'),
    limit: z.number().int().min(1).max(20).default(8).describe('Maximum number of Taste Feed candidates to return.'),
    include_images: z.boolean().default(true).describe('Include inline WebP preview thumbnails for visual inspection.'),
  },
  async ({ status, limit, include_images }) => {
    const feedPath = path.join(BASE_DIR, 'feed.json');
    try {
      const feed = await readJsonFile(feedPath, SyncedFeedFileSchema);
      const filtered = feed.candidates
        .filter((c) => (status === 'all' ? true : c.status === 'pending'))
        .slice(0, limit);

      const items = await Promise.all(
        filtered.map(async (c) => ({
          id: c.id,
          mode: c.mode,
          status: c.status,
          title: c.title,
          url: c.url,
          canonicalUrl: c.canonicalUrl,
          sourceName: c.sourceName,
          matchScore: c.matchScore,
          reason: c.reason,
          matchedPrinciples: c.matchedPrinciples,
          surfaceArchetype: c.surfaceArchetype,
          targetCapsuleId: c.targetCapsuleId,
          mediaPath: c.mediaPath ? (await localMediaPaths([c.mediaPath]))[0] : undefined,
        }))
      );

      const content: ContentBlock[] = [
        {
          type: 'text',
          text: JSON.stringify(
            {
              updatedAt: feed.updatedAt,
              count: items.length,
              inboxHint: path.join(BASE_DIR, 'inbox'),
              candidates: items,
            },
            null,
            2
          ),
        },
      ];

      if (include_images) {
        for (const [idx, c] of filtered.entries()) {
          if (!c.mediaPath) continue;
          const img = await readInlineImage(c.mediaPath);
          if (!img) continue;
          content.push({
            type: 'text',
            text: `[Taste Feed #${idx + 1}: ${c.title} (${c.matchScore}/10) — ${c.url}]`,
          });
          content.push(img);
        }
      }

      return { content };
    } catch (error) {
      if (error instanceof UnsafePathError) return errorResult(error.message);
      return {
        content: [
          {
            type: 'text',
            text: `No synced Taste Feed found in ${BASE_DIR}. Open Taste Agent workbench, run Discover in Taste Feed, and click "Sync to Local MCP".`,
          },
        ],
      };
    }
  }
);

server.tool(
  'critique_output',
  'Render a local webpage (http://localhost:* or local .html file) in real headless Chrome (1440x900), run deterministic DOM & pixel aesthetic checks against a Taste Capsule, and return exact CSS selector violations plus side-by-side rendered & reference screenshots for iterative revision (max 3 attempts).',
  {
    capsule_id: z.string().describe('Target Taste Capsule ID from list_taste_capsules'),
    target_url: z
      .string()
      .describe('Local preview URL (http://localhost:* / http://127.0.0.1:*) or absolute path to a local .html file'),
    surface_type: z
      .enum(['showcase', 'editorial', 'product_app', 'marketing'])
      .default('showcase')
      .describe('Surface archetype of the page being audited so H1 scale & whitespace thresholds adapt properly'),
    attempt: z
      .number()
      .int()
      .min(1)
      .max(3)
      .default(1)
      .describe('Current revision attempt (1..3); stops auto-revision loop after attempt 3'),
    include_images: z
      .boolean()
      .default(true)
      .describe('Include rendered 1440x900 PNG screenshot and top 2 capsule anchor screenshots side-by-side'),
  },
  async ({ capsule_id, target_url, surface_type, attempt, include_images }) => {
    let capsulePath: string;
    try {
      capsulePath = resolveRecordPath('capsules', capsule_id);
    } catch (err) {
      if (err instanceof UnsafePathError) return errorResult(err.message);
      throw err;
    }

    try {
      const capsule = await readJsonFile(capsulePath, TasteCapsuleSchema);
      const result = await runDeterministicCritique({
        capsule,
        targetUrl: target_url,
        surfaceType: surface_type,
        attempt,
        maxAttempts: 3,
      });

      const lockedAntiPatterns = capsule.constitution.antiPatterns
        .filter((a) => a.pinned)
        .map((a) => a.text);

      const report = {
        capsuleName: capsule.name,
        passed: result.passed,
        score: result.score,
        maxScore: result.maxScore,
        attempt: result.attempt,
        maxAttempts: result.maxAttempts,
        nextAction: result.nextAction,
        instruction:
          result.nextAction === 'PASS'
            ? 'Audit PASSED. Also visually verify the rendered screenshot below against the capsule reference anchors, then deliver to the user with the concise score summary.'
            : result.nextAction === 'REVISE_AND_RECHECK'
              ? `Audit FAILED on attempt ${result.attempt}/${result.maxAttempts}. Fix every critical violation and visual discrepancy listed in violations[], then call critique_output again with attempt=${result.attempt + 1}.`
              : 'Reached max 3 auto-revision attempts with remaining violations. Stop revising, show the user the remaining violations and rendered screenshot, and ask for direction.',
        surfaceType: result.surfaceType,
        metrics: result.metrics,
        violations: result.violations,
        lockedAntiPatterns,
      };

      const content: ContentBlock[] = [{ type: 'text', text: JSON.stringify(report, null, 2) }];

      if (include_images) {
        content.push({
          type: 'text',
          text: `[Rendered Output (1440x900) — Attempt ${result.attempt}/${result.maxAttempts}, Score ${result.score}/100]`,
        });
        content.push({ type: 'image', data: result.viewportPngBase64, mimeType: 'image/png' });

        // Attach up to 2 visual anchors from the capsule for side-by-side visual drift check
        const allRefs = await listReferenceFiles();
        const members = allRefs.filter(
          (r) => capsule.assetIds.includes(r.id) || r.capsuleIds.includes(capsule.id)
        );
        const anchors = selectAnchorReferences(members, 2);
        for (const [idx, ref] of anchors.entries()) {
          const rel = ref.mediaPaths[0];
          if (!rel) continue;
          const img = await readInlineImage(rel);
          if (!img) continue;
          content.push({
            type: 'text',
            text: `[Capsule Reference Anchor #${idx + 1}: ${ref.title}]`,
          });
          content.push(img);
        }
      }

      return { content };
    } catch (error) {
      return errorResult(
        error instanceof Error ? error.message : 'critique_output failed. Ensure Chrome is installed and target_url is local.'
      );
    }
  }
);

server.tool(
  'recall_taste_for_task',
  'One-shot aesthetic memory recall for a design/coding/generation task: automatically picks the best matching Taste Capsule, returns its compiled prompt, locked Anti-Patterns, any recent conversational rules waiting in inbox, top matching references, and inline WebP anchor screenshots.',
  {
    task: z.string().min(2).max(600).describe('Short description of the page, product, or visual you are about to create'),
    target: PromptTargetSchema.default('ui_code').describe('Downstream target: ui_code | video_gen | image_gen | general'),
    surface_type: z
      .enum(['showcase', 'editorial', 'product_app', 'marketing', 'graphic'])
      .optional()
      .describe('Optional surface archetype hint to bias capsule selection'),
    include_images: z.boolean().default(true).describe('Include inline WebP anchor screenshots for visual grounding'),
    max_references: z.number().int().min(0).max(5).default(3).describe('Max anchor screenshots to attach (0–5)'),
  },
  async ({ task, target, surface_type, include_images, max_references }) => {
    const capsules = await listAllCapsules();
    if (capsules.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: `No synced Taste Capsules found in ${BASE_DIR}. Open Taste Agent workbench and click "Sync to Local MCP" first.`,
          },
        ],
      };
    }

    const allRefs = await listReferenceFiles();
    const tokens = extractSearchTokens(task);

    const ranked = capsules
      .map((capsule) => {
        const members = allRefs.filter(
          (r) => capsule.assetIds.includes(r.id) || r.capsuleIds.includes(capsule.id)
        );
        const { score, matchedTerms } = scoreCapsuleForTask(capsule, members, tokens, target, surface_type);
        return { capsule, members, score, matchedTerms };
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.capsule.assetIds.length - a.capsule.assetIds.length ||
          b.capsule.updatedAt.localeCompare(a.capsule.updatedAt)
      );

    const top = ranked[0]!;
    const anchors = selectAnchorReferences(top.members, max_references);
    const mediaPathMap = new Map<string, string[]>();
    for (const ref of anchors) {
      mediaPathMap.set(ref.id, await localMediaPaths(ref.mediaPaths));
    }

    const handoff = renderHandoffBundle(top.capsule, target, anchors, {
      maxReferences: max_references,
      mediaPathOf: (ref) => mediaPathMap.get(ref.id) ?? [],
    });

    const pendingRules = await listPendingInboxRules(top.capsule);
    const lockedAntiPatterns = top.capsule.constitution.antiPatterns
      .filter((a) => a.pinned)
      .map((a) => a.text);

    const summary = {
      selectedCapsule: {
        id: top.capsule.id,
        name: top.capsule.name,
        primaryMedia: top.capsule.primaryMedia,
        score: top.score,
        matchedTerms: top.matchedTerms,
        assetCount: top.members.length,
      },
      alternatives: ranked.slice(1, 4).map((r) => ({
        id: r.capsule.id,
        name: r.capsule.name,
        score: r.score,
        assetCount: r.members.length,
      })),
      lockedAntiPatterns,
      recentConversationalRules: pendingRules.map((r) => ({
        ruleType: r.ruleType,
        text: r.text,
        pinned: r.pinned,
        sourceLabel: r.sourceLabel,
      })),
      nextStepReminder:
        target === 'ui_code'
          ? `After building the UI, run critique_output(capsule_id="${top.capsule.id}", target_url=..., surface_type="${surface_type ?? 'showcase'}", attempt=1) to verify compliance.`
          : undefined,
    };

    const content: ContentBlock[] = [
      { type: 'text', text: JSON.stringify(summary, null, 2) },
      { type: 'text', text: handoff },
    ];

    if (include_images) {
      for (const [idx, ref] of anchors.entries()) {
        const primaryPath = ref.mediaPaths[0];
        if (!primaryPath) continue;
        const img = await readInlineImage(primaryPath);
        if (!img) continue;
        content.push({
          type: 'text',
          text: `[Reference Anchor ${idx + 1}: ${ref.title}${ref.dna?.aestheticAnchor ? ` — ${ref.dna.aestheticAnchor}` : ''}]`,
        });
        content.push(img);
      }
    }

    return { content };
  }
);

server.tool(
  'save_taste_reference',
  'Save a design reference (website URL, local image file, or base64 screenshot) with likes/dislikes notes into TASTE_AGENT_DIR/inbox/ so Taste Agent workbench absorbs it automatically on next sync.',
  {
    title: z.string().min(1).max(200).describe('Concise descriptive title for the reference'),
    url: z.string().url().optional().describe('Optional source website URL (if provided without image, Taste Agent will capture full viewport & CSS tokens)'),
    media_type: z.enum(['website', 'image']).optional().describe('Explicit media type (defaults to website when url is provided without image, otherwise image)'),
    image_path: z.string().optional().describe('Optional local path to an image/screenshot (.png/.jpg/.webp/.gif, <= 10MB) to copy into inbox/media/'),
    image_base64: z.string().optional().describe('Optional base64 or data URL image payload (<= 10MB)'),
    image_mime_type: z.string().optional().describe('Optional MIME type when using raw image_base64 (default image/png)'),
    likes: z.string().max(600).optional().describe('What the user liked or wants to remember'),
    dislikes: z.string().max(600).optional().describe('Optional anti-pattern or dislike note'),
    capsule_id: z.string().max(128).optional().describe('Optional target Taste Capsule ID'),
    capsule_name: z.string().max(120).optional().describe('Optional target Taste Capsule name'),
    source_label: z.string().max(80).default('Codex').describe('Origin label (default: Codex)'),
  },
  async ({
    title,
    url,
    media_type,
    image_path,
    image_base64,
    image_mime_type,
    likes,
    dislikes,
    capsule_id,
    capsule_name,
    source_label,
  }) => {
    try {
      if (!url && !image_path && !image_base64) {
        return errorResult('Provide at least one of url, image_path, or image_base64.');
      }

      let imageFile: string | undefined;
      if (image_path) {
        imageFile = await stageInboxImageFromPath(image_path, title);
      } else if (image_base64) {
        imageFile = await stageInboxImageFromBase64(image_base64, image_mime_type, title);
      }

      const resolvedMediaType = media_type ?? (url && !imageFile ? 'website' : 'image');

      const payload = ExternalInboxItemSchema.parse({
        kind: 'asset',
        title: title.trim(),
        url,
        mediaType: resolvedMediaType,
        imageFile,
        likes: likes?.trim() || undefined,
        dislikes: dislikes?.trim() || undefined,
        capsuleId: capsule_id?.trim() || undefined,
        capsuleName: capsule_name?.trim() || undefined,
        sourceLabel: source_label.trim() || 'Codex',
        createdAt: new Date().toISOString(),
      });

      const written = await writeInboxJson('asset', title, payload);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: true,
                queuedFile: written.filename,
                imageFile: payload.imageFile,
                mediaType: payload.mediaType,
                capsuleName: payload.capsuleName,
                message: 'Queued into inbox/. Taste Agent workbench will absorb it automatically on next sync.',
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : 'Failed to save taste reference into inbox/.');
    }
  }
);

server.tool(
  'record_taste_feedback',
  'Record a like (saved), skip, or dislike (anti-pattern) verdict on a URL into TASTE_AGENT_DIR/inbox/ so Taste Feed learns what to boost or avoid.',
  {
    url: z.string().min(1).describe('URL of the reference being rated'),
    title: z.string().min(1).max(200).optional().describe('Optional title of the reference'),
    verdict: z.enum(['saved', 'skipped', 'disliked']).describe('User verdict'),
    reason: z.string().max(240).optional().describe('Concrete reason (especially useful for disliked items)'),
    capsule_id: z.string().max(128).optional().describe('Optional related capsule ID'),
    tags: z.array(z.string()).max(10).default([]).describe('Optional style tags'),
    source_label: z.string().max(80).default('Codex').describe('Origin label (default: Codex)'),
  },
  async ({ url, title, verdict, reason, capsule_id, tags, source_label }) => {
    try {
      const canonical = canonicalizeUrl(url.trim()) ?? url.trim();
      const payload = ExternalFeedbackItemSchema.parse({
        kind: 'feedback',
        canonicalUrl: canonical,
        title: (title?.trim() || canonical).slice(0, 200),
        verdict,
        reason: reason?.trim() || undefined,
        capsuleId: capsule_id?.trim() || undefined,
        tags,
        sourceLabel: source_label.trim() || 'Codex',
        createdAt: new Date().toISOString(),
      });

      const written = await writeInboxJson('feedback', title || verdict, payload);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: true,
                queuedFile: written.filename,
                canonicalUrl: payload.canonicalUrl,
                verdict: payload.verdict,
                reason: payload.reason,
                message: 'Feedback queued into inbox/. Taste Agent workbench will apply it to curatorFeedback on next sync.',
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : 'Failed to record taste feedback.');
    }
  }
);

server.tool(
  'remember_taste_rule',
  'Persist a conversational aesthetic preference (principle) or hard ban (anti_pattern) into TASTE_AGENT_DIR/inbox/ so it is immediately recalled by recall_taste_for_task and automatically absorbed as a user-authored rule into the target Taste Capsule on next workbench sync.',
  {
    rule_type: z.enum(['principle', 'anti_pattern']).describe('principle = positive rule to follow; anti_pattern = hard ban to avoid'),
    text: z.string().trim().min(2).max(400).describe('Concrete, verifiable aesthetic rule (avoid vague adjectives)'),
    capsule_id: z.string().max(128).optional().describe('Optional target Taste Capsule ID'),
    capsule_name: z.string().max(120).optional().describe('Optional target Taste Capsule name (matched against synced capsules)'),
    pinned: z.boolean().default(false).describe('Lock this rule so future recompilations never overwrite it'),
    evidence: z.string().max(300).optional().describe('Optional context/reason why the user asked to remember this rule'),
    source_label: z.string().max(80).default('Codex').describe('Origin label (default: Codex)'),
  },
  async ({ rule_type, text, capsule_id, capsule_name, pinned, evidence, source_label }) => {
    try {
      let resolvedCapsuleId = capsule_id?.trim() || undefined;
      let resolvedCapsuleName = capsule_name?.trim() || undefined;

      // Best-effort match against synced capsules so we resolve the exact ID immediately
      const capsules = await listAllCapsules();
      if (resolvedCapsuleId) {
        const found = capsules.find((c) => c.id === resolvedCapsuleId);
        if (found) resolvedCapsuleName = found.name;
      } else if (resolvedCapsuleName) {
        const needle = resolvedCapsuleName.toLowerCase();
        const found =
          capsules.find((c) => c.name.toLowerCase() === needle) ??
          capsules.find((c) => c.name.toLowerCase().includes(needle) || needle.includes(c.name.toLowerCase()));
        if (found) {
          resolvedCapsuleId = found.id;
          resolvedCapsuleName = found.name;
        }
      }

      const payload = ExternalRuleItemSchema.parse({
        kind: 'rule',
        ruleType: rule_type,
        text: text.trim(),
        capsuleId: resolvedCapsuleId,
        capsuleName: resolvedCapsuleName,
        pinned,
        evidence: evidence?.trim() || undefined,
        sourceLabel: source_label.trim() || 'Codex',
        createdAt: new Date().toISOString(),
      });

      const written = await writeInboxJson('rule', rule_type, payload);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: true,
                queuedFile: written.filename,
                ruleType: payload.ruleType,
                text: payload.text,
                pinned: payload.pinned,
                targetCapsule: resolvedCapsuleName
                  ? { id: resolvedCapsuleId, name: resolvedCapsuleName }
                  : 'global / first matching capsule on sync',
                message:
                  'Rule saved into inbox/. recall_taste_for_task will recall it immediately, and Taste Agent workbench will absorb it into the capsule constitution as a user-authored rule on next sync.',
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (error) {
      return errorResult(error instanceof Error ? error.message : 'Failed to remember taste rule.');
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[taste-agent-mcp] Fatal error:', err);
  process.exit(1);
});
