import { detectSocialPlatform, type SocialPlatform } from '@taste-agent/core';

export interface PlatformPage {
  /** Entry URL opened when launching a social harvest from the workbench. */
  entryUrl: string;
  /** Short action label for the collection destination (e.g. 「收藏」页). */
  collectionLabel: string;
  /** Where the user should go, shown in the side panel. */
  hint: string;
  isCollectionPage(url: URL): boolean;
  /** Built from the on-demand entrypoints under entrypoints/content/. */
  script: `/content-scripts/${string}.js`;
}

export const PLATFORM_PAGES: Record<SocialPlatform, PlatformPage> = {
  instagram: {
    entryUrl: 'https://www.instagram.com/',
    collectionLabel: '「已保存」页',
    hint: '个人主页的「已保存」页面，打开「所有帖子」或一个收藏夹',
    isCollectionPage: (url) => /^\/[^/]+\/saved(\/|$)/.test(url.pathname),
    script: '/content-scripts/harvest-instagram.js',
  },
  x: {
    entryUrl: 'https://x.com/i/bookmarks',
    collectionLabel: '「书签」页',
    hint: '「书签」页面（x.com/i/bookmarks）',
    isCollectionPage: (url) => /^\/i\/bookmarks(?:\/|$)/.test(url.pathname),
    script: '/content-scripts/harvest-x.js',
  },
  xiaohongshu: {
    entryUrl: 'https://www.xiaohongshu.com/explore',
    collectionLabel: '「收藏」页',
    hint: '网页版个人主页的「收藏」标签或单个收藏专辑页',
    isCollectionPage: (url) =>
      url.pathname.startsWith('/user/profile/') || /^\/board\/[0-9a-f]+(?:\/|$)/i.test(url.pathname),
    script: '/content-scripts/harvest-xiaohongshu.js',
  },
};

export function collectionPlatform(url: string): SocialPlatform | null {
  try {
    const parsed = new URL(url);
    const platform = detectSocialPlatform(url);
    return platform && PLATFORM_PAGES[platform].isCollectionPage(parsed) ? platform : null;
  } catch {
    return null;
  }
}
