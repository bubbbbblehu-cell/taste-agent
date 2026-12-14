import { z } from 'zod';

export const SourcePlatformSchema = z.enum([
  'instagram',
  'x',
  'xiaohongshu',
  'chrome_bookmark',
  'web',
  'local',
]);

/** How an item entered the library; independent of where its content is hosted. */
export const SourceEntrySchema = z.enum([
  'chrome_bookmark',
  'instagram',
  'x',
  'xiaohongshu',
  'quick_capture',
  'paste',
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

export const SurfaceArchetypeSchema = z.enum([
  'showcase',
  'editorial',
  'product_app',
  'marketing',
  'graphic',
]);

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
  /** Page or visual archetype so downstream distillation knows when showcase rules need adaptation. */
  surfaceArchetype: SurfaceArchetypeSchema.optional(),
  /** Concrete reason this piece actually works (e.g. relies on a 3D hero vs quiet hairline hierarchy). */
  aestheticAnchor: z.string().optional(),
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
  typeScale: z
    .object({
      heading: z.string().optional(),
      subheading: z.string().optional(),
      body: z.string().optional(),
    })
    .optional(),
  colors: z.object({
    background: z.array(z.string()),
    text: z.array(z.string()),
    accent: z.array(z.string()),
  }),
  borders: z.array(z.string()).optional(),
  radii: z.array(z.string()),
  containerRadii: z.array(z.string()).optional(),
  controlRadii: z.array(z.string()).optional(),
  shadows: z.array(z.string()),
  maxWidth: z.string().optional(),
});

export const TokenUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

export const UsageOperationSchema = z.enum([
  'analyze',
  'assign',
  'group',
  'distill',
  'compile',
  'point_chat',
]);

export const MAX_USAGE_LOG_ENTRIES = 500;

export const UsageLogEntrySchema = z.object({
  id: z.string(),
  at: z.string(),
  operation: UsageOperationSchema,
  label: z.string().max(240),
  provider: z.string(),
  model: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  estimatedCostUsd: z.number().nonnegative().optional(),
  assetId: z.string().optional(),
  capsuleId: z.string().optional(),
});

export const UsageTotalsSchema = z.object({
  calls: z.number().int().nonnegative().default(0),
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().default(0),
});

export const TrialGenerateResponseSchema = z.object({ text: z.string(), usage: TokenUsageSchema });
export const TrialGenerateErrorSchema = z.object({
  error: z.object({
    status: z.number().int().min(400).max(599),
    message: z.string(),
    retryAfterMs: z.number().positive().optional(),
  }),
});

/** Bookkeeping for the single-item analysis; absent until the asset has been analyzed. */
export const AssetAnalysisSchema = z.object({
  provider: z.string(),
  model: z.string(),
  analyzedAt: z.string(),
  usage: TokenUsageSchema,
  /** Why the model judged the item non-aesthetic, when it did. */
  noiseReason: z.string().optional(),
  /** Analyzed from a cover image and caption only (social videos without keyframes). */
  limitedPrecision: z.boolean().optional(),
  /** Last failure message; cleared on success. */
  error: z.string().optional(),
});

export const CapsuleSuggestionSchema = z.object({
  capsuleId: z.string(),
  reason: z.string().optional(),
});

export const AssetItemSchema = z.object({
  id: z.string(),
  sourcePlatform: SourcePlatformSchema,
  /** Missing on records created before entries were tracked; see `sourceEntryOf`. */
  sourceEntry: SourceEntrySchema.optional(),
  /** Location inside the entry, e.g. bookmark folders ["书签栏", "设计"] or ["推文外链", "@handle"]. */
  sourcePath: z.array(z.string()).optional(),
  mediaType: MediaTypeSchema,
  canonicalUrl: z.string(),
  /** Original address as seen in the browser (may carry share tokens needed to reopen it). */
  sourceUrl: z.string().optional(),
  /** Platform-native post id for social items. */
  postId: z.string().optional(),
  title: z.string(),
  /** Full caption / post text for social items. */
  text: z.string().optional(),
  author: z.string().optional(),
  /** External websites linked from the post (e.g. link cards in X bookmarks). */
  externalUrls: z.array(z.string()).optional(),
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
  analysis: AssetAnalysisSchema.optional(),
  capsuleIds: z.array(z.string()),
  /** AI's pick among existing capsules for an unassigned asset, awaiting user confirmation. */
  capsuleSuggestion: CapsuleSuggestionSchema.optional(),
});

export const ConstitutionRuleSchema = z.object({
  id: z.string(),
  text: z.string(),
  pinned: z.boolean().default(false),
  /** Written or edited by the user; re-distilling keeps it verbatim unless the references clearly contradict it. */
  userAuthored: z.boolean().optional(),
  /** The user's own wording, set when a re-distill revised a user-authored rule. */
  revisedFrom: z.string().optional(),
});

/** Versions kept per target, including the current one. */
export const MAX_PROMPT_VERSIONS = 10;

export const PromptLanguageSchema = z.enum(['en', 'zh']);

export const PromptSnapshotSchema = z.object({
  version: z.number().int().positive(),
  content: z.string(),
  userEdited: z.boolean().default(false),
  updatedAt: z.string(),
  language: PromptLanguageSchema.optional(),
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
  /** Language for newly compiled prompts; the constitution itself is always Chinese. */
  promptLanguage: PromptLanguageSchema.default('en'),
  /** Set whenever the constitution changes (AI distillation or user edit); prompts older than this are stale. */
  constitutionUpdatedAt: z.string().optional(),
  /** Assets the last AI distillation saw, to tell which members are not yet reflected. */
  distilledAssetIds: z.array(z.string()).default([]),
  updatedAt: z.string(),
});

export const SyncRecordIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const SyncedReferenceSchema = AssetItemSchema.extend({
  mediaPaths: z.array(z.string().regex(/^references\/media\/[A-Za-z0-9_-]{1,128}_\d+\.webp$/)).default([]),
});

export const SyncIndexSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  referenceIds: z.array(SyncRecordIdSchema).optional(),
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
export type SourceEntry = z.infer<typeof SourceEntrySchema>;
export type MediaType = z.infer<typeof MediaTypeSchema>;
export type AssetStatus = z.infer<typeof AssetStatusSchema>;
export type PromptTarget = z.infer<typeof PromptTargetSchema>;
export type PromptSnapshot = z.infer<typeof PromptSnapshotSchema>;
export type PromptLanguage = z.infer<typeof PromptLanguageSchema>;
export type TokenUsageRecord = z.infer<typeof TokenUsageSchema>;
export type UsageOperation = z.infer<typeof UsageOperationSchema>;
export type UsageLogEntry = z.infer<typeof UsageLogEntrySchema>;
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;
export type AssetAnalysis = z.infer<typeof AssetAnalysisSchema>;
export type ConstitutionRule = z.infer<typeof ConstitutionRuleSchema>;
export type CompiledPromptEntry = z.infer<typeof CompiledPromptEntrySchema>;
export type SurfaceArchetype = z.infer<typeof SurfaceArchetypeSchema>;
export type AestheticDNA = z.infer<typeof AestheticDNASchema>;
export type RawWebTokens = z.infer<typeof RawWebTokensSchema>;
export type AssetItem = z.infer<typeof AssetItemSchema>;
export type TasteCapsule = z.infer<typeof TasteCapsuleSchema>;
export type SyncIndex = z.infer<typeof SyncIndexSchema>;
