export type SocialPlatform = 'instagram' | 'x' | 'xiaohongshu';

export const SOCIAL_PLATFORM_LABEL: Record<SocialPlatform, string> = {
  instagram: 'Instagram',
  x: 'X',
  xiaohongshu: '小红书',
};

const POST_ID_PATTERN: Record<SocialPlatform, RegExp> = {
  instagram: /^[A-Za-z0-9_-]{5,64}$/,
  x: /^\d{5,25}$/,
  xiaohongshu: /^[0-9a-f]{24}$/i,
};

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function detectSocialPlatform(url: string): SocialPlatform | null {
  const host = hostOf(url);
  if (!host) return null;
  if (host === 'instagram.com' || host.endsWith('.instagram.com')) return 'instagram';
  if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com') return 'x';
  if (host === 'xiaohongshu.com' || host.endsWith('.xiaohongshu.com')) return 'xiaohongshu';
  return null;
}

/**
 * Dedupe key for a social post, independent of share tokens, handles or
 * /reel/ vs /p/ variants. Returns null for ids that do not look valid.
 */
export function canonicalPostUrl(platform: SocialPlatform, postId: string): string | null {
  if (!POST_ID_PATTERN[platform].test(postId)) return null;
  switch (platform) {
    case 'instagram':
      return `https://instagram.com/p/${postId}`;
    case 'x':
      return `https://x.com/i/status/${postId}`;
    case 'xiaohongshu':
      return `https://xiaohongshu.com/explore/${postId.toLowerCase()}`;
  }
}

export function parseSocialPostUrl(url: string): { platform: SocialPlatform; postId: string } | null {
  const platform = detectSocialPlatform(url);
  if (!platform) return null;
  const path = new URL(url).pathname;
  let match: RegExpMatchArray | null = null;
  if (platform === 'instagram') match = path.match(/\/(?:p|reels?|tv)\/([A-Za-z0-9_-]+)/);
  if (platform === 'x') match = path.match(/\/status(?:es)?\/(\d+)/);
  if (platform === 'xiaohongshu') {
    match =
      path.match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/i) ??
      path.match(/\/user\/profile\/[0-9a-f]+\/([0-9a-f]{24})/i) ??
      path.match(/\/board\/[0-9a-f]+\/([0-9a-f]{24})/i);
  }
  const postId = match?.[1];
  return postId && POST_ID_PATTERN[platform].test(postId) ? { platform, postId } : null;
}

/** Pulls every http(s) URL out of free text (chat logs, notes), trimming trailing punctuation. */
export function extractUrls(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"'`，。、；！？（）【】《》]+/gi) ?? [];
  return found.map((u) => u.replace(/[).,;:!?\]}>'"]+$/, ''));
}
