const TRACKING_PARAMS = [
  /^utm_/i,
  /^fbclid$/i,
  /^gclid$/i,
  /^mc_(cid|eid)$/i,
  /^ref$/i,
  /^ref_src$/i,
  /^spm$/i,
  /^share_source$/i,
  /^xsec_(token|source)$/i,
];

/**
 * Normalizes a URL into the dedupe key used as AssetItem.canonicalUrl:
 * lowercase host, no hash, no tracking params, sorted query, no trailing slash.
 */
export function canonicalizeUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  if (url.hostname.startsWith('www.')) url.hostname = url.hostname.slice(4);

  const kept = [...url.searchParams.entries()]
    .filter(([key]) => !TRACKING_PARAMS.some((re) => re.test(key)))
    .sort(([a], [b]) => a.localeCompare(b));
  url.search = '';
  for (const [key, value] of kept) url.searchParams.append(key, value);

  let out = url.toString();
  if (url.pathname !== '/' && out.endsWith('/')) out = out.slice(0, -1);
  if (url.pathname === '/' && !url.search) out = out.replace(/\/$/, '');
  return out;
}
