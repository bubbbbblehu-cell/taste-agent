import { z } from 'zod';
import { TrialGenerateErrorSchema, TrialGenerateResponseSchema } from './schemas.js';

export const DirectProviderIdSchema = z.enum(['gemini', 'anthropic', 'openai', 'openrouter']);
export const ProviderIdSchema = z.enum([...DirectProviderIdSchema.options, 'trial']);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const ModelRoleSchema = z.enum(['parse', 'compile']);
export type ModelRole = z.infer<typeof ModelRoleSchema>;

export const ProviderConfigSchema = z.object({
  provider: ProviderIdSchema,
  baseUrl: z.string().url(),
  apiKey: z.string(),
  model: z.string(),
  trialRole: ModelRoleSchema.optional(),
  /** Optional USD prices per million tokens, used only to show cost estimates. */
  inputPricePerMTok: z.number().nonnegative().optional(),
  outputPricePerMTok: z.number().nonnegative().optional(),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const ModelSettingsSchema = z.object({
  parse: ProviderConfigSchema,
  compile: ProviderConfigSchema,
});
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;

export const PROVIDER_META: Record<
  ProviderId,
  { label: string; defaultBaseUrl: string; modelHint: string }
> = {
  gemini: {
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    modelHint: 'gemini-3.8-flash',
  },
  anthropic: {
    label: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    modelHint: 'claude-opus-5-5',
  },
  openai: {
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    modelHint: 'gpt-6.2-sol',
  },
  openrouter: {
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    modelHint: 'google/gemini-3.8-flash',
  },
  trial: { label: '好友试用', defaultBaseUrl: '', modelHint: '' },
};

export function defaultProviderConfig(provider: ProviderId): ProviderConfig {
  return {
    provider,
    baseUrl: PROVIDER_META[provider].defaultBaseUrl,
    apiKey: '',
    model: '',
  };
}

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  parse: defaultProviderConfig('gemini'),
  compile: defaultProviderConfig('anthropic'),
};

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

const PING_PROMPT = 'Reply with the single word: pong';

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function buildPingRequest(config: ProviderConfig): { url: string; init: RequestInit } {
  const base = trimSlash(config.baseUrl);
  const json = { 'content-type': 'application/json' };

  switch (config.provider) {
    case 'gemini':
      return {
        url: `${base}/v1beta/models/${encodeURIComponent(config.model)}:generateContent`,
        init: {
          method: 'POST',
          headers: { ...json, 'x-goog-api-key': config.apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: PING_PROMPT }] }],
            generationConfig: { maxOutputTokens: 16 },
          }),
        },
      };
    case 'anthropic':
      return {
        url: `${base}/v1/messages`,
        init: {
          method: 'POST',
          headers: {
            ...json,
            'x-api-key': config.apiKey,
            'anthropic-version': '2023-06-01',
            'anthropic-dangerous-direct-browser-access': 'true',
          },
          body: JSON.stringify({
            model: config.model,
            max_tokens: 16,
            messages: [{ role: 'user', content: PING_PROMPT }],
          }),
        },
      };
    case 'openai':
      return {
        url: `${base}/chat/completions`,
        init: {
          method: 'POST',
          headers: { ...json, authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({
            model: config.model,
            max_completion_tokens: 16,
            messages: [{ role: 'user', content: PING_PROMPT }],
          }),
        },
      };
    case 'openrouter':
      return {
        url: `${base}/chat/completions`,
        init: {
          method: 'POST',
          headers: {
            ...json,
            authorization: `Bearer ${config.apiKey}`,
            'x-title': 'Taste Agent',
          },
          body: JSON.stringify({
            model: config.model,
            max_tokens: 16,
            messages: [{ role: 'user', content: PING_PROMPT }],
          }),
        },
      };
    case 'trial':
      return {
        url: `${base}/v1/generate`,
        init: {
          method: 'POST',
          headers: { ...json, authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({
            role: config.trialRole, model: config.model, system: '', text: PING_PROMPT, maxOutputTokens: 16,
          }),
        },
      };
  }
}

function extractErrorMessage(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body) as {
      error?: { message?: string } | string;
      message?: string;
    };
    if (typeof parsed.error === 'string') return `${status} · ${parsed.error}`;
    if (parsed.error?.message) return `${status} · ${parsed.error.message}`;
    if (parsed.message) return `${status} · ${parsed.message}`;
  } catch {
    // Non-JSON error body
  }
  return `${status} · ${body.slice(0, 200) || 'Unknown error'}`;
}

/**
 * Sends a minimal generation request (≤16 output tokens) to verify the key,
 * base URL and model name together, so a passing test means real calls will work.
 */
export async function testProviderConnection(
  config: ProviderConfig,
  timeoutMs = 20000
): Promise<ConnectionTestResult> {
  const started = Date.now();
  if (!config.apiKey.trim()) {
    return { ok: false, latencyMs: 0, message: '请先填写 API Key' };
  }
  if (!config.model.trim()) {
    return { ok: false, latencyMs: 0, message: '请先填写模型名' };
  }

  const { url, init } = buildPingRequest(config);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, { ...init, signal: controller.signal, ...(config.provider === 'trial' ? { redirect: 'error' } : {}) });
    const latencyMs = Date.now() - started;
    if (res.ok) {
      if (config.provider === 'trial') {
        const body: unknown = await res.json();
        const failure = TrialGenerateErrorSchema.safeParse(body);
        if (failure.success) return { ok: false, latencyMs: Date.now() - started, message: failure.data.error.message };
        if (!TrialGenerateResponseSchema.safeParse(body).success) {
          return { ok: false, latencyMs: Date.now() - started, message: '试用服务返回了无法读取的模型结果。' };
        }
        return { ok: true, latencyMs: Date.now() - started, message: '连接成功' };
      }
      return { ok: true, latencyMs, message: `连接成功 · ${latencyMs}ms` };
    }
    const body = await res.text();
    return { ok: false, latencyMs, message: extractErrorMessage(body, res.status) };
  } catch (err) {
    const latencyMs = Date.now() - started;
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, latencyMs, message: `请求超时（${timeoutMs / 1000}s）` };
    }
    return {
      ok: false,
      latencyMs,
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
