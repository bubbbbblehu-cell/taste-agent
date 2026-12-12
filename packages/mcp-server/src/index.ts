#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  SyncedReferenceSchema,
  SyncRecordIdSchema,
  PromptTargetSchema,
  SyncIndexSchema,
  TasteCapsuleSchema,
  renderCapsuleMarkdown,
} from '@taste-agent/core';
import { z } from 'zod';

const BASE_DIR = path.resolve(process.env.TASTE_AGENT_DIR || path.join(os.homedir(), '.taste-agent'));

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

const server = new McpServer({
  name: 'taste-agent',
  version: '0.1.0',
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
  'Get the compiled aesthetic prompt and anti-patterns for a specific Taste Capsule and target agent.',
  {
    capsule_id: z.string().describe('The Taste Capsule ID from list_taste_capsules'),
    target: PromptTargetSchema.default('ui_code').describe(
      'Target downstream workflow: ui_code | video_gen | image_gen | general'
    ),
  },
  async ({ capsule_id, target }) => {
    let capsulePath: string;
    try {
      capsulePath = resolveRecordPath('capsules', capsule_id);
    } catch (err) {
      if (err instanceof UnsafePathError) return errorResult(err.message);
      throw err;
    }
    try {
      const capsule = await readJsonFile(capsulePath, TasteCapsuleSchema);
      return { content: [{ type: 'text', text: renderCapsuleMarkdown(capsule, target) }] };
    } catch (error) {
      return errorResult(error instanceof UnsafePathError ? error.message : 'Capsule unavailable. Sync the workbench and try again.');
    }
  }
);

server.tool(
  'search_capsule_references',
  'Search saved website, image and video references by keyword, mood, color, or tag.',
  {
    query: z.string().describe('Search terms (mood, color, component, camera style, tag)'),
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
      .sort((a, b) => b.hits - a.hits)
      .slice(0, limit)
      .map(async ({ asset }) => ({
        id: asset.id,
        title: asset.title,
        mediaType: asset.mediaType,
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
  'Read the full AestheticDNA, CSS tokens, notes, and local image paths of a saved reference.',
  {
    asset_id: z.string().describe('Asset ID returned by search_capsule_references'),
  },
  async ({ asset_id }) => {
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
      return { content: [{ type: 'text', text: JSON.stringify(detail, null, 2) }] };
    } catch (error) {
      return errorResult(error instanceof UnsafePathError ? error.message : 'Reference unavailable. Sync the workbench and try again.');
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
