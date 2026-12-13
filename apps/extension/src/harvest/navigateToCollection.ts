/**
 * Self-contained functions injected on demand via `chrome.scripting.executeScript`
 * ONLY when the user explicitly clicks "前往我的收藏页" in the Side Panel.
 * Must not reference outer module closures so Chrome can serialize them cleanly.
 */

export interface NavigateCollectionResult {
  ok: boolean;
  /** Optional target URL for background to navigate to when SPA click is not used. */
  targetUrl?: string;
  message: string;
}

export async function navigateXiaohongshuToCollections(): Promise<NavigateCollectionResult> {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const isShown = (el: Element | null): el is HTMLElement => {
    if (!el || !(el instanceof HTMLElement)) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  const collectTabPattern = /^(?:收藏|我的收藏|收藏的笔记|Collections?|Saved)(?:\s*\d+)?$/i;

  const checkBlocked = (): string | null => {
    if (location.pathname.includes('/website-login/captcha')) return '小红书要求验证，请先完成验证后再重试';
    if (document.querySelector('#red-captcha, .red-captcha, iframe[src*="captcha" i]')) return '当前页面出现验证码，请先手动验证';
    if (isShown(document.querySelector('.login-container, .login-modal'))) return '请先登录小红书，登录后再点「前往我的收藏页」';
    return null;
  };

  const blockedNow = checkBlocked();
  if (blockedNow) return { ok: false, message: blockedNow };

  const isCollectionTabActive = (): boolean => {
    const params = new URLSearchParams(location.search);
    if (location.pathname.startsWith('/user/profile/') && params.get('tab') === 'collect') return true;
    const selected = document.querySelectorAll(
      '[role="tab"][aria-selected="true"], [role="tab"][data-state="active"], .reds-tab-item.active, .tab-item.active, ' +
      '.reds-tab-item.selected, .tabs [class*="active"], .tab-list [class*="active"], .reds-tabs-list [class*="active"]'
    );
    if ([...selected].some((tab) => isShown(tab) && collectTabPattern.test(tab.textContent?.trim() ?? ''))) {
      return true;
    }
    return !![...document.querySelectorAll('.collect-list, .collection-list, .collected-notes, #userCollected')].find(isShown);
  };

  const findCollectionTab = (): HTMLElement | null => {
    const candidates = document.querySelectorAll(
      '.reds-tabs-list [class*="tab"], .reds-tab-item, .tab-item, [role="tab"], .tabs [class*="tab"], .user-tabs *'
    );
    for (const el of candidates) {
      if (!isShown(el)) continue;
      const text = el.textContent?.trim() ?? '';
      if (collectTabPattern.test(text)) return el;
    }
    return null;
  };

  // Step 1: If not on personal profile yet, locate the logged-in user's "我" / profile link.
  if (!location.pathname.startsWith('/user/profile/')) {
    const navScope =
      document.querySelector('.side-bar, aside, nav, [class*="side-bar"], [class*="sidebar"]') ?? document;
    const profileLinks = [...navScope.querySelectorAll<HTMLAnchorElement>('a[href*="/user/profile/"]')].filter(isShown);
    const preferredLink =
      profileLinks.find((a) => /^(?:我|个人主页|Profile)$/i.test(a.textContent?.trim() ?? '')) ??
      profileLinks[0];

    if (!preferredLink) {
      const hasLoginCta = [...navScope.querySelectorAll('button, a, div')].some(
        (el) => isShown(el) && /^(?:登录|立即登录|注册\/登录)$/i.test(el.textContent?.trim() ?? '')
      );
      return {
        ok: false,
        message: hasLoginCta
          ? '看起来还未登录小红书，请先登录后再点「前往我的收藏页」'
          : '未在左侧栏找到「我」的个人主页入口，请手动点一下左侧「我」后再试',
      };
    }

    preferredLink.click();
    const deadline = Date.now() + 4500;
    while (Date.now() < deadline && !location.pathname.startsWith('/user/profile/')) {
      await sleep(180);
    }
    if (!location.pathname.startsWith('/user/profile/')) {
      const target = new URL(preferredLink.href, location.origin);
      target.searchParams.set('tab', 'collect');
      return { ok: true, targetUrl: target.href, message: '正在跳转到你的小红书收藏页…' };
    }
  }

  // Step 2: On profile page, switch to the "收藏" tab if not already active.
  if (!isCollectionTabActive()) {
    const waitTabDeadline = Date.now() + 3000;
    let tab: HTMLElement | null = findCollectionTab();
    while (!tab && Date.now() < waitTabDeadline) {
      await sleep(180);
      tab = findCollectionTab();
    }
    if (tab) {
      tab.click();
      const activeDeadline = Date.now() + 3000;
      while (Date.now() < activeDeadline && !isCollectionTabActive()) {
        await sleep(180);
      }
    } else {
      const target = new URL(location.href);
      target.searchParams.set('tab', 'collect');
      return { ok: true, targetUrl: target.href, message: '正在切换到你的小红书「收藏」页…' };
    }
  }

  const blockedAfter = checkBlocked();
  if (blockedAfter) return { ok: false, message: blockedAfter };
  if (!isCollectionTabActive()) {
    return { ok: false, message: '已打开个人主页，请手动点一下「收藏」标签后再开始收割' };
  }
  return { ok: true, message: '已进入你的小红书「收藏」页，可以点击「开始收割」了' };
}

export function navigateInstagramToSaved(): NavigateCollectionResult {
  const isShown = (el: Element | null): el is HTMLElement => {
    if (!el || !(el instanceof HTMLElement)) return false;
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };
  if (/^\/[^/]+\/saved(\/|$)/.test(location.pathname)) {
    return { ok: true, message: '已在 Instagram「已保存」页' };
  }
  if (document.querySelector('input[name="username"], form[id="loginForm"]')) {
    return { ok: false, message: '请先登录 Instagram，登录后再点「前往已保存页」' };
  }
  const directSaved = [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/saved"]')].find(isShown);
  if (directSaved) {
    return { ok: true, targetUrl: directSaved.href, message: '正在打开 Instagram「已保存」页…' };
  }
  const nav = document.querySelector('nav, [role="navigation"]') ?? document;
  const reserved = new Set(['', 'explore', 'reels', 'direct', 'accounts', 'stories', 'p', 'tv', 'create']);
  const profileLink = [...nav.querySelectorAll<HTMLAnchorElement>('a[href^="/"]')]
    .filter(isShown)
    .find((a) => {
      const match = new URL(a.href, location.origin).pathname.match(/^\/([^/]+)\/?$/);
      if (!match || reserved.has(match[1])) return false;
      const text = a.textContent?.trim() ?? '';
      return /profile|个人主页|主页/i.test(text) || !!a.querySelector('img');
    });
  if (!profileLink) {
    return { ok: false, message: '请先登录并点进个人主页的「已保存」页面' };
  }
  const username = new URL(profileLink.href, location.origin).pathname.replace(/^\/|\/$/g, '');
  return {
    ok: true,
    targetUrl: `${location.origin}/${username}/saved/`,
    message: '正在打开 Instagram「已保存」页…',
  };
}
