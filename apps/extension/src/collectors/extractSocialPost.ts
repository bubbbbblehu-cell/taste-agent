import type { SocialPlatform } from '@taste-agent/core';
import { compressToWebp, type CompressedImage } from './image';

export interface SocialPostImageCandidate {
  url?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface ExtractedSocialPost {
  blocked?: string;
  isVideo?: boolean;
  title?: string;
  text?: string;
  author?: string;
  viewport: { x: number; y: number; width: number; height: number };
  images: SocialPostImageCandidate[];
}

/**
 * Self-contained function injected on demand into a social post tab to extract
 * ONLY the inner post images and metadata — never the platform UI shell or CSS tokens.
 */
export function extractSocialPostInPage(platform: SocialPlatform): ExtractedSocialPost {
  const viewport = { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight };
  const isShown = (el: Element | null): boolean => {
    if (!el) return false;
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
  };
  const visibleRect = (el: Element) => {
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    const right = Math.min(innerWidth, r.right);
    const bottom = Math.min(innerHeight, r.bottom);
    const width = right - x;
    const height = bottom - y;
    return width >= 80 && height >= 80 ? { x, y, width, height } : undefined;
  };
  const clean = (value: string | null | undefined, max = 2000) => {
    const text = value?.replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
    return text ? text.slice(0, max) : undefined;
  };
  const imageSrc = (img: HTMLImageElement) => {
    const src = img.currentSrc || img.src;
    return src && !src.startsWith('data:image/gif') ? src : undefined;
  };

  if (platform === 'xiaohongshu') {
    if (location.pathname.includes('/website-login/captcha') || document.querySelector('#red-captcha, .red-captcha, iframe[src*="captcha" i]')) {
      return { blocked: '小红书出现验证码，请在已登录标签页手动收录', viewport, images: [] };
    }
    if (isShown(document.querySelector('.login-container, .login-modal')) && !document.querySelector('#noteContainer, .note-container')) {
      return { blocked: '需要登录小红书后才能查看该笔记，请在已登录标签页收录', viewport, images: [] };
    }
    const root = document.querySelector('#noteContainer, .note-container, .note-detail-mask, .note-scroller');
    if (!root) {
      return { blocked: '未识别到小红书笔记正文，请在已登录标签页收录', viewport, images: [] };
    }
    const isAvatarOrChrome = (img: HTMLImageElement) =>
      !!img.closest('.avatar, [class*="avatar"], .author-wrapper, .author-container, .comments-container, .comment-item, .interaction-container, .side-bar, header, nav') ||
      /avatar|emoji|icon/i.test(img.currentSrc || img.src || '');

    const galleryImgs = [
      ...root.querySelectorAll<HTMLImageElement>(
        '.media-container img, .swiper-slide:not(.swiper-slide-duplicate) img, .note-slider-img img, .slider-container img, .img-container img, [class*="carousel"] img'
      ),
    ].filter((img) => !isAvatarOrChrome(img));

    const fallbackImgs =
      galleryImgs.length > 0
        ? galleryImgs
        : [...root.querySelectorAll<HTMLImageElement>('img')].filter(
            (img) => !isAvatarOrChrome(img) && img.naturalWidth >= 180 && img.naturalHeight >= 140
          );

    const seen = new Set<string>();
    const images: SocialPostImageCandidate[] = [];
    for (const img of fallbackImgs) {
      const url = imageSrc(img);
      const rect = visibleRect(img);
      if (!url && !rect) continue;
      const key = url ? url.split('?')[0] : `rect:${Math.round(rect!.x)}:${Math.round(rect!.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      images.push({ url, rect });
      if (images.length >= 6) break;
    }

    const videoEl = root.querySelector<HTMLVideoElement>('video');
    const hasVideo = !!videoEl || !!root.querySelector('[class*="video-player"]');
    if (hasVideo && images.length === 0) {
      const rect = videoEl ? visibleRect(videoEl) : undefined;
      const poster = videoEl?.poster || undefined;
      if (poster || rect) images.push({ url: poster, rect });
    }

    const titleEl = root.querySelector('#detail-title, .title');
    const descEl = root.querySelector('#detail-desc, .desc, .note-text') as HTMLElement | null;
    const title = clean(titleEl?.textContent, 200);
    const text = clean(descEl?.innerText || title);
    const author = clean(root.querySelector('.author .name, .author-wrapper .name, .username')?.textContent, 80);
    return {
      isVideo: hasVideo && images.length <= 1 ? true : undefined,
      title: title || clean(text?.split('\n')[0], 120),
      text,
      author,
      viewport,
      images,
    };
  }

  if (platform === 'instagram') {
    if (document.querySelector('input[name="username"], form[id="loginForm"]')) {
      return { blocked: '需要登录 Instagram 后在已登录标签页收录', viewport, images: [] };
    }
    const root = document.querySelector('main article, [role="dialog"] article');
    if (!root) return { blocked: '未识别到 Instagram 帖子正文', viewport, images: [] };
    if (location.pathname.startsWith('/reel') || (root.querySelector('video') && !root.querySelector('img[srcset]'))) {
      return { isVideo: true, viewport, images: [] };
    }
    const seen = new Set<string>();
    const images: SocialPostImageCandidate[] = [];
    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
      if (img.closest('header') || img.naturalWidth < 180 || img.naturalHeight < 140) continue;
      const url = imageSrc(img);
      const rect = visibleRect(img);
      if (!url && !rect) continue;
      const key = url ?? `rect:${Math.round(rect!.x)}:${Math.round(rect!.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      images.push({ url, rect });
      if (images.length >= 6) break;
    }
    const text = clean(root.querySelector('h1, [data-testid="post-comment-root"]')?.textContent);
    const author = clean(root.querySelector('header a[href]')?.textContent, 80);
    return { title: clean(text?.split('\n')[0], 120), text, author, viewport, images };
  }

  // X (Twitter)
  const tweet = document.querySelector('article[data-testid="tweet"]');
  if (!tweet) {
    return { blocked: '需要登录 X 后在已登录标签页收录', viewport, images: [] };
  }
  const seen = new Set<string>();
  const images: SocialPostImageCandidate[] = [];
  for (const img of tweet.querySelectorAll<HTMLImageElement>('[data-testid="tweetPhoto"] img')) {
    const url = imageSrc(img);
    const rect = visibleRect(img);
    if (!url && !rect) continue;
    const key = url ?? `rect:${Math.round(rect!.x)}:${Math.round(rect!.y)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    images.push({ url, rect });
    if (images.length >= 6) break;
  }
  if (images.length === 0 && tweet.querySelector('video, [data-testid="videoPlayer"]')) {
    return { isVideo: true, viewport, images: [] };
  }
  const text = clean((tweet.querySelector('[data-testid="tweetText"]') as HTMLElement | null)?.innerText);
  const author = clean(tweet.querySelector('[data-testid="User-Name"]')?.textContent, 80);
  return { title: clean(text?.split('\n')[0], 120), text, author, viewport, images };
}

export async function cropImageBlobToRect(
  sourceBlob: Blob,
  rect: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number }
): Promise<CompressedImage> {
  const bitmap = await createImageBitmap(sourceBlob);
  try {
    const sx = bitmap.width / Math.max(1, viewport.width);
    const sy = bitmap.height / Math.max(1, viewport.height);
    const x = Math.max(0, Math.floor(rect.x * sx));
    const y = Math.max(0, Math.floor(rect.y * sy));
    const width = Math.min(bitmap.width - x, Math.ceil(rect.width * sx));
    const height = Math.min(bitmap.height - y, Math.ceil(rect.height * sy));
    if (width < 2 || height < 2) throw new Error('目标图片不在当前视口内');
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法裁剪图片');
    ctx.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
    return await compressToWebp(await canvas.convertToBlob());
  } finally {
    bitmap.close();
  }
}
