import { canonicalPostUrl, parseSocialPostUrl, type HarvestEntry } from '@taste-agent/core';
import { compressToWebp } from '../collectors/image';
import { cleanText, imageSrc, isOnScreen, renderedExternalUrls, titleFrom, visibleRect } from './dom';
import type { ExtractedEntry, PlatformAdapter } from './types';

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function renderedData(image: HTMLImageElement): Promise<string | undefined> {
  if (!image.complete || !image.naturalWidth || !image.naturalHeight) return undefined;
  const url = new URL(image.currentSrc || image.src, location.href);
  if (url.origin !== location.origin && !image.crossOrigin && url.protocol !== 'data:') return undefined;
  const bitmap = await createImageBitmap(image);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.drawImage(bitmap, 0, 0);
    const { blob } = await compressToWebp(await canvas.convertToBlob());
    if (blob.size > 2_900_000) return undefined;
    return await blobDataUrl(blob);
  } finally {
    bitmap.close();
  }
}

export async function serializeEntry({ item, mediaElement }: ExtractedEntry): Promise<HarvestEntry> {
  const coverUrl = item.coverUrl && item.coverUrl.length <= 20_000 ? item.coverUrl : undefined;
  const serialized = { ...item, coverUrl };
  const viewport = { width: innerWidth, height: innerHeight, x: scrollX, y: scrollY };
  const image = mediaElement instanceof HTMLImageElement ? mediaElement : undefined;
  if (image) {
    const rect = visibleRect(image) ?? undefined;
    const data = rect ? await renderedData(image).catch(() => undefined) : undefined;
    return { item: serialized, rect, viewport, image: data };
  }
  const rect = visibleRect(mediaElement) ?? undefined;
  return { item: serialized, rect, viewport };
}

export async function readRenderedPost(adapter: PlatformAdapter): Promise<HarvestEntry> {
  const pageUrl = new URL(location.href);
  if (document.visibilityState !== 'visible') throw new Error('请在当前标签页打开原帖');
  const blocker = adapter.blockedReason(document, pageUrl);
  if (blocker) throw new Error(blocker);
  const post = parseSocialPostUrl(pageUrl.href);
  if (!post || post.platform !== adapter.platform) throw new Error('请打开社媒图文详情后收录');
  const matched = adapter.extract(document).find(({ item }) =>
    canonicalPostUrl(item.platform, item.postId) === canonicalPostUrl(post.platform, post.postId));
  if (matched) return serializeEntry({ ...matched, item: { ...matched.item, url: pageUrl.href } });

  const scope = adapter.platform === 'instagram'
    ? document.querySelector('main article, [role="dialog"] article, main')
    : document.querySelector('#noteContainer, .note-container, .note-detail-mask');
  if (!scope) throw new Error('当前页面没有可收录的图文');
  const videoEl = scope.querySelector<HTMLVideoElement>('video');
  const isVideo = pageUrl.pathname.startsWith('/reel') || !!videoEl || !!scope.querySelector('[class*="video-player"]');
  const isAvatarOrChrome = (image: HTMLImageElement) =>
    !!image.closest('.avatar, [class*="avatar"], .author-wrapper, .author-container, .comments-container, .comment-item, .interaction-container, header') ||
    /avatar|emoji|icon/i.test(image.currentSrc || image.src || '');
  const preferredPool = adapter.platform === 'xiaohongshu'
    ? [...scope.querySelectorAll<HTMLImageElement>(
        '.media-container img, .swiper-slide:not(.swiper-slide-duplicate) img, .note-slider-img img, .slider-container img, .img-container img'
      )]
    : [];
  const candidatePool = preferredPool.length > 0 ? preferredPool : [...scope.querySelectorAll<HTMLImageElement>('img')];
  const media = candidatePool
    .filter((image) => !isAvatarOrChrome(image) && image.complete && image.naturalWidth >= 160 && image.naturalHeight >= 120 && isOnScreen(image))
    .sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
  const mediaElement: Element | undefined = isVideo ? (videoEl ?? media) : media;
  if (!mediaElement) throw new Error('没有找到可见图片或视频画面');
  const text = cleanText((scope.querySelector('#detail-desc, [data-testid="post-comment-root"]') as HTMLElement | null)?.innerText
    || scope.querySelector('h1, #detail-title')?.textContent || media?.alt);
  const author = cleanText(scope.querySelector('.author .name, header a[href]')?.textContent, 80);
  const externalUrls = renderedExternalUrls(text, scope.querySelectorAll<HTMLAnchorElement>(
    '#detail-desc a[href], [data-testid="post-comment-root"] a[href]',
  ));
  const coverUrl = isVideo ? (videoEl?.poster || imageSrc(media)) : imageSrc(media);
  return serializeEntry({
    item: {
      ...post,
      url: pageUrl.href,
      mediaType: isVideo ? 'video' : 'image',
      title: titleFrom(text, document.title.slice(0, 200)),
      text,
      author,
      coverUrl,
      externalUrls,
    },
    mediaElement,
  });
}
