import { z } from 'zod';

export const SourcePlatformSchema = z.enum([
  'instagram',
  'x',
  'xiaohongshu',
  'chrome_bookmark',
  'web',
  'local',
]);

export const MediaTypeSchema = z.enum(['website', 'video', 'image']);

export const AssetStatusSchema = z.enum([
  'pending',
  'analyzing',
  'ready',
  'noise',
  'needs_manual',
  'failed',
]);

export const PromptTargetSchema = z.enum([
  'ui_code',
  'video_gen',
  'image_gen',
  'general',
]);

export const PaletteEntrySchema = z.object({
  hex: z.string(),
  role: z.enum(['bg', 'surface', 'text', 'accent']),
  weight: z.number().min(0).max(1),
});

export const AestheticDNASchema = z.object({
  domain: z.enum([
    'web_ui',
    'mobile_ui',
    'video_film',
    'motion_graphic',
    'editorial_graphic',
    'photography',
    'other',
  ]),
  summary: z.string(),
  palette: z.array(PaletteEntrySchema),
  visualTraits: z.object({
    density: z.enum(['airy', 'balanced', 'dense']),
    contrast: z.enum(['low', 'medium', 'high']),
    typographyMood: z.string().optional(),
    surfaceStyle: z.string().optional(),
    composition: z.string().optional(),
  }),
  videoTraits: z
    .object({
      pacing: z.enum(['slow', 'medium', 'fast', 'rhythmic']),
      cameraMovement: z.array(z.string()),
      colorGrading: z.string(),
      editingStyle: z.string(),
      subtitleStyle: z.string().optional(),
    })
    .optional(),
  inferredAntiPatterns: z.array(z.string()),
  tags: z.array(z.string()),
  aestheticScore: z.number().min(1).max(10),
});

export const RawWebTokensSchema = z.object({
  fonts: z.object({
    heading: z.array(z.string()),
    body: z.array(z.string()),
  }),
  colors: z.object({
    background: z.array(z.string()),
    text: z.array(z.string()),
    accent: z.array(z.string()),
  }),
  radii: z.array(z.string()),
  shadows: z.array(z.string()),
  maxWidth: z.string().optional(),
});

export const AssetItemSchema = z.object({
  id: z.string(),
  sourcePlatform: SourcePlatformSchema,
  mediaType: MediaTypeSchema,
  canonicalUrl: z.string(),
  title: z.string(),
  author: z.string().optional(),
  capturedAt: z.string(),
  localMedia: z.object({
    coverBlobKey: z.string().optional(),
    frameBlobKeys: z.array(z.string()).optional(),
  }),
  rawWebTokens: RawWebTokensSchema.optional(),
  userNote: z
    .object({
      likes: z.string().optional(),
      dislikes: z.string().optional(),
    })
    .optional(),
  status: AssetStatusSchema,
  dna: AestheticDNASchema.optional(),
  capsuleIds: z.array(z.string()),
});

export const ConstitutionRuleSchema = z.object({
  id: z.string(),
  text: z.string(),
  pinned: z.boolean().default(false),
});

/** Versions kept per target, including the current one. */
export const MAX_PROMPT_VERSIONS = 10;

export const PromptSnapshotSchema = z.object({
  version: z.number().int().positive(),
  content: z.string(),
  userEdited: z.boolean().default(false),
  updatedAt: z.string(),
});

export const CompiledPromptEntrySchema = PromptSnapshotSchema.extend({
  /** Previous versions, oldest first; never includes the current version. */
  history: z.array(PromptSnapshotSchema).max(MAX_PROMPT_VERSIONS - 1).default([]),
});

export const TasteCapsuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  primaryMedia: z.enum(['website', 'video', 'mixed']),
  assetIds: z.array(z.string()),
  constitution: z.object({
    positioning: z.string(),
    principles: z.array(ConstitutionRuleSchema),
    antiPatterns: z.array(ConstitutionRuleSchema),
    tokenSummary: z.object({
      palette: z.array(z.string()),
      typographyNotes: z.string().optional(),
      pacingNotes: z.string().optional(),
    }),
  }),
  compiledPrompts: z.record(PromptTargetSchema, CompiledPromptEntrySchema),
  updatedAt: z.string(),
});

export const SyncIndexSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  capsules: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      description: z.string(),
      primaryMedia: z.enum(['website', 'video', 'mixed']),
      assetCount: z.number().int().nonnegative(),
      updatedAt: z.string(),
    })
  ),
});

export type SourcePlatform = z.infer<typeof SourcePlatformSchema>;
export type MediaType = z.infer<typeof MediaTypeSchema>;
export type AssetStatus = z.infer<typeof AssetStatusSchema>;
export type PromptTarget = z.infer<typeof PromptTargetSchema>;
export type PromptSnapshot = z.infer<typeof PromptSnapshotSchema>;
export type CompiledPromptEntry = z.infer<typeof CompiledPromptEntrySchema>;
export type AestheticDNA = z.infer<typeof AestheticDNASchema>;
export type RawWebTokens = z.infer<typeof RawWebTokensSchema>;
export type AssetItem = z.infer<typeof AssetItemSchema>;
export type TasteCapsule = z.infer<typeof TasteCapsuleSchema>;
export type SyncIndex = z.infer<typeof SyncIndexSchema>;
