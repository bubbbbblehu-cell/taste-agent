#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  SyncedFeedFileSchema,
  SyncedReferenceSchema,
  SyncRecordIdSchema,
  PromptTargetSchema,
  SyncIndexSchema,
  TasteCapsuleSchema,
  renderHandoffBundle,
  selectAnchorReferences,
} from '@taste-agent/core';
import { z } from 'zod';

const BASE_DIR = path.resolve(process.env.TASTE_AGENT_DIR || path.join(os.homedir(), '.taste-agent'));
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;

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

const server = new McpServer({
  name: 'taste-agent',
  version: '0.2.0',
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

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[taste-agent-mcp] Fatal error:', err);
  process.exit(1);
});
