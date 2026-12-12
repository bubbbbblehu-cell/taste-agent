import type { AssetItem, SourceEntry } from './schemas.js';

export const SOURCE_ENTRIES: readonly SourceEntry[] = [
  'chrome_bookmark',
  'xiaohongshu',
  'x',
  'instagram',
  'quick_capture',
  'paste',
];

export const SOURCE_ENTRY_LABEL: Record<SourceEntry, string> = {
  chrome_bookmark: 'Chrome 书签',
  xiaohongshu: '小红书',
  x: 'X',
  instagram: 'Instagram',
  quick_capture: '随手收录',
  paste: '粘贴链接',
};

export function sourceEntryOf(asset: Pick<AssetItem, 'sourceEntry' | 'sourcePlatform'>): SourceEntry {
  if (asset.sourceEntry) return asset.sourceEntry;
  switch (asset.sourcePlatform) {
    case 'chrome_bookmark':
    case 'instagram':
    case 'x':
    case 'xiaohongshu':
      return asset.sourcePlatform;
    default:
      return 'quick_capture';
  }
}

/** True when `path` starts with every segment of `prefix`. */
export function pathStartsWith(path: readonly string[] | undefined, prefix: readonly string[]): boolean {
  if (prefix.length === 0) return true;
  if (!path || path.length < prefix.length) return false;
  return prefix.every((segment, i) => path[i] === segment);
}

export function formatSourcePath(asset: Pick<AssetItem, 'sourceEntry' | 'sourcePlatform' | 'sourcePath'>): string {
  return [SOURCE_ENTRY_LABEL[sourceEntryOf(asset)], ...(asset.sourcePath ?? [])].join(' / ');
}
