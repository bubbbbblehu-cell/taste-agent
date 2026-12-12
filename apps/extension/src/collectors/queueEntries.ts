import { canonicalizeUrl, HttpUrlSchema, type SourceEntry } from '@taste-agent/core';
import { db, type QueueItem } from '../storage/db';

export interface QueueLink {
  url: string;
  title?: string;
  sourceEntry: SourceEntry;
  sourcePath?: string[];
}

export async function enqueueLinks(links: QueueLink[]): Promise<{ queued: number; skipped: number }> {
  return db.transaction('rw', db.assets, db.queue, async () => {
    const entries = new Map<string, QueueItem>();
    const now = Date.now();
    for (const { url, title, sourceEntry, sourcePath } of links) {
      if (!HttpUrlSchema.safeParse(url).success) continue;
      const canonicalUrl = canonicalizeUrl(url);
      if (!canonicalUrl || entries.has(canonicalUrl)) continue;
      entries.set(canonicalUrl, {
        id: crypto.randomUUID(),
        url,
        title: title || new URL(url).hostname,
        canonicalUrl,
        sourceEntry,
        sourcePath,
        status: 'queued',
        addedAt: new Date(now + entries.size).toISOString(),
      });
    }
    if (!entries.size) return { queued: 0, skipped: links.length };
    const urls = [...entries.keys()];
    const [assets, queue] = await Promise.all([
      db.assets.where('canonicalUrl').anyOf(urls).toArray(),
      db.queue.where('canonicalUrl').anyOf(urls).toArray(),
    ]);
    for (const { canonicalUrl } of assets) entries.delete(canonicalUrl);
    if (queue.length) {
      const historical = queue.filter((item) => item.assetId);
      const linked = await db.assets.bulkGet(historical.map((item) => item.assetId!));
      for (const [index, asset] of linked.entries()) {
        if (asset) entries.delete(historical[index].canonicalUrl);
      }
      for (const item of queue) {
        if (item.status === 'queued' || item.status === 'running') entries.delete(item.canonicalUrl);
      }
    }
    if (entries.size) await db.queue.bulkAdd([...entries.values()]);
    return { queued: entries.size, skipped: links.length - entries.size };
  });
}
