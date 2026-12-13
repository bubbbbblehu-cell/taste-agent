import { parseSocialPostUrl } from '@taste-agent/core';
import { cleanText, imageSrc, isOnScreen, isShown, renderedExternalUrls, titleFrom } from '../dom';
import type { ExtractedEntry, PlatformAdapter } from '../types';

const COLLECT_TAB_PATTERN = /^(?:收藏|我的收藏|收藏的笔记|Collections?|Saved)(?:\s*\d+)?$/i;

function findCollectionTab(doc: Document): HTMLElement | null {
  const candidates = doc.querySelectorAll<HTMLElement>(
    '.reds-tabs-list [class*="tab"], .reds-tab-item, .tab-item, [role="tab"], .tabs [class*="tab"], .user-tabs *'
  );
  for (const el of candidates) {
    if (isShown(el) && COLLECT_TAB_PATTERN.test(el.textContent?.trim() ?? '')) {
      return el;
    }
  }
  return null;
}

export const xiaohongshuAdapter: PlatformAdapter = {
  platform: 'xiaohongshu',

  isCollectionReady(doc) {
    try {
      const url = new URL(doc.location.href);
      if (url.pathname.startsWith('/user/profile/') && url.searchParams.get('tab') === 'collect') {
        return true;
      }
    } catch {
      // ignore invalid location
    }
    const selected = doc.querySelectorAll(
      '[role="tab"][aria-selected="true"], [role="tab"][data-state="active"], .reds-tab-item.active, .tab-item.active, ' +
      '.reds-tab-item.selected, .tabs [class*="active"], .tab-list [class*="active"], .reds-tabs-list [class*="active"]'
    );
    return (
      [...selected].some((tab) => isShown(tab) && COLLECT_TAB_PATTERN.test(tab.textContent?.trim() ?? '')) ||
      !![...doc.querySelectorAll('.collect-list, .collection-list, .collected-notes, #userCollected')].find(isShown)
    );
  },

  async ensureCollectionReady(doc) {
    if (this.isCollectionReady?.(doc)) return true;
    const tab = findCollectionTab(doc);
    if (!tab) return false;
    tab.click();
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      if (this.isCollectionReady?.(doc)) return true;
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    return !!this.isCollectionReady?.(doc);
  },

  extract(doc) {
    const entries: ExtractedEntry[] = [];
    const scope =
      [...doc.querySelectorAll('.collect-list, .collection-list, .collected-notes, #userCollected')].find(isShown) ??
      doc;
    for (const card of scope.querySelectorAll<HTMLElement>('section.note-item, .note-item')) {
      if (!isOnScreen(card)) continue;
      const links = [...card.querySelectorAll<HTMLAnchorElement>('a[href]')];
      const parsed = links
        .map((a) => ({ a, post: parseSocialPostUrl(a.href) }))
        .filter((item) => item.post?.platform === 'xiaohongshu');
      if (parsed.length === 0) continue;
      // The visible cover link carries xsec_token, which is required to reopen the note later.
      const preferred = parsed.find((x) => x.a.href.includes('xsec_token')) ?? parsed[0];
      const postId = preferred.post!.postId;

      const img = card.querySelector<HTMLImageElement>('a.cover img, .cover img, img[src*="xhscdn"], img');
      const title = cleanText(
        card.querySelector('.footer .title, a.title, .title span, .title')?.textContent,
        200
      );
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
