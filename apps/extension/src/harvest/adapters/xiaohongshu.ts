import { parseSocialPostUrl } from '@taste-agent/core';
import { cleanText, imageSrc, isOnScreen, isShown, renderedExternalUrls, titleFrom, visibleRect } from '../dom';
import type { ExtractedEntry, PlatformAdapter } from '../types';

const COLLECT_TAB_PATTERN = /^(?:收藏|我的收藏|收藏的笔记|Collections?|Saved)(?:\s*\d+)?$/i;
const BOARD_PATH_PATTERN = /^\/board\/[0-9a-f]+(?:\/|$)/i;

function isBoardPage(doc: Document): boolean {
  try {
    return BOARD_PATH_PATTERN.test(new URL(doc.location.href).pathname);
  } catch {
    return false;
  }
}

function readBoardName(doc: Document): string | undefined {
  if (!isBoardPage(doc)) return undefined;
  const heading = cleanText(
    doc.querySelector('.board-name, .board-title, .collection-title, [class*="board-name"], h1')?.textContent,
    80
  );
  if (heading && !/^我的收藏$|^小红书$/i.test(heading)) return heading;
  const fromTitle = cleanText(doc.title.replace(/\s*[-–_|·]\s*小红书.*$/i, ''), 80);
  if (fromTitle && !/^小红书$|^我的收藏$/i.test(fromTitle)) return fromTitle;
  return undefined;
}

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
    if (isBoardPage(doc)) return true;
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
    const collectionName = readBoardName(doc);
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
          collectionName,
          mediaType: isVideo ? 'video' : 'image',
          coverUrl: imageSrc(img),
          externalUrls: renderedExternalUrls(title, links),
        },
        mediaElement: img ?? card,
        cardElement: card,
      });
    }
    return entries;
  },

  async sampleVideo(entry, captureFrame, shouldStop) {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const trigger =
      entry.cardElement?.querySelector<HTMLElement>('a.cover, .cover, a[href]') ??
      (entry.cardElement as HTMLElement | undefined);
    if (!trigger) return;

    const modalSelector = '#noteContainer, .note-container, .note-detail-mask';
    const closeModal = async () => {
      const closeBtn = document.querySelector<HTMLElement>(
        '.close-circle, .close-box, .note-detail-mask [class*="close"], #noteContainer [class*="close"]'
      );
      if (closeBtn && isShown(closeBtn)) {
        closeBtn.click();
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
      const closeDeadline = Date.now() + 2_000;
      while (Date.now() < closeDeadline) {
        if (!document.querySelector('#noteContainer, .note-container')) break;
        await sleep(150);
      }
    };

    trigger.click();
    try {
      // Wait for the in-page note modal & <video> element to mount and become visible.
      const openDeadline = Date.now() + 5_000;
      let video: HTMLVideoElement | null = null;
      while (Date.now() < openDeadline && !shouldStop()) {
        const modal = document.querySelector(modalSelector);
        const candidate = modal?.querySelector<HTMLVideoElement>('video') ?? null;
        if (candidate && visibleRect(candidate)) {
          video = candidate;
          break;
        }
        await sleep(200);
      }
      if (!video || shouldStop()) return;

      // Capture richer caption text from the opened modal if present.
      const modal = document.querySelector(modalSelector);
      const fullDesc = cleanText(
        (modal?.querySelector('#detail-desc, .desc, .note-text') as HTMLElement | null)?.innerText
      );
      if (fullDesc && (!entry.item.text || fullDesc.length > entry.item.text.length)) {
        entry.item.text = fullDesc;
      }

      if (video.paused && !video.ended) {
        video.muted = true;
        void video.play().catch(() => undefined);
      }
      await sleep(700);

      let captured = 0;
      let lastTime = -1;
      for (let attempt = 0; attempt < 8 && captured < 6; attempt++) {
        if (shouldStop() || document.hidden) break;
        if (this.blockedReason(document, new URL(location.href))) break;
        const rect = visibleRect(video);
        if (!rect || rect.width < 80 || rect.height < 80) break;

        if (captured === 0 || video.currentTime > lastTime + 0.1 || attempt >= 5) {
          const ok = await captureFrame(rect, {
            x: scrollX,
            y: scrollY,
            width: innerWidth,
            height: innerHeight,
          });
          if (ok) {
            captured++;
            lastTime = video.currentTime;
          }
        }
        if (captured < 6) await sleep(1_200);
      }
    } finally {
      await closeModal();
      await sleep(400);
    }
  },

  blockedReason(doc, url) {
    if (url.pathname.includes('/website-login/captcha')) return '小红书要求验证';
    if (doc.querySelector('#red-captcha, .red-captcha, iframe[src*="captcha" i]')) return '出现验证码';
    if (isShown(doc.querySelector('.login-container, .login-modal'))) return '出现登录框，需要先登录小红书';
    return null;
  },
};
