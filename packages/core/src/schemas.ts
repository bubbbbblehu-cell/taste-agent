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
  'curate',
  'calibrate',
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

export const CuratorSourceKindSchema = z.enum(['rss', 'arena_channel', 'gallery_html']);

export const CuratorSourceSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(80),
  url: z.string().url(),
  kind: CuratorSourceKindSchema,
  description: z.string().max(200).optional(),
  tags: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
  builtin: z.boolean().default(false),
  lastFetchedAt: z.string().optional(),
  lastError: z.string().optional(),
});

export const CuratorCandidateStatusSchema = z.enum(['pending', 'saved', 'skipped', 'disliked']);

export const CuratorCandidateSchema = z.object({
  id: z.string(),
  runId: z.string(),
  mode: z.enum(['capsule', 'scene', 'resurface']),
  targetCapsuleId: z.string().optional(),
  sceneQuery: z.string().optional(),
  sourceId: z.string(),
  sourceName: z.string(),
  url: z.string(),
  canonicalUrl: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  imageUrl: z.string().optional(),
  /** Local blob key in IndexedDB for cached <=512px WebP preview. */
  previewBlobKey: z.string().optional(),
  /** Set when mode === 'resurface' to link back to an existing local asset. */
  resurfaceAssetId: z.string().optional(),
  tags: z.array(z.string()).default([]),
  matchScore: z.number().min(1).max(10),
  reason: z.string(),
  matchedPrinciples: z.array(z.string()).default([]),
  surfaceArchetype: SurfaceArchetypeSchema.optional(),
  status: CuratorCandidateStatusSchema.default('pending'),
  savedAssetId: z.string().optional(),
  createdAt: z.string(),
});

export const CuratorFeedbackSchema = z.object({
  id: z.string(),
  canonicalUrl: z.string(),
  title: z.string(),
  sourceName: z.string(),
  verdict: z.enum(['saved', 'skipped', 'disliked']),
  reason: z.string().max(240).optional(),
  capsuleId: z.string().optional(),
  tags: z.array(z.string()).default([]),
  createdAt: z.string(),
});

export const CuratorScheduleFrequencySchema = z.enum(['off', 'daily', '3days', 'weekly']);

export const CuratorScheduleSchema = z.object({
  frequency: CuratorScheduleFrequencySchema.default('daily'),
  capsuleId: z.string().optional(),
  lastAutoRunAt: z.string().optional(),
  lastAutoError: z.string().optional(),
});

export const DEFAULT_CURATOR_SCHEDULE: z.infer<typeof CuratorScheduleSchema> = {
  frequency: 'daily',
};

export const CalibrationChoiceSchema = z.enum(['left', 'right', 'neither', 'skip']);

export const CalibrationPairRecordSchema = z.object({
  leftAssetId: z.string(),
  rightAssetId: z.string(),
  axisHint: z.string(),
  choice: CalibrationChoiceSchema,
});

export const CalibrationSuggestionSchema = z.object({
  text: z.string().min(4).max(200),
  evidence: z.string().max(120),
});

export const CalibrationSessionSchema = z.object({
  id: z.string(),
  capsuleId: z.string().optional(),
  pairs: z.array(CalibrationPairRecordSchema),
  headline: z.string().optional(),
  appliedPrinciples: z.array(z.string()).default([]),
  appliedAntiPatterns: z.array(z.string()).default([]),
  createdAt: z.string(),
});

export const SyncedFeedCandidateSchema = CuratorCandidateSchema.extend({
  /** Local WebP thumbnail path relative to TASTE_AGENT_DIR (e.g. feed/media/<id>.webp). */
  mediaPath: z.string().regex(/^feed\/media\/[A-Za-z0-9_-]{1,128}\.webp$/).optional(),
});

export const SyncedFeedFileSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  candidates: z.array(SyncedFeedCandidateSchema),
});

/** Single-segment filename for safe inbox/media/<file> resolution (prevents path traversal). */
export const SafeFilenameSchema = z.string().regex(/^[A-Za-z0-9._-]{1,128}$/).refine((s) => !s.includes('..'));

/**
 * Dropped by Codex (or other local workflows) into `<TASTE_AGENT_DIR>/inbox/*.json`
 * so Taste Agent workbench absorbs new photos, URLs, and notes on next sync.
 */
export const ExternalInboxItemSchema = z.object({
  kind: z.literal('asset').default('asset'),
  id: z.string().min(1).max(128).optional(),
  title: z.string().min(1).max(200),
  url: z.string().url().optional(),
  mediaType: z.enum(['website', 'image']).default('image'),
  /** Filename inside `<TASTE_AGENT_DIR>/inbox/media/<imageFile>` */
  imageFile: SafeFilenameSchema.optional(),
  likes: z.string().max(600).optional(),
  dislikes: z.string().max(600).optional(),
  capsuleId: z.string().optional(),
  capsuleName: z.string().max(120).optional(),
  sourceLabel: z.string().max(80).default('Codex'),
  createdAt: z.string().optional(),
});

/**
 * Feedback dropped by Codex into `<TASTE_AGENT_DIR>/inbox/feedback-*.json`
 * so mobile/Codex thumbs-down or skip decisions train Taste Feed locally.
 */
export const ExternalFeedbackItemSchema = z.object({
  kind: z.literal('feedback'),
  canonicalUrl: z.string().min(1),
  title: z.string().min(1).max(200),
  verdict: z.enum(['saved', 'skipped', 'disliked']),
  reason: z.string().max(240).optional(),
  capsuleId: z.string().optional(),
  tags: z.array(z.string()).default([]),
  sourceLabel: z.string().max(80).default('Codex'),
  createdAt: z.string().optional(),
});

/**
 * Aesthetic rule (principle or anti-pattern) dropped by Codex into `<TASTE_AGENT_DIR>/inbox/rule-*.json`
 * so conversational design corrections persist directly into the target capsule constitution.
 */
export const ExternalRuleItemSchema = z.object({
  kind: z.literal('rule'),
  ruleType: z.enum(['principle', 'anti_pattern']),
  text: z.string().trim().min(2).max(400),
  capsuleId: z.string().min(1).max(128).optional(),
  capsuleName: z.string().max(120).optional(),
  pinned: z.boolean().default(false),
  evidence: z.string().max(300).optional(),
  sourceLabel: z.string().max(80).default('Codex'),
  createdAt: z.string().optional(),
});

export type CuratorSourceKind = z.infer<typeof CuratorSourceKindSchema>;
export type CuratorSource = z.infer<typeof CuratorSourceSchema>;
export type CuratorCandidateStatus = z.infer<typeof CuratorCandidateStatusSchema>;
export type CuratorCandidate = z.infer<typeof CuratorCandidateSchema>;
export type CuratorFeedback = z.infer<typeof CuratorFeedbackSchema>;
export type CuratorScheduleFrequency = z.infer<typeof CuratorScheduleFrequencySchema>;
export type CuratorSchedule = z.infer<typeof CuratorScheduleSchema>;
export type CalibrationChoice = z.infer<typeof CalibrationChoiceSchema>;
export type CalibrationPairRecord = z.infer<typeof CalibrationPairRecordSchema>;
export type CalibrationSuggestion = z.infer<typeof CalibrationSuggestionSchema>;
export type CalibrationSession = z.infer<typeof CalibrationSessionSchema>;
export type SyncedFeedCandidate = z.infer<typeof SyncedFeedCandidateSchema>;
export type SyncedFeedFile = z.infer<typeof SyncedFeedFileSchema>;
export type ExternalInboxItem = z.infer<typeof ExternalInboxItemSchema>;
export type ExternalFeedbackItem = z.infer<typeof ExternalFeedbackItemSchema>;
export type ExternalRuleItem = z.infer<typeof ExternalRuleItemSchema>;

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
