import { useState } from 'react';
import {
  AssetItemSchema,
  TasteCapsuleSchema,
  appendPromptVersion,
  type AssetItem,
  type TasteCapsule,
} from '@taste-agent/core';
import { db } from '../storage/db';
import { Button } from './ui';

const DEBUG_ASSET_ID = 'debug-asset-sample';
const DEBUG_CAPSULE_ID = 'debug-capsule-sample';
const DEBUG_COVER_KEY = `${DEBUG_ASSET_ID}:frame:0`;
const DEBUG_PALETTE = ['#fbfaf8', '#1a1917', '#b4441c'];

interface ReadBack {
  label: string;
  value: unknown;
  error: string | null;
}

async function renderCover(): Promise<Blob> {
  const canvas = new OffscreenCanvas(480, 300);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = DEBUG_PALETTE[0];
  ctx.fillRect(0, 0, 480, 300);
  ctx.fillStyle = DEBUG_PALETTE[1];
  ctx.fillRect(40, 60, 260, 22);
  ctx.fillRect(40, 96, 180, 10);
  ctx.fillStyle = DEBUG_PALETTE[2];
  ctx.fillRect(40, 140, 96, 28);
  return canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
}

function buildSamples(): { asset: AssetItem; capsule: TasteCapsule } {
  const now = new Date().toISOString();
  const v1 = appendPromptVersion(undefined, '# 示例 Prompt v1\n- 主色仅 1 个低饱和强调色', { now });
  const v2 = appendPromptVersion(v1, '# 示例 Prompt v2\n- 主色仅 1 个低饱和强调色\n- 标题/正文字号比 ≥ 2.4', {
    now,
  });

  const asset = AssetItemSchema.parse({
    id: DEBUG_ASSET_ID,
    sourcePlatform: 'web',
    mediaType: 'website',
    canonicalUrl: 'https://taste-agent.local/debug-sample',
    title: '调试示例素材',
    author: 'Taste Agent',
    capturedAt: now,
    localMedia: { coverBlobKey: DEBUG_COVER_KEY, frameBlobKeys: [DEBUG_COVER_KEY] },
    rawWebTokens: {
      fonts: { heading: ['Inter'], body: ['Inter', 'PingFang SC'] },
      colors: { background: [DEBUG_PALETTE[0]], text: [DEBUG_PALETTE[1]], accent: [DEBUG_PALETTE[2]] },
      radii: ['6px'],
      shadows: [],
      maxWidth: '1180px',
    },
    userNote: { likes: '大留白、单一强调色', dislikes: '卡片重阴影' },
    status: 'ready',
    dna: {
      domain: 'web_ui',
      summary: '暖白底、墨黑字、单一砖红强调色的克制排版。',
      palette: [
        { hex: DEBUG_PALETTE[0], role: 'bg', weight: 0.8 },
        { hex: DEBUG_PALETTE[1], role: 'text', weight: 0.15 },
        { hex: DEBUG_PALETTE[2], role: 'accent', weight: 0.05 },
      ],
      visualTraits: { density: 'airy', contrast: 'medium', typographyMood: '无衬线、紧字距标题' },
      inferredAntiPatterns: ['紫蓝渐变', '多层发光阴影'],
      tags: ['minimal', 'editorial'],
      aestheticScore: 8,
    },
    capsuleIds: [DEBUG_CAPSULE_ID],
  } satisfies AssetItem);

  const capsule = TasteCapsuleSchema.parse({
    id: DEBUG_CAPSULE_ID,
    name: '调试示例胶囊',
    description: '用于验证 TasteCapsule 写入与读取的示例数据。',
    primaryMedia: 'website',
    assetIds: [DEBUG_ASSET_ID],
    constitution: {
      positioning: '暖白底上的高对比墨黑排版，仅用一个低饱和强调色。',
      principles: [
        { id: 'p1', text: '标题与正文字号比 ≥ 2.4', pinned: true },
        { id: 'p2', text: '留白占屏比 ≥ 40%', pinned: false },
      ],
      antiPatterns: [{ id: 'a1', text: '禁止紫蓝渐变与霓虹发光阴影', pinned: true }],
      tokenSummary: { palette: DEBUG_PALETTE, typographyNotes: 'Inter / PingFang SC' },
    },
    compiledPrompts: { ui_code: v2 },
    promptLanguage: 'en',
    distilledAssetIds: [DEBUG_ASSET_ID],
    updatedAt: now,
  } satisfies TasteCapsule);

  return { asset, capsule };
}

function describeError(err: unknown): string {
  if (err && typeof err === 'object' && 'issues' in err) {
    return JSON.stringify((err as { issues: unknown }).issues, null, 2);
  }
  return err instanceof Error ? err.message : String(err);
}

async function readBack(): Promise<ReadBack[]> {
  const [asset, capsule] = await Promise.all([db.assets.get(DEBUG_ASSET_ID), db.capsules.get(DEBUG_CAPSULE_ID)]);
  const check = (label: string, value: unknown, schema: typeof AssetItemSchema | typeof TasteCapsuleSchema) => {
    if (value === undefined) return { label, value, error: '数据库中没有这条记录' };
    const parsed = schema.safeParse(value);
    return { label, value, error: parsed.success ? null : describeError(parsed.error) };
  };
  return [check('AssetItem', asset, AssetItemSchema), check('TasteCapsule', capsule, TasteCapsuleSchema)];
}

export function DebugPanel() {
  const [results, setResults] = useState<ReadBack[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = (task: () => Promise<string>) => async () => {
    setBusy(true);
    try {
      setStatus(await task());
    } catch (err) {
      setStatus(`失败：${describeError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const writeAndRead = run(async () => {
    const { asset, capsule } = buildSamples();
    const cover = await renderCover();
    await db.transaction('rw', db.assets, db.capsules, db.blobs, async () => {
      await db.blobs.put({
        key: DEBUG_COVER_KEY,
        mimeType: 'image/webp',
        blob: cover,
        width: 480,
        height: 300,
        createdAt: asset.capturedAt,
      });
      await db.assets.put(asset);
      await db.capsules.put(capsule);
    });
    setResults(await readBack());
    return '已通过 Schema 校验并写入，下方为从 IndexedDB 读回的内容。';
  });

  const readOnly = run(async () => {
    setResults(await readBack());
    return '已从 IndexedDB 读取。';
  });

  const clear = run(async () => {
    await db.transaction('rw', db.assets, db.capsules, db.blobs, async () => {
      await db.assets.delete(DEBUG_ASSET_ID);
      await db.capsules.delete(DEBUG_CAPSULE_ID);
      await db.blobs.where('key').startsWith(`${DEBUG_ASSET_ID}:`).delete();
    });
    setResults(null);
    return '示例数据已清除，其他素材不受影响。';
  });

  return (
    <details className="group border-t border-line py-8">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-[15px] font-medium tracking-tight">
        <span className="text-[10px] text-faint transition-transform group-open:rotate-90">▶</span>
        开发者调试
      </summary>

      <div className="mt-4 max-w-[760px]">
        <p className="text-[13px] leading-6 text-muted">
          写入一条完整结构的示例素材和示例胶囊（id 以 <code className="font-mono text-xs">debug-</code> 开头），写入前用
          core 的 Zod Schema 校验，写入后从 IndexedDB 读回并再次校验。示例素材会出现在收件箱里，用完可清除。
        </p>

        <div className="mt-5 flex gap-1">
          <Button variant="primary" disabled={busy} onClick={writeAndRead}>写入并读回</Button>
          <Button disabled={busy} onClick={readOnly}>仅读取</Button>
          <Button variant="ghost" disabled={busy} onClick={clear}>清除示例数据</Button>
        </div>

        {status && <p className="mt-4 text-xs leading-5 text-muted">{status}</p>}

        {results?.map((r) => (
          <div key={r.label} className="mt-6">
            <div className="flex items-baseline gap-3">
              <span className="text-[13px] font-medium">{r.label}</span>
              <span className={['text-xs', r.error ? 'text-accent' : 'text-ok'].join(' ')}>
                {r.error ? 'Schema 校验未通过' : 'Schema 校验通过'}
              </span>
            </div>
            {r.error && (
              <pre className="mt-2 max-h-40 overflow-auto rounded-[3px] border border-accent/30 p-4 font-mono text-[11px] leading-5 text-accent">
                {r.error}
              </pre>
            )}
            {r.value !== undefined && (
              <pre className="mt-2 max-h-80 overflow-auto rounded-[3px] border border-line bg-sunken p-4 font-mono text-[11px] leading-5 text-ink">
                {JSON.stringify(r.value, null, 2)}
              </pre>
            )}
          </div>
        ))}
      </div>
    </details>
  );
}
