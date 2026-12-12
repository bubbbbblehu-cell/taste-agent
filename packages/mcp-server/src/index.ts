#!/usr/bin/env node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  AssetItemSchema,
  PromptTargetSchema,
  SyncIndexSchema,
  TasteCapsuleSchema,
  renderCapsuleMarkdown,
  type AssetItem,
} from '@taste-agent/core';
import { z } from 'zod';

const BASE_DIR = path.resolve(process.env.TASTE_AGENT_DIR || path.join(os.homedir(), '.taste-agent'));

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

class UnsafePathError extends Error {}

/**
 * Resolves `<BASE_DIR>/<subdir>/<id>.json`, rejecting IDs that could escape
 * BASE_DIR (e.g. "../", absolute paths, separators).
 */
function resolveRecordPath(subdir: 'capsules' | 'references', id: string): string {
  if (!SAFE_ID.test(id)) throw new UnsafePathError(`Invalid id: ${JSON.stringify(id)}`);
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
  const raw = await fs.readFile(filePath, 'utf-8');
  return schema.parse(JSON.parse(raw));
}

async function listReferenceFiles(): Promise<AssetItem[]> {
  const refsDir = path.join(BASE_DIR, 'references');
  try {
    const entries = await fs.readdir(refsDir);
    const items: AssetItem[] = [];
    for (const file of entries) {
      if (!file.endsWith('.json')) continue;
      try {
        const item = await readJsonFile(path.join(refsDir, file), AssetItemSchema);
        items.push(item);
      } catch {
        // Ignore malformed reference files instead of crashing search
      }
    }
    return items;
  } catch {
    return [];
  }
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
    const capsule = await readJsonFile(capsulePath, TasteCapsuleSchema);
    const prompt = renderCapsuleMarkdown(capsule, target);
    return {
      content: [{ type: 'text', text: prompt }],
    };
  }
);

server.tool(
  'search_capsule_references',
  'Search saved website and video references by keyword, mood, color, or tag.',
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
      .map(({ asset }) => ({
        id: asset.id,
        title: asset.title,
        mediaType: asset.mediaType,
        sourcePlatform: asset.sourcePlatform,
        canonicalUrl: asset.canonicalUrl,
        summary: asset.dna?.summary,
        tags: asset.dna?.tags ?? [],
        userNote: asset.userNote,
      }));

    return {
      content: [{ type: 'text', text: JSON.stringify(scored, null, 2) }],
    };
  }
);

server.tool(
  'get_reference_detail',
  'Read the full AestheticDNA, real CSS tokens, and user notes of a single saved reference.',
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
    const asset = await readJsonFile(refPath, AssetItemSchema);
    return {
      content: [{ type: 'text', text: JSON.stringify(asset, null, 2) }],
    };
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
