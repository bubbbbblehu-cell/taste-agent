import { z } from 'zod';

export const HttpUrlSchema = z.string().max(8192).refine((value) => {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
  } catch {
    return false;
  }
}, 'Expected an HTTP(S) URL without credentials');

export const SocialPlatformSchema = z.enum(['instagram', 'x', 'xiaohongshu']);
export const HarvestLimitSchema = z.union([z.literal(10), z.literal(30), z.literal(50), z.literal(100)]);
export const HarvestItemSchema = z.object({
  platform: SocialPlatformSchema,
  postId: z.string().max(64),
  url: HttpUrlSchema,
  title: z.string().max(240),
  text: z.string().max(2000).optional(),
  author: z.string().max(200).optional(),
  /** Optional board / folder name when harvesting a specific collection (e.g. XHS /board/). */
  collectionName: z.string().max(120).optional(),
  mediaType: z.enum(['video', 'image']),
  coverUrl: z.string().max(20_000).optional(),
  externalUrls: z.array(z.string().max(8192)).max(15).optional(),
  skipReason: z.literal('text_only').optional(),
});
const ScreenRectSchema = z.object({
  x: z.number().finite().nonnegative(),
  y: z.number().finite().nonnegative(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});
const ViewportSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});
export const HarvestEntrySchema = z.object({
  item: HarvestItemSchema,
  rect: ScreenRectSchema.optional(),
  viewport: ViewportSchema,
  image: z.string().max(4_000_000).regex(/^data:image\/webp;base64,/).optional(),
});
export const HarvestPageMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), url: HttpUrlSchema }),
  z.object({
    type: z.literal('video_frame'),
    seq: z.number().int().positive(),
    frameIndex: z.number().int().nonnegative(),
    rect: ScreenRectSchema,
    viewport: ViewportSchema,
  }),
  z.object({
    type: z.literal('item'),
    seq: z.number().int().positive(),
    entry: HarvestEntrySchema,
  }),
  z.object({
    type: z.literal('finished'),
    reason: z.enum(['limit', 'end', 'blocked', 'stopped']),
    message: z.string().max(240).optional(),
  }),
]);
export const HarvestResultSchema = z.enum(['saved', 'duplicate', 'skipped', 'error']);
export const BackgroundToHarvestSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    limit: HarvestLimitSchema,
    skipKeywords: z.array(z.string().max(40)).max(80).optional(),
  }),
  z.object({
    type: z.literal('frame_ack'),
    seq: z.number().int().positive(),
    frameIndex: z.number().int().nonnegative(),
    ok: z.boolean(),
  }),
  z.object({ type: z.literal('ack'), seq: z.number().int().positive(), result: HarvestResultSchema }),
  z.object({ type: z.literal('pause') }),
  z.object({ type: z.literal('resume') }),
]);
export type BackgroundToHarvest = z.infer<typeof BackgroundToHarvestSchema>;
export type ItemResult = z.infer<typeof HarvestResultSchema>;

export const HarvestCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('harvest:start'), limit: HarvestLimitSchema }),
  z.object({ type: z.literal('harvest:pause') }),
  z.object({ type: z.literal('harvest:resume') }),
  z.object({ type: z.literal('harvest:stop') }),
  z.object({ type: z.literal('harvest:navigate') }),
]);
export const QuickCaptureSchema = z.object({
  type: z.literal('capture:quick'),
  tabId: z.number().int().nonnegative(),
  url: HttpUrlSchema,
  likes: z.string().max(2000).optional(),
  dislikes: z.string().max(2000).optional(),
  capsuleId: z.string().max(128).optional(),
  /** When true, replaces an already-saved website's screenshot and CSS tokens with the live foreground tab. */
  refreshMedia: z.boolean().optional(),
});

export type HarvestItem = z.infer<typeof HarvestItemSchema>;
export type HarvestEntry = z.infer<typeof HarvestEntrySchema>;
export type HarvestPageMessage = z.infer<typeof HarvestPageMessageSchema>;
export type HarvestCommand = z.infer<typeof HarvestCommandSchema>;
export type QuickCaptureRequest = z.infer<typeof QuickCaptureSchema>;

export const DEFAULT_HARVEST_SKIP_KEYWORDS: readonly string[] = [
  '招聘',
  '招募',
  '内推',
  '简历',
  '求职',
  '面试',
  '面经',
  '笔试',
  '高薪',
  '15薪',
  '16薪',
  '教程',
  '攻略',
  '干货',
  '评测',
  '避雷',
  '抽奖',
  '团购',
  '租房',
  'hiring',
];

export const HarvestFilterSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  keywords: z.array(z.string().trim().min(1).max(40)).max(80).default([...DEFAULT_HARVEST_SKIP_KEYWORDS]),
});

export type HarvestFilterSettings = z.infer<typeof HarvestFilterSettingsSchema>;

export const DEFAULT_HARVEST_FILTER_SETTINGS: HarvestFilterSettings = {
  enabled: true,
  keywords: [...DEFAULT_HARVEST_SKIP_KEYWORDS],
};

export function parseKeywordInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,，、;；]+/)) {
    const clean = part.trim().slice(0, 40);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 80) break;
  }
  return out;
}

/** Returns the first matched skip keyword when enabled, otherwise null. */
export function matchHarvestSkipKeyword(
  text: string | undefined,
  settings: HarvestFilterSettings
): string | null {
  if (!settings.enabled || !text?.trim() || settings.keywords.length === 0) return null;
  const hay = text.toLowerCase();
  for (const keyword of settings.keywords) {
    const needle = keyword.trim().toLowerCase();
    if (needle && hay.includes(needle)) return keyword;
  }
  return null;
}
