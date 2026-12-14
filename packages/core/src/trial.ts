import { z } from 'zod';
import { DirectProviderIdSchema, ModelRoleSchema, type ModelSettings } from './providers.js';

function secureEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export const TrialEndpointSchema = z.string().trim().refine(secureEndpoint, '请填写 HTTPS 服务地址');
export const TrialInviteSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{32,128}$/, '试用码格式不正确');
const ModelIdSchema = z.string().trim().min(1).max(200);

export const TrialModelSchema = z.object({
  id: ModelIdSchema,
  label: z.string().trim().min(1).max(80),
  roles: z.array(ModelRoleSchema).min(1).max(2),
  supportsImages: z.boolean(),
}).refine((model) => !model.roles.includes('parse') || model.supportsImages, '解析模型必须支持图片');

export const TrialCatalogSchema = z.object({ models: z.array(TrialModelSchema).min(1).max(50) });
export type TrialCatalog = z.infer<typeof TrialCatalogSchema>;
export type TrialModel = z.infer<typeof TrialModelSchema>;

export const TrialCredentialsSchema = z.object({ baseUrl: TrialEndpointSchema, invite: TrialInviteSchema });
export type TrialCredentials = z.infer<typeof TrialCredentialsSchema>;

const CODE_PREFIX = 'ta1.';

export function encodeTrialCode(credentials: TrialCredentials): string {
  const bytes = new TextEncoder().encode(JSON.stringify(TrialCredentialsSchema.parse(credentials)));
  const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
  return CODE_PREFIX + base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeTrialCode(code: string): TrialCredentials {
  const value = code.trim();
  const encoded = value.slice(CODE_PREFIX.length);
  if (!value.startsWith(CODE_PREFIX) || !/^[A-Za-z0-9_-]{1,4000}$/.test(encoded)) {
    throw new Error('试用码格式不正确。');
  }
  try {
    const binary = atob(encoded.replace(/-/g, '+').replace(/_/g, '/'));
    const json = new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
    return TrialCredentialsSchema.parse(JSON.parse(json));
  } catch {
    throw new Error('试用码中的服务地址或凭据无效。');
  }
}

export const TrialSettingsSchema = TrialCredentialsSchema.extend({
  active: z.boolean(),
  parseModel: ModelIdSchema,
  compileModel: ModelIdSchema,
});
export type TrialSettings = z.infer<typeof TrialSettingsSchema>;

export const TrialGenerateRequestSchema = z.object({
  role: ModelRoleSchema,
  model: ModelIdSchema,
  system: z.string().max(120_000),
  text: z.string().max(400_000),
  images: z.array(z.object({
    mimeType: z.literal('image/webp'),
    base64: z.string().min(4).max(4_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })).max(3).optional(),
  json: z.boolean().optional(),
  maxOutputTokens: z.number().int().min(1).max(6000),
  temperature: z.number().min(0).max(2).optional(),
});

export const TrialRelayConfigSchema = z.object({
  upstream: z.object({ provider: DirectProviderIdSchema, baseUrl: TrialEndpointSchema }),
  models: TrialCatalogSchema.shape.models,
  requestsPerMinute: z.number().int().min(1).max(120).default(12),
  maxConcurrent: z.number().int().min(1).max(8).default(3),
}).superRefine(({ models }, ctx) => {
  if (new Set(models.map((model) => model.id)).size !== models.length) {
    ctx.addIssue({ code: 'custom', path: ['models'], message: '模型 ID 重复' });
  }
  for (const role of ModelRoleSchema.options) {
    if (!models.some((model) => model.roles.includes(role))) {
      ctx.addIssue({ code: 'custom', path: ['models'], message: `至少需要一个 ${role} 模型` });
    }
  }
});

export function trialModelSettings(settings: TrialSettings): ModelSettings {
  const shared = { provider: 'trial' as const, baseUrl: settings.baseUrl, apiKey: settings.invite };
  return {
    parse: { ...shared, model: settings.parseModel, trialRole: 'parse' },
    compile: { ...shared, model: settings.compileModel, trialRole: 'compile' },
  };
}

export async function fetchTrialCatalog(credentials: TrialCredentials, signal?: AbortSignal): Promise<TrialCatalog> {
  const { baseUrl, invite } = TrialCredentialsSchema.parse(credentials);
  const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/models`, {
    headers: { authorization: `Bearer ${invite}` },
    signal,
    redirect: 'error',
    cache: 'no-store',
  });
  if (response.status === 401 || response.status === 403) throw new Error('试用码无效或已停用。');
  if (!response.ok) throw new Error(`试用服务返回 HTTP ${response.status}。`);
  return TrialCatalogSchema.parse(await response.json());
}
