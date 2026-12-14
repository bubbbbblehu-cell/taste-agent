import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

if (process.argv[2] === '--new-invite') {
  console.log(randomBytes(32).toString('base64url'));
  process.exit(0);
}

const {
  ModelCallError,
  TrialGenerateRequestSchema,
  TrialInviteSchema,
  TrialRelayConfigSchema,
  callModel,
  encodeTrialCode,
} = await import('../packages/core/dist/index.js');

if (process.argv[2] === '--share-code') {
  console.log(encodeTrialCode({ baseUrl: process.argv[3], invite: process.env.TASTE_TRIAL_INVITE }));
  process.exit(0);
}

const configPath = process.argv[2];
if (!configPath) throw new Error('Usage: node scripts/trial-relay.mjs /path/to/relay-config.json');
const config = TrialRelayConfigSchema.parse(JSON.parse(await readFile(configPath, 'utf8')));
const upstreamKey = process.env.TASTE_TRIAL_UPSTREAM_KEY?.trim();
const invite = TrialInviteSchema.parse(process.env.TASTE_TRIAL_INVITE);
if (!upstreamKey) throw new Error('Set TASTE_TRIAL_UPSTREAM_KEY on the relay host.');

const expiresAt = process.env.TASTE_TRIAL_EXPIRES_AT ? Date.parse(process.env.TASTE_TRIAL_EXPIRES_AT) : Infinity;
if (Number.isNaN(expiresAt)) throw new Error('TASTE_TRIAL_EXPIRES_AT must be an ISO date and time.');

const digest = (secret) => createHash('sha256').update(secret).digest();
const expected = digest(invite);
const models = new Map(config.models.map((model) => [model.id, model]));
const limitBytes = 7 * 1024 * 1024;
const minute = 60_000;
let windowStart = 0;
let sent = 0;
let active = 0;

function reply(res, status, body) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function failure(res, status, message) {
  reply(res, status, { error: { message } });
}

function authorized(value) {
  if (typeof value !== 'string' || !value.startsWith('Bearer ') || Date.now() >= expiresAt) return false;
  return timingSafeEqual(digest(value.slice(7)), expected);
}

function readPayload(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > limitBytes) {
        chunks.length = 0;
        reject(new Error('body_too_large'));
      } else {
        chunks.push(chunk);
      }
    });
    req.once('end', () => {
      if (bytes > limitBytes) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('invalid_json'));
      }
    });
    req.once('error', reject);
  });
}

function upstreamError(err) {
  // Do not return the upstream response body. Some providers echo request data or credentials in errors.
  if (err instanceof ModelCallError && err.kind === 'rate_limit') {
    return { status: 429, message: '上游服务限流或额度不足。', retryAfterMs: err.retryAfterMs };
  }
  if (err instanceof ModelCallError && err.kind === 'timeout') return { status: 504, message: '上游模型请求超时。' };
  if (err instanceof ModelCallError && err.kind === 'auth') return { status: 502, message: '上游服务拒绝了转发服务的凭据。' };
  return { status: 502, message: '上游模型调用失败，请试用发起者检查模型配置和额度。' };
}

const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000, connectionsCheckingInterval: 5_000 }, async (req, res) => {
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return failure(res, 403, '此服务只接受 Chrome 扩展的浏览器请求。');
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  const path = req.url;
  if (path !== '/v1/models' && path !== '/v1/generate') return failure(res, 404, '接口不存在。');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    });
    return res.end();
  }
  if (!authorized(req.headers.authorization)) return failure(res, 401, '试用码无效或已停用。');
  if (path === '/v1/models' && req.method === 'GET') return reply(res, 200, { models: config.models });
  if (path !== '/v1/generate' || req.method !== 'POST') return failure(res, 405, '请求方法不受支持。');
  if (Number(req.headers['content-length']) > limitBytes) return failure(res, 413, '请求超出大小限制。');

  const now = Date.now();
  if (now - windowStart >= minute) {
    windowStart = now;
    sent = 0;
  }
  if (sent >= config.requestsPerMinute || active >= config.maxConcurrent) {
    res.setHeader('Retry-After', String(sent >= config.requestsPerMinute ? Math.ceil((windowStart + minute - now) / 1000) : 3));
    return failure(res, 429, '试用请求过于频繁，请稍后重试。');
  }
  active++;
  sent++;
  try {
    const body = await readPayload(req).catch((err) => {
      res.setHeader('Connection', 'close');
      const tooLarge = err.message === 'body_too_large';
      failure(res, tooLarge ? 413 : 400, tooLarge ? '请求超出大小限制。' : '请求格式无效。');
      return undefined;
    });
    if (body === undefined) return;
    const result = TrialGenerateRequestSchema.safeParse(body);
    if (!result.success) return failure(res, 400, '模型请求格式无效。');
    const input = result.data;
    const model = models.get(input.model);
    if (!model?.roles.includes(input.role)) return failure(res, 403, '此试用码未开放该用途的模型。');
    if (input.images?.length && !model.supportsImages) return failure(res, 400, '所选模型不支持图片输入。');
    const resultLimit = input.role === 'parse' ? 4096 : 6000;
    const controller = new AbortController();
    res.once('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    if (res.destroyed) return;
    // Let the extension receive the response before a slow model reaches Chrome's service-worker timeout.
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.write('\n');
    const heartbeat = setInterval(() => res.write('\n'), 12_000);
    try {
      const response = await callModel({ ...config.upstream, apiKey: upstreamKey, model: model.id }, {
        system: input.system,
        text: input.text,
        images: input.images,
        json: input.json,
        temperature: input.temperature,
        maxOutputTokens: Math.min(input.maxOutputTokens, resultLimit),
        timeoutMs: 110_000,
        signal: controller.signal,
        rejectRedirects: true,
      });
      if (!res.destroyed) res.end(JSON.stringify(response));
    } catch (err) {
      if (!res.destroyed) res.end(JSON.stringify({ error: upstreamError(err) }));
    } finally {
      clearInterval(heartbeat);
    }
  } finally {
    active--;
  }
});

const host = process.env.TASTE_TRIAL_HOST || '127.0.0.1';
const port = Number(process.env.TASTE_TRIAL_PORT || '43181');
server.listen(port, host, () => {
  console.log(`Taste Agent trial relay listening on ${host}:${server.address().port}`);
});
