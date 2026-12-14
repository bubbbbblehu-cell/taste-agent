import {
  SyncIndexSchema,
  SyncRecordIdSchema,
  SyncedReferenceSchema,
  TasteCapsuleSchema,
  renderHandoffBundle,
  type AssetItem,
  type PromptTarget,
  type SyncIndex,
  type TasteCapsule,
} from '@taste-agent/core';
import { db } from './db';

type Directory = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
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
  return db.transaction('r', db.capsules, db.assets, db.blobs, async () => {
    const capsules = (await db.capsules.toArray()).sort(byId);
    const assetIds = [...new Set(capsules.flatMap((capsule) => capsule.assetIds))];
    const assets = (await db.assets.bulkGet(assetIds)).filter((asset): asset is AssetItem => !!asset).sort(byId);
    const mediaKeys = [...new Set(assets.flatMap(assetMediaKeys))];
    const media = new Map((await db.blobs.bulkGet(mediaKeys)).flatMap((item) => item ? [[item.key, item.blob]] : []));
    return { capsules, assets, media };
  });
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

export async function syncLocalDirectory(expected?: Directory): Promise<{ changed: number; capsules: number; references: number }> {
  return navigator.locks.request('taste-agent-sync', async () => {
    const directory = await readSyncDirectory();
    if (!directory) throw new Error(`请先选择 ${DIRECTORY_HINT} 或自定义目录`);
    if (expected && !await directory.isSameEntry(expected)) throw new Error('同步目录已更改，请重试');
    if (await directory.queryPermission(READ_WRITE) !== 'granted') throw new Error('请重新授权目录写入');

    const snapshot = await readSyncSnapshot();
    for (const item of [...snapshot.capsules, ...snapshot.assets]) SyncRecordIdSchema.parse(item.id);
    const capsuleDir = await directory.getDirectoryHandle('capsules', { create: true });
    const referenceDir = await directory.getDirectoryHandle('references', { create: true });
    const mediaDir = await referenceDir.getDirectoryHandle('media', { create: true });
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
    return { changed, capsules: index.capsules.length, references: snapshot.assets.length };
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
    const { changed, capsules, references } = await syncLocalDirectory(directory);
    result = { message: `已同步 ${capsules} 个胶囊和 ${references} 条参考素材，更新 ${changed} 个文件` };
  } catch (error) {
    result = { message: error instanceof Error ? error.message : String(error), error: true };
  }
  await db.settings.put({ key: SYNC_STATUS_KEY, value: result });
}
