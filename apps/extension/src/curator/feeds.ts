import type { CuratorSource, ImagePart, RawFeedEntry } from '@taste-agent/core';

/**
 * 100% MV3 Service-Worker-safe feed fetcher & image compressor.
 * Uses ZERO DOMParser and ZERO FileReader so the exact same code runs reliably in
 * both foreground workbench pages and background `chrome.alarms` Auto-Scout.
 */

const FETCH_TIMEOUT_MS = 12_000;
const MAX_ENTRIES_PER_SOURCE = 24;
const PREVIEW_SHORT_EDGE = 512;

function resolveUrl(raw: string | null | undefined, base: string): string | undefined {
  if (!raw) return undefined;
  const trimmed = decodeEntities(raw).trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return undefined;
  try {
    const u = new URL(trimmed, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeEntities(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getTagText(block: string, tagNames: string[]): string {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i'));
    if (m?.[1]) {
      const cleaned = decodeEntities(m[1]).trim();
      if (cleaned) return cleaned;
    }
  }
  return '';
}

function getAttr(tagHtml: string, attrName: string): string | undefined {
  const m = tagHtml.match(new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim() : undefined;
}

function firstImageFromHtml(html: string, baseUrl: string): string | undefined {
  if (!html) return undefined;
  const decoded = decodeEntities(html);
  const imgMatches = decoded.matchAll(/<img\b[^>]*>/gi);
  for (const m of imgMatches) {
    const tag = m[0];
    const srcsetFirst = getAttr(tag, 'srcset')?.split(',')[0]?.trim().split(/\s+/)[0];
    const raw =
      getAttr(tag, 'src') ||
      getAttr(tag, 'data-src') ||
      getAttr(tag, 'data-lazy-src') ||
      srcsetFirst;
    const resolved = resolveUrl(raw, baseUrl);
    if (!resolved) continue;
    if (/favicon|sprite|pixel|1x1|avatar|logo\.svg|\.svg($|\?)/i.test(resolved)) continue;
    return resolved;
  }
  return undefined;
}

async function fetchWithTimeout(url: string, accept: string, signal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), FETCH_TIMEOUT_MS);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(url, {
      headers: { Accept: accept },
      credentials: 'omit',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export function parseRssOrAtom(xmlText: string, source: CuratorSource): RawFeedEntry[] {
  const entries: RawFeedEntry[] = [];
  const blocks = [...xmlText.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)];

  for (const match of blocks.slice(0, MAX_ENTRIES_PER_SOURCE)) {
    const block = match[2];
    const title = stripTags(getTagText(block, ['title']));

    // Extract link: Atom `<link href="..."/>` or RSS `<link>...</link>` or `<guid>`
    let rawLink = '';
    const linkTags = [...block.matchAll(/<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi)];
    for (const lt of linkTags) {
      const attrs = lt[1] || '';
      const rel = getAttr(attrs, 'rel');
      const href = getAttr(attrs, 'href');
      const inner = decodeEntities(lt[2] || '').trim();
      if (href && (!rel || rel === 'alternate')) {
        rawLink = href;
        break;
      }
      if (inner && /^https?:\/\//i.test(inner)) {
        rawLink = inner;
        break;
      }
    }
    if (!rawLink) {
      const guid = getTagText(block, ['guid', 'id']);
      if (/^https?:\/\//i.test(guid)) rawLink = guid;
    }

    const url = resolveUrl(rawLink, source.url);
    if (!url || !title) continue;

    const encodedContent = getTagText(block, ['content:encoded', 'content']);
    const descRaw = getTagText(block, ['description', 'summary']);
    const summary = stripTags(descRaw || encodedContent).slice(0, 220);

    // Extract image from media:content / media:thumbnail / enclosure / HTML img
    let imageUrl: string | undefined;
    const mediaMatches = [...block.matchAll(/<(?:media:content|media:thumbnail|enclosure)\b[^>]*>/gi)];
    for (const mm of mediaMatches) {
      const tag = mm[0];
      const type = getAttr(tag, 'type') || '';
      const medium = getAttr(tag, 'medium') || '';
      const candidate = resolveUrl(getAttr(tag, 'url'), source.url);
      if (!candidate) continue;
      if (type && !type.startsWith('image/')) continue;
      if (medium && medium !== 'image') continue;
      imageUrl = candidate;
      break;
    }
    if (!imageUrl) {
      imageUrl = firstImageFromHtml(encodedContent || descRaw, url);
    }

    const catMatches = [...block.matchAll(/<category\b([^>]*?)(?:\/>|>([\s\S]*?)<\/category>)/gi)];
    const tags = catMatches
      .map((cm) => getAttr(cm[1] || '', 'term') || stripTags(cm[2] || ''))
      .filter(Boolean)
      .slice(0, 6);

    const publishedAt = stripTags(getTagText(block, ['pubDate', 'published', 'updated']));

    entries.push({
      sourceId: source.id,
      sourceName: source.name,
      url,
      title,
      summary: summary || undefined,
      imageUrl,
      tags: [...new Set([...source.tags, ...tags])].slice(0, 8),
      publishedAt: publishedAt || undefined,
    });
  }
  return entries;
}

interface ArenaBlock {
  id: number;
  title?: string | null;
  generated_title?: string | null;
  description?: string | null;
  source?: { url?: string | null; title?: string | null } | null;
  image?: {
    display?: { url?: string | null } | null;
    large?: { url?: string | null } | null;
    thumb?: { url?: string | null } | null;
  } | null;
  created_at?: string;
}

export function parseArenaChannelJson(json: unknown, source: CuratorSource): RawFeedEntry[] {
  const contents = (json as { contents?: ArenaBlock[] })?.contents;
  if (!Array.isArray(contents)) return [];
  const entries: RawFeedEntry[] = [];
  for (const block of contents.slice(0, MAX_ENTRIES_PER_SOURCE)) {
    const imageUrl =
      resolveUrl(block.image?.display?.url, 'https://www.are.na') ||
      resolveUrl(block.image?.large?.url, 'https://www.are.na') ||
      resolveUrl(block.image?.thumb?.url, 'https://www.are.na');
    const url =
      resolveUrl(block.source?.url, 'https://www.are.na') ||
      `https://www.are.na/block/${block.id}`;
    const title = (block.title || block.generated_title || block.source?.title || '').trim();
    if (!title && !imageUrl) continue;
    entries.push({
      sourceId: source.id,
      sourceName: source.name,
      url,
      title: title || `Are.na Block #${block.id}`,
      summary: block.description?.trim().slice(0, 220) || undefined,
      imageUrl,
      tags: [...source.tags, 'arena'],
      publishedAt: block.created_at,
    });
  }
  return entries;
}

export function parseGalleryHtml(html: string, source: CuratorSource): RawFeedEntry[] {
  const seen = new Set<string>();
  const entries: RawFeedEntry[] = [];
  const sourceHost = new URL(source.url).hostname.replace(/^www\./i, '');

  const anchorMatches = html.matchAll(/<a\b([^>]*?)>([\s\S]*?)<\/a>/gi);
  for (const match of anchorMatches) {
    const attrs = match[1] || '';
    const inner = match[2] || '';
    if (!/<img\b/i.test(inner)) continue;

    const url = resolveUrl(getAttr(attrs, 'href'), source.url);
    if (!url || seen.has(url)) continue;

    try {
      const u = new URL(url);
      if (/^\/?(about|submit|login|signup|privacy|terms|contact|advertise|pro|pricing|search)\b/i.test(u.pathname)) {
        continue;
      }
      if (u.pathname === '/' && u.hostname.replace(/^www\./i, '') === sourceHost) continue;
    } catch {
      continue;
    }

    const imageUrl = firstImageFromHtml(inner, source.url);
    if (!imageUrl) continue;

    const imgTag = inner.match(/<img\b[^>]*>/i)?.[0] || '';
    const title = (
      getAttr(attrs, 'title') ||
      getAttr(attrs, 'aria-label') ||
      getAttr(imgTag, 'alt') ||
      stripTags(inner)
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);

    if (!title || title.length < 2) continue;
    seen.add(url);

    entries.push({
      sourceId: source.id,
      sourceName: source.name,
      url,
      title,
      imageUrl,
      tags: [...source.tags],
    });
    if (entries.length >= MAX_ENTRIES_PER_SOURCE) break;
  }

  return entries;
}

export async function fetchCuratorSource(source: CuratorSource, signal?: AbortSignal): Promise<RawFeedEntry[]> {
  if (source.kind === 'arena_channel') {
    const res = await fetchWithTimeout(source.url, 'application/json', signal);
    const json = await res.json();
    return parseArenaChannelJson(json, source);
  }
  if (source.kind === 'rss') {
    const res = await fetchWithTimeout(
      source.url,
      'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
      signal
    );
    const text = await res.text();
    return parseRssOrAtom(text, source);
  }
  const res = await fetchWithTimeout(source.url, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8', signal);
  const html = await res.text();
  return parseGalleryHtml(html, source);
}

export interface CompressedPreview {
  blob: Blob;
  imagePart: ImagePart;
  width: number;
  height: number;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Fetches a target webpage's HTML head and extracts its `og:image` / `twitter:image`
 * so live web-search hits and text-only RSS feeds (like Codrops) still get real
 * visual previews for Stage 2 multimodal reranking. 100% MV3 Service-Worker safe.
 */
export async function fetchOgImageFromPage(pageUrl: string, signal?: AbortSignal): Promise<string | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), 7_000);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(pageUrl, {
      headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
      credentials: 'omit',
      signal: controller.signal,
    });
    if (!res.ok) return undefined;
    const html = (await res.text()).slice(0, 60_000);
    const metaTags = html.matchAll(/<meta\b[^>]*>/gi);
    let fallbackImg: string | undefined;
    for (const m of metaTags) {
      const tag = m[0];
      const prop = (getAttr(tag, 'property') || getAttr(tag, 'name') || '').toLowerCase();
      if (prop === 'og:image' || prop === 'og:image:secure_url' || prop === 'twitter:image' || prop === 'twitter:image:src') {
        const resolved = resolveUrl(getAttr(tag, 'content'), pageUrl);
        if (resolved && !/favicon|sprite|1x1|\.svg($|\?)/i.test(resolved)) {
          if (prop.startsWith('og:image')) return resolved;
          fallbackImg = fallbackImg ?? resolved;
        }
      }
    }
    if (fallbackImg) return fallbackImg;
    return firstImageFromHtml(html, pageUrl);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Downloads a candidate preview image locally and compresses it to short-edge <= 512px WebP
 * so Stage 2 Flash visual reranking stays fast and strictly obeys cost limits.
 */
export async function fetchAndCompressPreview(
  imageUrl: string,
  signal?: AbortSignal
): Promise<CompressedPreview | null> {
  try {
    const res = await fetchWithTimeout(imageUrl, 'image/webp,image/avif,image/png,image/jpeg,*/*;q=0.8', signal);
    const rawBlob = await res.blob();
    if (!rawBlob.size || rawBlob.size > 15 * 1024 * 1024) return null;

    const bitmap = await createImageBitmap(rawBlob);
    try {
      const shortEdge = Math.min(bitmap.width, bitmap.height);
      const scale = shortEdge > PREVIEW_SHORT_EDGE ? PREVIEW_SHORT_EDGE / shortEdge : 1;
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));

      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.78 });
      const base64 = await blobToBase64(blob);
      return {
        blob,
        imagePart: { mimeType: 'image/webp', base64 },
        width,
        height,
      };
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}
