import type { z } from 'zod';
import type { ProviderConfig } from './providers.js';
import { TrialGenerateErrorSchema, TrialGenerateResponseSchema } from './schemas.js';

export interface ImagePart {
  mimeType: string;
  /** Base64 payload without the `data:` prefix. */
  base64: string;
}

export interface ModelRequest {
  system: string;
  text: string;
  images?: ImagePart[];
  /** Ask the provider for a JSON-only response where it supports one. */
  json?: boolean;
  /** Enable native Google Search grounding when using a Gemini provider. */
  googleSearch?: boolean;
  maxOutputTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** The trial relay rejects endpoint redirects while holding upstream credentials. */
  rejectRedirects?: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface GroundingLink {
  url: string;
  title?: string;
}

export interface ModelResponse {
  text: string;
  usage: TokenUsage;
  groundingLinks?: GroundingLink[];
}

export type ModelErrorKind = 'auth' | 'rate_limit' | 'server' | 'bad_request' | 'network' | 'timeout' | 'invalid_output';

export class ModelCallError extends Error {
  constructor(
    message: string,
    readonly kind: ModelErrorKind,
    readonly status?: number,
    readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = 'ModelCallError';
  }
}

export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0 };

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens };
}

const DEFAULT_MAX_OUTPUT = 4096;
const DEFAULT_TIMEOUT_MS = 120_000;

const trimSlash = (url: string) => url.replace(/\/+$/, '');

function buildRequest(config: ProviderConfig, req: ModelRequest): { url: string; init: RequestInit } {
  const base = trimSlash(config.baseUrl);
  const images = req.images ?? [];
  const maxTokens = req.maxOutputTokens ?? DEFAULT_MAX_OUTPUT;
  const headers: Record<string, string> = { 'content-type': 'application/json' };

  switch (config.provider) {
    case 'gemini':
      headers['x-goog-api-key'] = config.apiKey;
      return {
        url: `${base}/v1beta/models/${encodeURIComponent(config.model)}:generateContent`,
        init: {
          method: 'POST',
          headers,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: req.system }] },
            contents: [
              {
                role: 'user',
                parts: [...images.map((i) => ({ inlineData: { mimeType: i.mimeType, data: i.base64 } })), { text: req.text }],
              },
            ],
            ...(req.googleSearch ? { tools: [{ google_search: {} }] } : {}),
            generationConfig: {
              maxOutputTokens: maxTokens,
              ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
              ...(req.json && !req.googleSearch ? { responseMimeType: 'application/json' } : {}),
            },
          }),
        },
      };

    case 'anthropic':
      headers['x-api-key'] = config.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
      return {
        url: `${base}/v1/messages`,
        init: {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: config.model,
            max_tokens: maxTokens,
            system: req.system,
            ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
            messages: [
              {
                role: 'user',
                content: [
                  ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mimeType, data: i.base64 } })),
                  { type: 'text', text: req.text },
                ],
              },
            ],
          }),
        },
      };

    case 'openai':
    case 'openrouter': {
      headers.authorization = `Bearer ${config.apiKey}`;
      if (config.provider === 'openrouter') headers['x-title'] = 'Taste Agent';
      const content = [
        { type: 'text', text: req.text },
        ...images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mimeType};base64,${i.base64}` } })),
      ];
      return {
        url: `${base}/chat/completions`,
        init: {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: config.model,
            messages: [
              { role: 'system', content: req.system },
              { role: 'user', content },
            ],
            // OpenAI reasoning models reject `max_tokens` and custom temperatures.
            ...(config.provider === 'openai'
              ? { max_completion_tokens: maxTokens }
              : {
                  max_tokens: maxTokens,
                  ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
                }),
            ...(req.json ? { response_format: { type: 'json_object' } } : {}),
          }),
        },
      };
    }
    case 'trial':
      return {
        url: `${base}/v1/generate`,
        init: {
          method: 'POST',
          headers: { ...headers, authorization: `Bearer ${config.apiKey}` },
          body: JSON.stringify({
            role: config.trialRole,
            model: config.model,
            system: req.system,
            text: req.text,
            images,
            json: req.json,
            maxOutputTokens: maxTokens,
            temperature: req.temperature,
          }),
        },
      };
  }
}

interface GeminiBody {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
    groundingMetadata?: {
      groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
    };
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  promptFeedback?: { blockReason?: string };
}
interface AnthropicBody {
  content?: { type: string; text?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}
interface ChatBody {
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function parseResponse(config: ProviderConfig, body: unknown): ModelResponse {
  switch (config.provider) {
    case 'gemini': {
      const b = body as GeminiBody;
      if (b.promptFeedback?.blockReason) {
        throw new ModelCallError(`模型拒绝处理：${b.promptFeedback.blockReason}`, 'bad_request');
      }
      const first = b.candidates?.[0];
      const parts = first?.content?.parts ?? [];
      const groundingLinks: GroundingLink[] = [];
      for (const chunk of first?.groundingMetadata?.groundingChunks ?? []) {
        const uri = chunk.web?.uri?.trim();
        if (uri && /^https?:\/\//i.test(uri)) {
          groundingLinks.push({ url: uri, title: chunk.web?.title?.trim() || undefined });
        }
      }
      return {
        text: parts.filter((p) => !p.thought).map((p) => p.text ?? '').join(''),
        usage: {
          inputTokens: b.usageMetadata?.promptTokenCount ?? 0,
          outputTokens: (b.usageMetadata?.candidatesTokenCount ?? 0) + (b.usageMetadata?.thoughtsTokenCount ?? 0),
        },
        ...(groundingLinks.length > 0 ? { groundingLinks } : {}),
      };
    }
    case 'anthropic': {
      const b = body as AnthropicBody;
      return {
        text: (b.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join(''),
        usage: { inputTokens: b.usage?.input_tokens ?? 0, outputTokens: b.usage?.output_tokens ?? 0 },
      };
    }
    case 'openai':
    case 'openrouter': {
      const b = body as ChatBody;
      return {
        text: b.choices?.[0]?.message?.content ?? '',
        usage: { inputTokens: b.usage?.prompt_tokens ?? 0, outputTokens: b.usage?.completion_tokens ?? 0 },
      };
    }
    case 'trial': {
      const failure = TrialGenerateErrorSchema.safeParse(body);
      if (failure.success) {
        const { status, message, retryAfterMs } = failure.data.error;
        throw new ModelCallError(message, status === 504 ? 'timeout' : classifyStatus(status, message), status, retryAfterMs);
      }
      const parsed = TrialGenerateResponseSchema.safeParse(body);
      if (!parsed.success) throw new ModelCallError('试用服务返回了无法读取的模型结果', 'invalid_output');
      return parsed.data;
    }
  }
}

function errorMessage(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === 'string') return `${status} · ${parsed.error}`;
    if (parsed.error?.message) return `${status} · ${parsed.error.message}`;
    if (parsed.message) return `${status} · ${parsed.message}`;
  } catch {
    // Non-JSON error body
  }
  return `${status} · ${body.slice(0, 200) || 'Unknown error'}`;
}

function classifyStatus(status: number, message: string): ModelErrorKind {
  if (status === 401 || status === 403) return 'auth';
  // Gemini reports a bad key as 400 API_KEY_INVALID.
  if (status === 400 && /api[_ ]?key/i.test(message)) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'server';
  return 'bad_request';
}

/** One request to the configured provider, no retries. */
export async function callModel(config: ProviderConfig, req: ModelRequest): Promise<ModelResponse> {
  if (!config.apiKey.trim()) throw new ModelCallError('还没有填写 API Key', 'auth');
  if (!config.model.trim()) throw new ModelCallError('还没有填写模型名', 'bad_request');

  const { url, init } = buildRequest(config, req);
  const controller = new AbortController();
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs);
  const onAbort = () => controller.abort(req.signal?.reason);
  req.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let res: Response;
    let raw: string;
    try {
      const rejectRedirects = req.rejectRedirects || config.provider === 'trial';
      res = await fetch(url, { ...init, signal: controller.signal, ...(rejectRedirects ? { redirect: 'error' } : {}) });
      raw = await res.text();
    } catch (err) {
      if (req.signal?.aborted) throw err;
      if (controller.signal.aborted) throw new ModelCallError(`请求超时（${timeoutMs / 1000}s）`, 'timeout');
      throw new ModelCallError(`网络错误：${err instanceof Error ? err.message : String(err)}`, 'network');
    }
    if (!res.ok) {
      const message = errorMessage(raw, res.status);
      const retryAfter = Number(res.headers.get('retry-after'));
      throw new ModelCallError(
        message,
        classifyStatus(res.status, message),
        res.status,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined
      );
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new ModelCallError('服务商返回的不是 JSON', 'server', res.status);
    }
    return parseResponse(config, body);
  } finally {
    clearTimeout(timer);
    req.signal?.removeEventListener('abort', onAbort);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Retries rate limits, server errors, timeouts and network failures with backoff. */
export async function callModelWithRetry(
  config: ProviderConfig,
  req: ModelRequest,
  retries = 2
): Promise<ModelResponse> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await callModel(config, req);
    } catch (err) {
      const retryable =
        err instanceof ModelCallError && ['rate_limit', 'server', 'timeout', 'network'].includes(err.kind);
      if (!retryable || attempt >= retries || req.signal?.aborted) throw err;
      const wait = (err as ModelCallError).retryAfterMs ?? 2_000 * 3 ** attempt;
      await sleep(Math.min(wait, 30_000));
    }
  }
}

/** Pulls the JSON object out of a reply that may be wrapped in code fences or prose. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error('回复里没有找到 JSON 对象');
  }
}

export interface JsonResult<T> {
  data: T;
  usage: TokenUsage;
  attempts: number;
}

/**
 * Requests JSON and validates it against `schema`. Invalid output is sent back
 * once with the validation errors so the model can correct itself.
 */
export async function generateJson<T>(
  config: ProviderConfig,
  req: ModelRequest,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  validationRetries = 1
): Promise<JsonResult<T>> {
  let usage = ZERO_USAGE;
  let text = req.text;
  for (let attempt = 1; ; attempt++) {
    const res = await callModelWithRetry(config, { ...req, text, json: true });
    usage = addUsage(usage, res.usage);
    let problem: string;
    try {
      const parsed = schema.safeParse(extractJson(res.text));
      if (parsed.success) return { data: parsed.data, usage, attempts: attempt };
      problem = parsed.error.issues
        .slice(0, 10)
        .map((i) => `- ${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('\n');
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    if (attempt > validationRetries) {
      throw new ModelCallError(`模型输出不符合格式要求：\n${problem}`, 'invalid_output');
    }
    text = `${req.text}\n\n---\n你上一次的输出没有通过结构校验：\n${problem}\n请只输出修正后的完整 JSON，不要任何解释或代码块标记。`;
  }
}
