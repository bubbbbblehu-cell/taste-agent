import { canonicalizeUrl, detectSocialPlatform, type QuickCaptureRequest } from '@taste-agent/core';
import { db } from '../storage/db';
import { captureCurrentTab, downloadImage, getActivePage, readMediaDocument } from './activeTab';
import { extractWebTokens, type ExtractedPage } from './extractWebTokens';
import { compressToWebp } from './image';
import { mediaRecord, saveCapture } from './saveAsset';
import { externalPostLinks, injectSocialScript, parseRenderedPost, saveSocialImage } from '../harvest/background';
import { enqueueLinks } from './queueEntries';
import { runBookmarkQueue } from './bookmarkQueue';

export async function quickCapture(
  request: QuickCaptureRequest
): Promise<{ duplicate: boolean; refreshed?: boolean }> {
  const page = await getActivePage();
  if (!page || page.tabId !== request.tabId || page.url !== request.url) throw new Error('请回到准备收录的标签页');
  const likes = request.likes?.trim();
  const dislikes = request.dislikes?.trim();
  const userNote = likes || dislikes ? { likes, dislikes } : undefined;
  const platform = detectSocialPlatform(page.url);
  if (platform) {
    await injectSocialScript(page, platform);
    const current = await getActivePage();
    if (current?.tabId !== page.tabId || current.url !== page.url) throw new Error('原标签页发生变化');
    const raw = await browser.tabs.sendMessage(page.tabId, { type: 'capture:post' }, { frameId: 0 });
    const entry = parseRenderedPost(raw);
    if (entry.item.url !== page.url) throw new Error('原标签页发生变化');
    const result = await saveSocialImage(entry, page, { userNote, capsuleId: request.capsuleId });
    if (result.result === 'skipped') throw new Error('当前帖子没有可收录的图片');
    const links = await enqueueLinks(externalPostLinks(entry));
    if (links.queued) void runBookmarkQueue();
    return { duplicate: result.result === 'duplicate' };
  }

  const canonicalUrl = canonicalizeUrl(page.url);
  if (!canonicalUrl) throw new Error('当前网址无法收录');
  const existing = await db.assets.where('canonicalUrl').equals(canonicalUrl).first();
  if (existing && existing.status !== 'needs_manual' && !request.refreshMedia) {
    return saveCapture({ ...existing, userNote }, [], request.capsuleId, true);
  }

  const [typeResult] = await browser.scripting.executeScript({
    target: { tabId: page.tabId }, func: readMediaDocument, injectImmediately: true,
  });
  const contentType = String(typeResult?.result ?? '');
  if (contentType.startsWith('video/')) throw new Error('本轮支持网站和静态图片');
  const isImage = contentType.startsWith('image/');
  const id = existing?.id ?? crypto.randomUUID();
  let title = new URL(page.url).hostname;
  let tokens;
  let frame;
  if (isImage) {
    frame = await downloadImage(page.url);
    title = new URL(page.url).pathname.split('/').at(-1) || title;
  } else {
    const [result] = await browser.scripting.executeScript({
      target: { tabId: page.tabId }, func: extractWebTokens, injectImmediately: true,
    });
    const extracted = result?.result as ExtractedPage | undefined;
    if (!extracted?.ok) throw new Error('无法读取当前网站');
    if (extracted.looksLikeLogin) throw new Error('请先完成登录，再收录页面');
    title = extracted.title || title;
    tokens = extracted.tokens;
    frame = await compressToWebp(await captureCurrentTab(page));
    if (frame.blank) throw new Error('当前标签页没有可用截图');
  }
  const record = mediaRecord(id, frame);
  return saveCapture(
    {
      id,
      sourcePlatform: 'web',
      sourceEntry: 'quick_capture',
      sourceUrl: page.url,
      canonicalUrl,
      title,
      rawWebTokens: tokens,
      mediaType: isImage ? 'image' : 'website',
      userNote,
      localMedia: {},
      status: 'pending',
      capsuleIds: [],
      capturedAt: record.createdAt,
    },
    [record],
    request.capsuleId,
    true,
    !!request.refreshMedia
  );
}
