import { canonicalizeUrl, sourceEntryOf } from '@taste-agent/core';
import { db } from '../storage/db';

export type BookmarkNode = Awaited<ReturnType<typeof browser.bookmarks.getTree>>[number];

export interface BookmarkLink {
  url: string;
  title: string;
  /** Folder titles from the top-level folder (e.g. "书签栏") down to the containing folder. */
  path: string[];
}

export function folderTitle(node: BookmarkNode): string {
  return node.title || '未命名文件夹';
}

/** Maps each canonical URL to the first place it is bookmarked. */
export function indexBookmarks(tree: BookmarkNode[]): Map<string, BookmarkLink> {
  const index = new Map<string, BookmarkLink>();
  const walk = (node: BookmarkNode, path: string[]) => {
    for (const child of node.children ?? []) {
      if (child.url) {
        const canonical = canonicalizeUrl(child.url);
        if (canonical && !index.has(canonical)) index.set(canonical, { url: child.url, title: child.title, path });
      } else {
        walk(child, [...path, folderTitle(child)]);
      }
    }
  };
  for (const root of tree) walk(root, []);
  return index;
}

/**
 * Fills in the folder path for bookmark assets collected before paths were
 * recorded. Bookmarks that were since moved or deleted are left as they are.
 */
export async function backfillBookmarkPaths(): Promise<number> {
  const missing = await db.assets
    .filter((a) => sourceEntryOf(a) === 'chrome_bookmark' && !a.sourcePath)
    .toArray();
  if (missing.length === 0) return 0;

  const index = indexBookmarks(await browser.bookmarks.getTree());
  let updated = 0;
  await db.transaction('rw', db.assets, async () => {
    for (const asset of missing) {
      const hit = index.get(asset.canonicalUrl);
      if (!hit) continue;
      await db.assets.update(asset.id, { sourceEntry: 'chrome_bookmark', sourcePath: hit.path });
      updated++;
    }
  });
  return updated;
}
