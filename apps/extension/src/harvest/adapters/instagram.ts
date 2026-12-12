import { parseSocialPostUrl } from '@taste-agent/core';
import { cleanText, imageSrc, isOnScreen, isShown, renderedExternalUrls, titleFrom } from '../dom';
import type { ExtractedEntry, PlatformAdapter } from '../types';

const POST_LINK = /\/(p|reels?|tv)\/([A-Za-z0-9_-]+)/;
const VIDEO_BADGE = 'svg[aria-label*="Reel" i], svg[aria-label*="Clip" i], svg[aria-label*="Video" i], svg[aria-label*="视频"]';

/** Grid alt text usually reads "Photo by NAME on DATE. May be an image of …". */
function authorFromAlt(alt: string): string | undefined {
  return alt.match(/^(?:Photo|Video) (?:shared )?by (.+?) (?:on|in|with) /i)?.[1] ?? alt.match(/^(.+?) 分享的/)?.[1];
}

export const instagramAdapter: PlatformAdapter = {
  platform: 'instagram',

  extract(doc) {
    const entries: ExtractedEntry[] = [];
    const scope = doc.querySelector('main') ?? doc.body;
    for (const link of scope.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const match = link.href.match(POST_LINK);
      if (!match || parseSocialPostUrl(link.href)?.platform !== 'instagram' || !isOnScreen(link)) continue;
      const img = link.querySelector('img');
      const alt = img?.getAttribute('alt') ?? '';
      const text = cleanText(alt);
      const isVideo = match[1].startsWith('reel') || match[1] === 'tv' || !!link.querySelector(VIDEO_BADGE);
      entries.push({
        item: {
          platform: 'instagram',
          postId: match[2],
          url: link.href,
          title: titleFrom(text, `Instagram ${isVideo ? 'Reel' : '帖子'} ${match[2]}`),
          text,
          author: cleanText(authorFromAlt(alt), 80),
          mediaType: isVideo ? 'video' : 'image',
          coverUrl: imageSrc(img),
          externalUrls: renderedExternalUrls(text),
        },
        mediaElement: img ?? link,
      });
    }
    return entries;
  },

  blockedReason(doc, url) {
    if (url.pathname.startsWith('/accounts/login')) return '需要先登录 Instagram';
    if (url.pathname.startsWith('/challenge')) return 'Instagram 要求安全验证';
    if (doc.querySelector('iframe[src*="captcha" i], iframe[src*="recaptcha" i]')) return '出现验证码';
    if (isShown(doc.querySelector('input[name="password"]'))) return '出现登录框，需要先登录 Instagram';
    return null;
  },
};
