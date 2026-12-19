import {
  ExternalFeedbackItemSchema,
  ExternalInboxItemSchema,
  ExternalRuleItemSchema,
  SyncIndexSchema,
  SyncRecordIdSchema,
  SyncedFeedFileSchema,
  SyncedReferenceSchema,
  TasteCapsuleSchema,
  canonicalizeUrl,
  renderHandoffBundle,
  type AssetItem,
  type CuratorCandidate,
  type CuratorFeedback,
  type PromptTarget,
  type SyncIndex,
  type SyncedFeedCandidate,
  type TasteCapsule,
} from '@taste-agent/core';
import { kickBookmarkQueue } from '../messages';
import { db, type QueueItem } from './db';

type Directory = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};

export const SYNC_DIRECTORY_KEY = 'localSyncDirectory';
export const AUTO_SYNC_KEY = 'localSyncAuto';
export const SYNC_STATUS_KEY = 'localSyncStatus';
const READ_WRITE = { mode: 'readwrite' } as const;
const DIRECTORY_HINT = '~/.taste-agent/';

export async function pickSyncDirectory(): Promise<void> {
  const picker = (window as Window & {
    showDirectoryPicker?: (options: { id: string; mode: 'readwrite' }) => Promise<Directory>;
  }).showDirectoryPicker;
  if (!picker) throw new Error('当前浏览器不支持目录授权');
  const directory = await picker.call(window, { id: 'taste-agent', ...READ_WRITE });
  await navigator.locks.request('taste-agent-sync', async () => {
    await db.settings.put({ key: SYNC_DIRECTORY_KEY, value: directory });
    await db.settings.delete(SYNC_STATUS_KEY);
  });
}

export async function requestSyncPermission(directory: Directory): Promise<void> {
  if (await directory.requestPermission(READ_WRITE) !== 'granted') throw new Error('需要授权目录写入');
}

export async function readSyncDirectory(): Promise<Directory | undefined> {
  return (await db.settings.get(SYNC_DIRECTORY_KEY))?.value as Directory | undefined;
}

function assetMediaKeys(asset: AssetItem): string[] {
  return [...new Set([asset.localMedia.coverBlobKey, ...(asset.localMedia.frameBlobKeys ?? [])])]
    .filter((key): key is string => !!key);
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id.localeCompare(b.id);
}

export function readSyncSnapshot() {
  return db.transaction('r', [db.capsules, db.assets, db.blobs, db.curatorCandidates], async () => {
    const capsules = (await db.capsules.toArray()).sort(byId);
    const assetIds = [...new Set(capsules.flatMap((capsule) => capsule.assetIds))];
    const assets = (await db.assets.bulkGet(assetIds)).filter((asset): asset is AssetItem => !!asset).sort(byId);
    const feedCandidates = (await db.curatorCandidates.where('status').anyOf('pending', 'saved').toArray())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.matchScore - a.matchScore)
      .slice(0, 20);
    const mediaKeys = [
      ...new Set([
        ...assets.flatMap(assetMediaKeys),
        ...feedCandidates.map((c) => c.previewBlobKey).filter((k): k is string => !!k),
      ]),
    ];
    const media = new Map((await db.blobs.bulkGet(mediaKeys)).flatMap((item) => item ? [[item.key, item.blob]] : []));
    return { capsules, assets, feedCandidates, media };
  });
}

async function compressInboxImage(rawBlob: Blob): Promise<{ blob: Blob; width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(rawBlob);
    try {
      const shortEdge = Math.min(bitmap.width, bitmap.height);
      const scale = shortEdge > 768 ? 768 / shortEdge : 1;
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
      return { blob, width, height };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

/**
 * Absorbs items dropped by Codex (or other local workflows) into `<syncDir>/inbox/*.json`
 * and `<syncDir>/inbox/media/<file>`, then deletes processed inbox files to prevent duplicates.
 */
async function ingestExternalInbox(
  directory: Directory
): Promise<{ importedAssets: number; importedFeedback: number; importedRules: number }> {
  const inboxDir = (await directory.getDirectoryHandle('inbox', { create: true })) as Directory;
  const inboxMediaDir = await inboxDir.getDirectoryHandle('media', { create: true });

  let importedAssets = 0;
  let importedFeedback = 0;
  let importedRules = 0;
  let queuedWebsites = false;

  const capsules = await db.capsules.toArray();
  const entries: Array<[string, FileSystemHandle]> = [];
  for await (const pair of inboxDir.entries()) entries.push(pair);

  for (const [name, handle] of entries) {
    if (handle.kind !== 'file' || !name.endsWith('.json')) continue;
    const raw = await readRecord(inboxDir, name);
    if (!raw || typeof raw !== 'object') continue;
    const now = new Date().toISOString();

    // Case 0: Conversational aesthetic rule dropped from Codex (`remember_taste_rule`)
    const ruleParsed = ExternalRuleItemSchema.safeParse(raw);
    if (ruleParsed.success) {
      const item = ruleParsed.data;
      const latestCapsules = await db.capsules.toArray();
      if (latestCapsules.length === 0) continue; // Keep in inbox until user creates a capsule

      const targetCapsule =
        (item.capsuleId ? latestCapsules.find((c) => c.id === item.capsuleId) : undefined) ??
        (item.capsuleName
          ? latestCapsules.find((c) => c.name.toLowerCase() === item.capsuleName!.trim().toLowerCase()) ??
            latestCapsules.find(
              (c) =>
                c.name.toLowerCase().includes(item.capsuleName!.trim().toLowerCase()) ||
                item.capsuleName!.trim().toLowerCase().includes(c.name.toLowerCase())
            )
          : undefined) ??
        latestCapsules.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];

      if (targetCapsule) {
        const listKey = item.ruleType === 'anti_pattern' ? 'antiPatterns' : 'principles';
        const existingList = targetCapsule.constitution[listKey];
        const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
        const duplicate = existingList.some((r) => norm(r.text) === norm(item.text));
        if (!duplicate) {
          const nextList = [
            ...existingList,
            {
              id: crypto.randomUUID(),
              text: item.text.trim(),
              pinned: item.pinned,
              userAuthored: true,
            },
          ];
          await db.capsules.update(targetCapsule.id, {
            constitution: {
              ...targetCapsule.constitution,
              [listKey]: nextList,
            },
            constitutionUpdatedAt: now,
            updatedAt: now,
          });
          importedRules++;
        }
        await removeFile(inboxDir, name);
      }
      continue;
    }

    // Case 1: External feedback (liked/skipped/disliked from Codex)
    const fbParsed = ExternalFeedbackItemSchema.safeParse(raw);
    if (fbParsed.success) {
      const item = fbParsed.data;
      const fb: CuratorFeedback = {
        id: crypto.randomUUID(),
        canonicalUrl: item.canonicalUrl,
        title: item.title,
        sourceName: item.sourceLabel,
        verdict: item.verdict,
        reason: item.reason,
        capsuleId: item.capsuleId,
        tags: item.tags,
        createdAt: item.createdAt ?? now,
      };
      await db.transaction('rw', [db.curatorFeedback, db.curatorCandidates], async () => {
        await db.curatorFeedback.put(fb);
        const matched = await db.curatorCandidates.where('canonicalUrl').equals(item.canonicalUrl).toArray();
        for (const c of matched) {
          await db.curatorCandidates.update(c.id, { status: item.verdict });
        }
      });
      await removeFile(inboxDir, name);
      importedFeedback++;
      continue;
    }

    // Case 2: New visual/website reference dropped from Codex
    const itemParsed = ExternalInboxItemSchema.safeParse(raw);
    if (!itemParsed.success) continue;
    const item = itemParsed.data;

    const targetCapsule =
      (item.capsuleId ? capsules.find((c) => c.id === item.capsuleId) : undefined) ??
      (item.capsuleName
        ? capsules.find((c) => c.name.toLowerCase().includes(item.capsuleName!.toLowerCase()))
        : undefined);

    const assetId = crypto.randomUUID();
    const canonicalUrl = item.url
      ? (canonicalizeUrl(item.url) ?? item.url)
      : `https://codex.local/inbox/${encodeURIComponent(item.id || assetId)}`;

    const existing = await db.assets.where('canonicalUrl').equals(canonicalUrl).first();
    if (existing) {
      if (targetCapsule && !existing.capsuleIds.includes(targetCapsule.id)) {
        await db.transaction('rw', [db.assets, db.capsules], async () => {
          await db.assets.update(existing.id, { capsuleIds: [...existing.capsuleIds, targetCapsule.id] });
          if (!targetCapsule.assetIds.includes(existing.id)) {
            await db.capsules.update(targetCapsule.id, {
              assetIds: [...targetCapsule.assetIds, existing.id],
              updatedAt: now,
            });
          }
        });
      }
      await removeFile(inboxDir, name);
      if (item.imageFile) await removeFile(inboxMediaDir, item.imageFile).catch(() => undefined);
      continue;
    }

    let compressed: { blob: Blob; width: number; height: number } | null = null;
    if (item.imageFile) {
      const imgFile = await openFile(inboxMediaDir, item.imageFile);
      if (imgFile) compressed = await compressInboxImage(imgFile);
    }

    const coverKey = `${assetId}:cover`;
    const asset: AssetItem = {
      id: assetId,
      sourcePlatform: item.url ? 'web' : 'local',
      sourceEntry: 'quick_capture',
      sourcePath: [item.sourceLabel || 'Codex', '收件箱'],
      mediaType: item.mediaType,
      canonicalUrl,
      sourceUrl: item.url,
      title: item.title,
      capturedAt: item.createdAt ?? now,
      localMedia: compressed ? { coverBlobKey: coverKey, frameBlobKeys: [coverKey] } : {},
      userNote:
        item.likes || item.dislikes
          ? { likes: item.likes, dislikes: item.dislikes }
          : undefined,
      status: 'pending',
      capsuleIds: targetCapsule ? [targetCapsule.id] : [],
    };

    await db.transaction('rw', [db.assets, db.blobs, db.capsules], async () => {
      if (compressed) {
        await db.blobs.put({
          key: coverKey,
          mimeType: 'image/webp',
          blob: compressed.blob,
          width: compressed.width,
          height: compressed.height,
          createdAt: now,
        });
      }
      await db.assets.put(asset);
      if (targetCapsule && !targetCapsule.assetIds.includes(assetId)) {
        await db.capsules.update(targetCapsule.id, {
          assetIds: [...targetCapsule.assetIds, assetId],
          updatedAt: now,
        });
      }
    });

    // If a website URL was dropped without a screenshot, enqueue background CSS & screenshot capture
    if (item.mediaType === 'website' && item.url && !compressed) {
      const qItem: QueueItem = {
        id: crypto.randomUUID(),
        url: item.url,
        canonicalUrl,
        title: item.title,
        sourceEntry: 'quick_capture',
        sourcePath: [item.sourceLabel || 'Codex', '收件箱'],
        status: 'queued',
        assetId,
        addedAt: now,
      };
      await db.queue.put(qItem);
      queuedWebsites = true;
    }

    await removeFile(inboxDir, name);
    if (item.imageFile) await removeFile(inboxMediaDir, item.imageFile).catch(() => undefined);
    importedAssets++;
  }

  if (queuedWebsites) {
    void kickBookmarkQueue().catch(() => undefined);
  }
  return { importedAssets, importedFeedback, importedRules };
}

async function openFile(directory: FileSystemDirectoryHandle, name: string): Promise<File | null> {
  try {
    return await (await directory.getFileHandle(name)).getFile();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return null;
    throw error;
  }
}

function json(data: unknown): string {
  return JSON.stringify(data, null, 2) + '\n';
}

async function writeChanged(directory: FileSystemDirectoryHandle, name: string, data: string | Blob): Promise<boolean> {
  const previous = await openFile(directory, name);
  if (previous) {
    if (typeof data === 'string') {
      if (await previous.text() === data) return false;
    } else if (data.size === previous.size) {
      const [currentBytes, previousBytes] = await Promise.all([data.arrayBuffer(), previous.arrayBuffer()]);
      const old = new Uint8Array(previousBytes);
      if (new Uint8Array(currentBytes).every((byte, index) => byte === old[index])) return false;
    }
  }

  const handle = await directory.getFileHandle(name, { create: true });
  const stream = await handle.createWritable();
  try {
    await stream.write(data);
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => undefined);
    throw error;
  }
  return true;
}

async function removeFile(directory: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  if (!await openFile(directory, name)) return false;
  await directory.removeEntry(name);
  return true;
}

async function readRecord(directory: FileSystemDirectoryHandle, name: string): Promise<unknown> {
  const file = await openFile(directory, name);
  if (!file) return undefined;
  const content = await file.text();
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return undefined;
  }
}

export function tasteMarkdown(
  capsule: TasteCapsule,
  members: readonly AssetItem[] = [],
  mediaPathOf?: (asset: AssetItem) => string[]
): string {
  const target: PromptTarget = capsule.primaryMedia === 'website' ? 'ui_code'
    : capsule.primaryMedia === 'video' ? 'video_gen' : 'general';
  const targets = [...new Set<PromptTarget>([target, 'ui_code', 'image_gen', 'general'])];
  const available = targets.filter((kind) => capsule.compiledPrompts[kind]?.content.trim());
  const chosen = available.length ? available : [target];
  if (chosen.length === 1) {
    return renderHandoffBundle(capsule, chosen[0], members, { mediaPathOf }) + '\n';
  }
  return [
    `# ${capsule.name}`,
    ...chosen.map((kind, i) =>
      `## ${kind}\n\n${i === 0 ? renderHandoffBundle(capsule, kind, members, { mediaPathOf }) : renderHandoffBundle(capsule, kind, [])}`
    ),
  ].join('\n\n') + '\n';
}

export function skillMarkdown(capsule: TasteCapsule, members: readonly AssetItem[] = []): string {
  const id = capsule.id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 54);
  const name = id ? `taste-${id}` : 'taste-capsule';
  const description = `Apply the visual design preferences and constraints from the “${capsule.name}” Taste Capsule.`;
  return `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${tasteMarkdown(capsule, members)}`;
}

export function codexSkillMarkdown(syncDirHint = '~/.taste-agent'): string {
  return `---
name: taste-agent
description: "Connect Codex to your personal local-first Taste Agent: read Taste Capsules & reference screenshots before UI work, run daily Taste Feed discovery digests via Codex Automations, and save user photos/links/feedback back into ${syncDirHint}/inbox/."
---

# Taste Agent — Personal Design Taste & Discovery Skill for Codex

You are connected to the user's **local-first Taste Agent** via the \`taste-agent\` MCP server and local sync directory \`${syncDirHint}\` (override via \`TASTE_AGENT_DIR\`).

## 1. Before Designing or Writing Any UI Code
1. Call \`recall_taste_for_task(task, target="ui_code", surface_type?, include_images=true)\` first — in one call it selects the best matching Taste Capsule, returns its compiled prompt, locked Anti-Patterns, recent conversational rules, and inline WebP reference screenshots.
2. If you want to switch to a different capsule from \`alternatives[]\`, call \`get_capsule_prompt(capsule_id, target="ui_code", include_images=true)\`.
3. Inspect BOTH the compiled rules/Anti-Patterns AND the inline reference screenshots + measured CSS tokens before writing code. Never violate the capsule's Anti-Patterns or \`recentConversationalRules\`.

## 1b. Mandatory Post-Generation Aesthetic Critique & Auto-Revision Loop
After writing or editing any UI page, NEVER deliver without verifying:
1. Call \`critique_output(capsule_id, target_url, surface_type, attempt=1, include_images=true)\` pointing to your local \`http://localhost:*\` server or local \`.html\` preview.
2. Review every exact offending CSS selector in \`violations[]\` AND visually compare the rendered screenshot against the attached capsule reference anchors.
3. If \`nextAction === "REVISE_AND_RECHECK"\`, fix the code and re-run \`critique_output(..., attempt=attempt+1)\` automatically (up to 3 rounds max) until \`passed === true\`.
4. Include a 1-line aesthetic audit summary (attempt, score, shadow/gradient/whitespace/accent stats) in your final response.

## 2. Daily Taste Feed Digest (Great for Codex Automations)
When asked for a daily design digest or new inspirations (including scheduled Codex Automations):
1. Call \`list_taste_capsules\` and \`get_taste_feed(status="pending", limit=8, include_images=true)\`.
2. Present the top 5–6 highest-signal references with: title, URL, match score, 1-line reason referencing the user's specific capsule principles, and what to borrow vs avoid.
3. If \`get_taste_feed\` is empty or the user asks to find fresh references for a specific brief, read the target capsule's principles & Anti-Patterns first, search the web for 5–6 authentic high-craft websites matching those constraints (avoiding generic SaaS/AI templates), and present them cleanly.
4. End by inviting the user to reply with any photo/screenshot, URL, or quick feedback (e.g. "save #2 to 作品先出场" or "dislike #4 too glossy").

## 3. Bidirectional Taste Memory Tools (No Manual Shell Needed)
Whenever the user shares a photo/screenshot/URL, rates a Taste Feed pick, or corrects your design taste during a session, call the dedicated MCP memory tools directly (they validate schemas and write safely into \`${syncDirHint}/inbox/\`):

- **Save a photo, screenshot, or website URL**:
  \`save_taste_reference(title, url?, image_path?, image_base64?, likes?, dislikes?, capsule_name?)\`
- **Record like / skip / dislike feedback**:
  \`record_taste_feedback(url, title?, verdict="disliked"|"skipped"|"saved", reason?)\`
- **Remember a conversational design preference or hard ban**:
  \`remember_taste_rule(rule_type="principle"|"anti_pattern", text, capsule_name?, pinned?, evidence?)\`
  *(Recalled immediately by \`recall_taste_for_task\`, and absorbed automatically into the capsule constitution as a user-authored rule on next workbench sync.)*

Confirm concisely to the user what was saved into their Taste Memory.
`;
}

export async function syncLocalDirectory(expected?: Directory): Promise<{
  changed: number;
  capsules: number;
  references: number;
  feedCount: number;
  importedAssets: number;
  importedFeedback: number;
  importedRules: number;
}> {
  return navigator.locks.request('taste-agent-sync', async () => {
    const directory = await readSyncDirectory();
    if (!directory) throw new Error(`请先选择 ${DIRECTORY_HINT} 或自定义目录`);
    if (expected && !await directory.isSameEntry(expected)) throw new Error('同步目录已更改，请重试');
    if (await directory.queryPermission(READ_WRITE) !== 'granted') throw new Error('请重新授权目录写入');

    // Step 1: Absorb any new photos, links, feedback, or rules dropped by Codex into inbox/
    const { importedAssets, importedFeedback, importedRules } = await ingestExternalInbox(directory);

    // Step 2: Export capsules, references, and Taste Feed snapshot
    const snapshot = await readSyncSnapshot();
    for (const item of [...snapshot.capsules, ...snapshot.assets]) SyncRecordIdSchema.parse(item.id);
    const capsuleDir = await directory.getDirectoryHandle('capsules', { create: true });
    const referenceDir = await directory.getDirectoryHandle('references', { create: true });
    const mediaDir = await referenceDir.getDirectoryHandle('media', { create: true });
    const feedDir = await directory.getDirectoryHandle('feed', { create: true });
    const feedMediaDir = (await feedDir.getDirectoryHandle('media', { create: true })) as Directory;
    const previous = SyncIndexSchema.safeParse(await readRecord(directory, 'index.json'));
    const previousIndex = previous.success ? previous.data : undefined;
    const index: SyncIndex = SyncIndexSchema.parse({
      version: 1,
      updatedAt: previousIndex?.updatedAt ?? new Date().toISOString(),
      capsules: snapshot.capsules.map(({ id, name, description, primaryMedia, assetIds, updatedAt }) => ({
        id, name, description, primaryMedia, assetCount: assetIds.length, updatedAt,
      })),
      referenceIds: snapshot.assets.map(({ id }) => id),
    });

    let changed = 0;
    const syncedMediaByAsset = new Map<string, string[]>();
    for (const asset of snapshot.assets) {
      const mediaPaths: string[] = [];
      for (const key of assetMediaKeys(asset)) {
        const blob = snapshot.media.get(key);
        if (!blob) continue;
        const file = `${asset.id}_${mediaPaths.length}.webp`;
        changed += Number(await writeChanged(mediaDir, file, blob));
        mediaPaths.push(`references/media/${file}`);
      }
      syncedMediaByAsset.set(asset.id, mediaPaths);
      const name = `${asset.id}.json`;
      const old = SyncedReferenceSchema.safeParse(await readRecord(referenceDir, name));
      if (old.success) {
        for (const path of old.data.mediaPaths) {
          if (!mediaPaths.includes(path)) changed += Number(await removeMedia(mediaDir, asset.id, path));
        }
      }
      changed += Number(await writeChanged(referenceDir, name, json(SyncedReferenceSchema.parse({ ...asset, mediaPaths }))));
    }
    const assetsById = new Map(snapshot.assets.map((asset) => [asset.id, asset]));
    for (const capsule of snapshot.capsules) {
      const members = capsule.assetIds
        .map((id) => assetsById.get(id))
        .filter((asset): asset is AssetItem => !!asset);
      changed += Number(await writeChanged(capsuleDir, `${capsule.id}.json`, json(TasteCapsuleSchema.parse(capsule))));
      changed += Number(
        await writeChanged(
          capsuleDir,
          `${capsule.id}.md`,
          tasteMarkdown(capsule, members, (asset) => syncedMediaByAsset.get(asset.id) ?? [])
        )
      );
    }

    // Export Taste Feed candidates & WebP previews for MCP `get_taste_feed`
    const syncedFeedCandidates: SyncedFeedCandidate[] = [];
    const activeFeedFiles = new Set<string>();
    for (const cand of snapshot.feedCandidates) {
      const safeId = cand.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 120);
      let mediaPath: string | undefined;
      if (safeId && cand.previewBlobKey) {
        const blob = snapshot.media.get(cand.previewBlobKey);
        if (blob) {
          const fileName = `${safeId}.webp`;
          changed += Number(await writeChanged(feedMediaDir, fileName, blob));
          activeFeedFiles.add(fileName);
          mediaPath = `feed/media/${fileName}`;
        }
      }
      syncedFeedCandidates.push({ ...cand, mediaPath });
    }
    for await (const [fileName, handle] of feedMediaDir.entries()) {
      if (handle.kind === 'file' && !activeFeedFiles.has(fileName)) {
        changed += Number(await removeFile(feedMediaDir, fileName));
      }
    }
    const feedFile = SyncedFeedFileSchema.parse({
      version: 1,
      updatedAt: snapshot.feedCandidates[0]?.createdAt ?? new Date().toISOString(),
      candidates: syncedFeedCandidates,
    });
    changed += Number(await writeChanged(directory, 'feed.json', json(feedFile)));

    const currentCapsules = new Set(index.capsules.map(({ id }) => id));
    for (const { id } of previousIndex?.capsules ?? []) {
      if (!SyncRecordIdSchema.safeParse(id).success || currentCapsules.has(id)) continue;
      changed += Number(await removeFile(capsuleDir, `${id}.json`));
      changed += Number(await removeFile(capsuleDir, `${id}.md`));
    }
    const currentReferences = new Set(index.referenceIds);
    for (const id of previousIndex?.referenceIds ?? []) {
      if (currentReferences.has(id)) continue;
      const file = `${id}.json`;
      const old = SyncedReferenceSchema.safeParse(await readRecord(referenceDir, file));
      if (old.success) {
        for (const path of old.data.mediaPaths) changed += Number(await removeMedia(mediaDir, id, path));
      }
      changed += Number(await removeFile(referenceDir, file));
    }

    if (changed || json(previousIndex) !== json(index)) index.updatedAt = new Date().toISOString();
    changed += Number(await writeChanged(directory, 'index.json', json(index)));
    return {
      changed,
      capsules: index.capsules.length,
      references: snapshot.assets.length,
      feedCount: syncedFeedCandidates.length,
      importedAssets,
      importedFeedback,
      importedRules,
    };
  });
}

async function removeMedia(directory: FileSystemDirectoryHandle, id: string, path: string): Promise<boolean> {
  const name = path.slice('references/media/'.length);
  return name.startsWith(`${id}_`) && /^\d+\.webp$/.test(name.slice(id.length + 1))
    && await removeFile(directory, name);
}

export async function reportSync(directory?: Directory): Promise<void> {
  let result: { message: string; error?: boolean };
  try {
    const { changed, capsules, references, feedCount, importedAssets, importedFeedback, importedRules } =
      await syncLocalDirectory(directory);
    const inboxParts = [
      importedAssets > 0 ? `${importedAssets} 条新素材` : '',
      importedRules > 0 ? `${importedRules} 条审美规则` : '',
      importedFeedback > 0 ? `${importedFeedback} 条反馈` : '',
    ].filter(Boolean);
    const inboxText = inboxParts.length > 0 ? `；从收件箱吸收 ${inboxParts.join('、')}` : '';
    result = {
      message: `已同步 ${capsules} 个胶囊、${references} 条参考和 ${feedCount} 条 Taste Feed（更新 ${changed} 个文件）${inboxText}`,
    };
  } catch (error) {
    result = { message: error instanceof Error ? error.message : String(error), error: true };
  }
  await db.settings.put({ key: SYNC_STATUS_KEY, value: result });
}
