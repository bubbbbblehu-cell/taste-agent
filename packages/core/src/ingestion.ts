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
  z.object({ type: z.literal('start'), limit: HarvestLimitSchema }),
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
});

export type HarvestItem = z.infer<typeof HarvestItemSchema>;
export type HarvestEntry = z.infer<typeof HarvestEntrySchema>;
export type HarvestPageMessage = z.infer<typeof HarvestPageMessageSchema>;
export type HarvestCommand = z.infer<typeof HarvestCommandSchema>;
export type QuickCaptureRequest = z.infer<typeof QuickCaptureSchema>;
