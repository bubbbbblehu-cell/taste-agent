import { detectSocialPlatform } from '@taste-agent/core';
import { cleanText, imageSrc, isOnScreen, isShown, titleFrom } from '../dom';
import type { ExtractedEntry, PlatformAdapter } from '../types';

const STATUS_LINK = /\/([^/]+)\/status\/(\d+)/;

/** Prefer the larger rendition X serves for the same media id. */
function upgradeTwimg(src: string | undefined): string | undefined {
  if (!src || !src.includes('pbs.twimg.com')) return src;
  try {
    const url = new URL(src);
    if (url.searchParams.has('name')) url.searchParams.set('name', 'medium');
    return url.toString();
  } catch {
    return src;
  }
}

/**
 * X renders links as t.co redirects whose visible text holds the expanded URL
 * split across spans (with a trailing ellipsis). Recover it when possible and
 * fall back to the t.co address, which the background resolves later.
 */
function externalUrlFrom(link: HTMLAnchorElement): string | null {
  const href = link.href;
  let host: string;
  try {
    host = new URL(href).hostname;
  } catch {
    return null;
  }
  if (host !== 't.co' && (detectSocialPlatform(href) || host === 'twimg.com' || host.endsWith('.twimg.com'))) return null;
  if (host !== 't.co') return href;

  const shown = (link.textContent ?? '').replace(/…$/, '').trim();
  if (/^https?:\/\/\S+$/.test(shown) && !(link.textContent ?? '').endsWith('…')) return shown;
  return href;
}

export const xAdapter: PlatformAdapter = {
  platform: 'x',

  extract(doc) {
    const entries: ExtractedEntry[] = [];
    for (const article of doc.querySelectorAll<HTMLElement>('article[data-testid="tweet"], article[role="article"]')) {
      if (!isOnScreen(article)) continue;
      const statusLink =
        article.querySelector('a[href*="/status/"] time')?.closest('a') ??
        article.querySelector<HTMLAnchorElement>('a[href*="/status/"]');
      const match = statusLink?.getAttribute('href')?.match(STATUS_LINK);
      if (!statusLink || !match) continue;
      const [, handle, postId] = match;

      const textEl = article.querySelector<HTMLElement>('[data-testid="tweetText"]');
      const text = cleanText(textEl?.innerText);
      const name = cleanText(article.querySelector<HTMLElement>('[data-testid="User-Name"]')?.innerText, 80)?.split('\n')[0];

      const photo = article.querySelector<HTMLImageElement>('[data-testid="tweetPhoto"] img');
      const video = article.querySelector<HTMLVideoElement>('[data-testid="videoPlayer"] video, [data-testid="videoComponent"] video, video');
      const videoBox = article.querySelector('[data-testid="videoPlayer"], [data-testid="videoComponent"]');
      const poster = video?.poster || imageSrc(videoBox?.querySelector('img'));
      const cardImg = article.querySelector<HTMLImageElement>('[data-testid="card.wrapper"] img, [data-testid^="card.layout"] img');

      const links = [
        ...(textEl?.querySelectorAll<HTMLAnchorElement>('a[href]') ?? []),
        ...article.querySelectorAll<HTMLAnchorElement>('[data-testid="card.wrapper"] a[href]'),
      ];
      const externalUrls = [...new Set(links.map(externalUrlFrom).filter((u): u is string => !!u))].slice(0, 15);

      const isVideo = !!(video || videoBox);
      const coverUrl = upgradeTwimg(imageSrc(photo) ?? poster ?? imageSrc(cardImg));
      const author = name ? `${name} @${handle}` : `@${handle}`;

      entries.push({
        item: {
          platform: 'x',
          postId,
          url: new URL(statusLink.getAttribute('href')!, location.origin).toString(),
          title: titleFrom(text, `${author} 的推文`),
          text,
          author,
          mediaType: isVideo ? 'video' : 'image',
          coverUrl,
          externalUrls: externalUrls.length ? externalUrls : undefined,
          skipReason: !coverUrl && !isVideo && externalUrls.length === 0 ? 'text_only' : undefined,
        },
        mediaElement: photo ?? videoBox ?? cardImg ?? article,
      });
    }
    return entries;
  },

  blockedReason(doc, url) {
    if (url.pathname.startsWith('/i/flow/login') || url.pathname === '/login') return '需要先登录 X';
    if (doc.querySelector('iframe[src*="arkoselabs" i], iframe[src*="captcha" i], #arkose_iframe')) return '出现验证码';
    if (isShown(doc.querySelector('[data-testid="error-detail"]'))) return 'X 提示出错，可能触发了频率限制';
    if (!doc.querySelector('article') && isShown(doc.querySelector('[data-testid="loginButton"]'))) return '需要先登录 X';
    return null;
  },
};
