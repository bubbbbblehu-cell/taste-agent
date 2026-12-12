import { parseSocialPostUrl } from '@taste-agent/core';
import { cleanText, imageSrc, isOnScreen, isShown, renderedExternalUrls, titleFrom } from '../dom';
import type { ExtractedEntry, PlatformAdapter } from '../types';

export const xiaohongshuAdapter: PlatformAdapter = {
  platform: 'xiaohongshu',

  isCollectionReady(doc) {
    const selected = doc.querySelectorAll(
      '[role="tab"][aria-selected="true"], [role="tab"][data-state="active"], .reds-tab-item.active, .tab-item.active, ' +
      '.reds-tab-item.selected, .tabs [class*="active"], .tab-list [class*="active"]'
    );
    return [...selected].some((tab) => isShown(tab) && /^(?:收藏|我的收藏|收藏的笔记|Collections?|Saved)(?:\s*\d+)?$/i.test(tab.textContent?.trim() ?? ''))
      || !![...doc.querySelectorAll('.collect-list, .collection-list, .collected-notes')].find(isShown);
  },

  extract(doc) {
    const entries: ExtractedEntry[] = [];
    for (const card of (doc.querySelector('.collect-list, .collection-list, .collected-notes') ?? doc)
      .querySelectorAll<HTMLElement>('section.note-item, .note-item')) {
      if (!isOnScreen(card)) continue;
      const links = [...card.querySelectorAll<HTMLAnchorElement>('a[href]')];
      const parsed = links.map((a) => ({ a, post: parseSocialPostUrl(a.href) })).filter((item) => item.post?.platform === 'xiaohongshu');
      if (parsed.length === 0) continue;
      // The visible cover link carries xsec_token, which is required to reopen the note later.
      const preferred = parsed.find((x) => x.a.href.includes('xsec_token')) ?? parsed[0];
      const postId = preferred.post!.postId;

      const img = card.querySelector<HTMLImageElement>('a.cover img, .cover img, img');
      const title = cleanText(card.querySelector('.footer .title, a.title, .title')?.textContent, 200);
      const author = cleanText(card.querySelector('.author .name, .author-wrapper .name, .name')?.textContent, 80);
      const isVideo = !!card.querySelector('.play-icon, [class*="play-icon"], svg.play');

      entries.push({
        item: {
          platform: 'xiaohongshu',
          postId,
          url: preferred.a.href,
          title: titleFrom(title, `小红书笔记 ${postId.slice(0, 8)}`),
          text: title,
          author,
          mediaType: isVideo ? 'video' : 'image',
          coverUrl: imageSrc(img),
          externalUrls: renderedExternalUrls(title, links),
        },
        mediaElement: img ?? card,
      });
    }
    return entries;
  },

  blockedReason(doc, url) {
    if (url.pathname.includes('/website-login/captcha')) return '小红书要求验证';
    if (doc.querySelector('#red-captcha, .red-captcha, iframe[src*="captcha" i]')) return '出现验证码';
    if (isShown(doc.querySelector('.login-container, .login-modal'))) return '出现登录框，需要先登录小红书';
    return null;
  },
};
