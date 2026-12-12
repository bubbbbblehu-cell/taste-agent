import type { SocialPlatform } from '@taste-agent/core';

interface PlatformPage {
  /** Where the user should go, shown in the side panel. */
  hint: string;
  isCollectionPage(url: URL): boolean;
  /** Runtime-registered content script built from entrypoints/harvest-<platform>.content.ts. */
  script: `/content-scripts/${string}.js`;
}

export const PLATFORM_PAGES: Record<SocialPlatform, PlatformPage> = {
  instagram: {
    hint: '个人主页的「已保存」页面（instagram.com/你的用户名/saved）',
    isCollectionPage: (url) => /^\/[^/]+\/saved(\/|$)/.test(url.pathname),
    script: '/content-scripts/harvest-instagram.js',
  },
  x: {
    hint: '「书签」页面（x.com/i/bookmarks）',
    isCollectionPage: (url) => url.pathname.startsWith('/i/bookmarks'),
    script: '/content-scripts/harvest-x.js',
  },
  xiaohongshu: {
    hint: '网页版个人主页，并切换到「收藏」标签',
    isCollectionPage: (url) => url.pathname.startsWith('/user/profile/'),
    script: '/content-scripts/harvest-xiaohongshu.js',
  },
};
