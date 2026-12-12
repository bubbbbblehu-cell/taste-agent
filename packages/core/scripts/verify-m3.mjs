// Offline checks for the model layer, analyzer, grouping and compiler.
// Runs against packages/core/dist with a local HTTP server that impersonates
// Gemini, Anthropic, OpenAI and OpenRouter, so no real API key is needed.
//
// Usage (from packages/core): pnpm verify
import http from 'node:http';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = await import(path.join(here, '../dist/index.js'));

// ---------- mock server ----------
const requests = [];
let replies = [];
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    requests.push({ url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
    const next = replies.shift() ?? { status: 500, body: { error: { message: 'no reply queued' } } };
    res.writeHead(next.status ?? 200, { 'content-type': 'application/json', ...(next.headers ?? {}) });
    res.end(JSON.stringify(next.body));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const shape = {
  gemini: (text, i = 100, o = 50) => ({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: i, candidatesTokenCount: o } }),
  anthropic: (text, i = 100, o = 50) => ({ content: [{ type: 'text', text }], usage: { input_tokens: i, output_tokens: o } }),
  openai: (text, i = 100, o = 50) => ({ choices: [{ message: { content: text } }], usage: { prompt_tokens: i, completion_tokens: o } }),
};
shape.openrouter = shape.openai;
const cfg = (provider) => ({ provider, baseUrl: base, apiKey: 'test-key', model: 'mock-model' });
const queue = (...items) => {
  replies = items;
  requests.length = 0;
};

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err.stack?.split('\n').slice(0, 3).join('\n      ')}`);
    process.exitCode = 1;
  }
}

const IMG = { mimeType: 'image/webp', base64: 'UklGRg==' };

// ---------- provider request / response formats ----------
await check('gemini: request format, images, json mode, usage', async () => {
  queue({ body: shape.gemini('hello', 11, 7) });
  const res = await core.callModel(cfg('gemini'), { system: 'SYS', text: 'USER', images: [IMG], json: true });
  const r = requests[0];
  assert.equal(r.url, '/v1beta/models/mock-model:generateContent');
  assert.equal(r.headers['x-goog-api-key'], 'test-key');
  assert.equal(r.body.systemInstruction.parts[0].text, 'SYS');
  assert.deepEqual(r.body.contents[0].parts[0], { inlineData: { mimeType: 'image/webp', data: 'UklGRg==' } });
  assert.equal(r.body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(res, { text: 'hello', usage: { inputTokens: 11, outputTokens: 7 } });
});

await check('anthropic: request format, base64 image block, usage', async () => {
  queue({ body: shape.anthropic('hi', 20, 3) });
  const res = await core.callModel(cfg('anthropic'), { system: 'SYS', text: 'USER', images: [IMG] });
  const r = requests[0];
  assert.equal(r.url, '/v1/messages');
  assert.equal(r.headers['x-api-key'], 'test-key');
  assert.equal(r.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(r.body.system, 'SYS');
  assert.deepEqual(r.body.messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'UklGRg==' } });
  assert.deepEqual(res.usage, { inputTokens: 20, outputTokens: 3 });
});

for (const provider of ['openai', 'openrouter']) {
  await check(`${provider}: chat completions, data-URL image, json_object`, async () => {
    queue({ body: shape[provider]('ok', 5, 2) });
    const res = await core.callModel(cfg(provider), { system: 'SYS', text: 'USER', images: [IMG], json: true });
    const r = requests[0];
    assert.equal(r.url, '/chat/completions');
    assert.equal(r.headers.authorization, 'Bearer test-key');
    assert.equal(r.body.messages[0].role, 'system');
    assert.equal(r.body.messages[1].content[1].image_url.url, 'data:image/webp;base64,UklGRg==');
    assert.deepEqual(r.body.response_format, { type: 'json_object' });
    assert.ok(provider === 'openai' ? r.body.max_completion_tokens : r.body.max_tokens);
    assert.equal(res.text, 'ok');
  });
}

// ---------- errors and retries ----------
await check('401 is classified as auth and not retried', async () => {
  queue({ status: 401, body: { error: { message: 'bad key' } } });
  await assert.rejects(core.callModelWithRetry(cfg('openai'), { system: 's', text: 't' }), (e) => e.kind === 'auth');
  assert.equal(requests.length, 1);
});

await check('gemini 400 API_KEY_INVALID is classified as auth', async () => {
  queue({ status: 400, body: { error: { message: 'API key not valid. Please pass a valid API key.' } } });
  await assert.rejects(core.callModel(cfg('gemini'), { system: 's', text: 't' }), (e) => e.kind === 'auth');
});

await check('429 with retry-after is retried, then succeeds', async () => {
  queue({ status: 429, headers: { 'retry-after': '0.05' }, body: { error: { message: 'slow down' } } }, { body: shape.openai('done') });
  const res = await core.callModelWithRetry(cfg('openai'), { system: 's', text: 't' });
  assert.equal(res.text, 'done');
  assert.equal(requests.length, 2);
});

await check('generateJson: fenced JSON is accepted', async () => {
  queue({ body: shape.anthropic('```json\n{"a": 1}\n```') });
  const { z } = await import('zod');
  const out = await core.generateJson(cfg('anthropic'), { system: 's', text: 't' }, z.object({ a: z.number() }));
  assert.deepEqual(out.data, { a: 1 });
});

await check('generateJson: invalid output is corrected once, usage summed', async () => {
  queue({ body: shape.gemini('{"a": "nope"}', 10, 5) }, { body: shape.gemini('{"a": 2}', 12, 4) });
  const { z } = await import('zod');
  const out = await core.generateJson(cfg('gemini'), { system: 's', text: 't' }, z.object({ a: z.number() }));
  assert.equal(out.attempts, 2);
  assert.deepEqual(out.usage, { inputTokens: 22, outputTokens: 9 });
  assert.match(requests[1].body.contents[0].parts.at(-1).text, /没有通过结构校验/);
});

await check('generateJson: gives up after the correction with invalid_output', async () => {
  queue({ body: shape.gemini('not json') }, { body: shape.gemini('still not json') });
  const { z } = await import('zod');
  await assert.rejects(core.generateJson(cfg('gemini'), { system: 's', text: 't' }, z.object({ a: z.number() })), (e) => e.kind === 'invalid_output');
});

// ---------- analyzer ----------
const dna = (over = {}) => ({
  isAestheticContent: true,
  domain: 'web_ui',
  summary: '暗底单强调色，H1 72px 对正文 16px。',
  palette: [
    { hex: '#08090A', role: 'bg', weight: 0.7 },
    { hex: '#F7F8F8', role: 'text', weight: 0.25 },
    { hex: '#E4F222', role: 'accent', weight: 0.05 },
  ],
  visualTraits: { density: 'airy', contrast: 'high', typographyMood: 'Inter Variable 510' },
  inferredAntiPatterns: ['禁止使用超过 2 个字体家族', '禁止卡片投影'],
  tags: ['暗色', '产品官网', '单强调色', '大字号'],
  aestheticScore: 8,
  ...over,
});
const asset = (over = {}) => ({
  id: over.id ?? 'asset-1',
  sourcePlatform: 'chrome_bookmark',
  sourceEntry: 'chrome_bookmark',
  sourcePath: ['书签栏', '产品'],
  mediaType: 'website',
  canonicalUrl: 'https://linear.app',
  title: 'Linear',
  capturedAt: new Date().toISOString(),
  localMedia: { coverBlobKey: 'k0', frameBlobKeys: ['k0', 'k1', 'k2'] },
  rawWebTokens: { fonts: { heading: ['Inter Variable'], body: ['Inter Variable'] }, colors: { background: ['#08090A'], text: ['#F7F8F8'], accent: ['#E4F222'] }, radii: ['8px'], shadows: [], maxWidth: '1200px' },
  userNote: { likes: '字号对比', dislikes: '底部弹窗' },
  status: 'pending',
  capsuleIds: [],
  ...over,
});

await check('analyzer: website → ready, images capped at 3, notes and tokens in prompt, no videoTraits', async () => {
  queue({ body: shape.gemini(JSON.stringify(dna({ videoTraits: { pacing: 'fast', cameraMovement: [], colorGrading: 'x', editingStyle: 'y' } }))) });
  const out = await core.analyzeAsset(cfg('gemini'), { asset: asset(), images: [IMG, IMG, IMG, IMG] });
  assert.equal(out.status, 'ready');
  assert.equal(out.dna.videoTraits, undefined);
  const parts = requests[0].body.contents[0].parts;
  assert.equal(parts.filter((p) => p.inlineData).length, 3);
  const text = parts.at(-1).text;
  assert.match(text, /喜欢：字号对比/);
  assert.match(text, /讨厌 \/ 避开：底部弹窗/);
  assert.match(text, /Inter Variable/);
  assert.match(text, /Chrome 书签 \/ 书签栏 \/ 产品/);
});

await check('analyzer: non-aesthetic content → noise with reason', async () => {
  queue({ body: shape.gemini(JSON.stringify(dna({ isAestheticContent: false, noiseReason: '这是 404 错误页', aestheticScore: 2 }))) });
  const out = await core.analyzeAsset(cfg('gemini'), { asset: asset(), images: [IMG] });
  assert.equal(out.status, 'noise');
  assert.equal(out.noiseReason, '这是 404 错误页');
});

await check('analyzer: score below 4 → noise with generated reason', async () => {
  queue({ body: shape.gemini(JSON.stringify(dna({ aestheticScore: 3 }))) });
  const out = await core.analyzeAsset(cfg('gemini'), { asset: asset(), images: [IMG] });
  assert.equal(out.status, 'noise');
  assert.match(out.noiseReason, /3\/10/);
});

await check('analyzer: social video with cover only → limited precision guide', async () => {
  queue({ body: shape.gemini(JSON.stringify(dna({ domain: 'video_film', videoTraits: { pacing: 'medium', cameraMovement: [], colorGrading: '暖调', editingStyle: '未知' } }))) });
  const video = asset({ mediaType: 'video', sourcePlatform: 'x', sourceEntry: 'x', localMedia: { coverBlobKey: 'c' }, rawWebTokens: undefined, text: '一段视频文案' });
  const out = await core.analyzeAsset(cfg('gemini'), { asset: video, images: [IMG] });
  assert.equal(out.limitedPrecision, true);
  assert.ok(out.dna.videoTraits);
  assert.match(requests[0].body.systemInstruction.parts[0].text, /只有封面和文案/);
});

await check('cost estimate: tokens scale with frames; USD only when prices set', async () => {
  const u = core.estimateAnalysisUsage('gemini', [asset(), asset({ localMedia: { coverBlobKey: 'c' } })]);
  assert.ok(u.inputTokens > 3000 && u.outputTokens === 1400);
  assert.equal(core.estimateCostUsd(cfg('gemini'), u), null);
  const usd = core.estimateCostUsd({ ...cfg('gemini'), inputPricePerMTok: 1, outputPricePerMTok: 2 }, { inputTokens: 1_000_000, outputTokens: 500_000 });
  assert.equal(usd, 2);
});

// ---------- grouping ----------
const analyzed = Array.from({ length: 6 }, (_, i) => asset({ id: `asset-${i}`, title: `Site ${i}`, dna: dna(), status: 'ready' }));

await check('suggestCapsules: labels map back to ids, unknown labels dropped, no UUIDs sent', async () => {
  queue({
    body: shape.anthropic(
      JSON.stringify({
        capsules: [
          { name: '暗色极简产品官网', description: 'SaaS 官网', primaryMedia: 'website', assets: ['A1', 'A2', 'A9'] },
          { name: '编辑感作品集', description: '作品集', primaryMedia: 'website', assets: ['A3', 'A4'] },
        ],
      })
    ),
  });
  const { proposals } = await core.suggestCapsules(cfg('anthropic'), analyzed, []);
  assert.deepEqual(proposals[0].assetIds, ['asset-0', 'asset-1']);
  assert.deepEqual(proposals[1].assetIds, ['asset-2', 'asset-3']);
  assert.ok(!requests[0].body.messages[0].content.at(-1).text.includes('asset-0'));
});

await check('suggestCapsules: refuses fewer than 5 analyzed assets', async () => {
  await assert.rejects(core.suggestCapsules(cfg('anthropic'), analyzed.slice(0, 4), []));
});

const capsule = (over = {}) => ({
  id: 'cap-1',
  name: '暗色极简产品官网',
  description: 'SaaS 官网',
  primaryMedia: 'website',
  assetIds: analyzed.map((a) => a.id),
  constitution: {
    positioning: '',
    principles: [
      { id: 'p1', text: '全页只用 1 个强调色', pinned: true },
      { id: 'p2', text: '标题用 Inter', pinned: false, userAuthored: true },
      { id: 'p3', text: '上一版 AI 条款：留白 ≥ 40%', pinned: false },
    ],
    antiPatterns: [{ id: 'a1', text: '禁止紫蓝渐变', pinned: true }],
    tokenSummary: { palette: [] },
  },
  compiledPrompts: {},
  promptLanguage: 'en',
  distilledAssetIds: [],
  updatedAt: new Date().toISOString(),
  ...over,
});

await check('assignToCapsules: null and unknown labels are skipped', async () => {
  queue({ body: shape.gemini(JSON.stringify({ assignments: [{ asset: 'A1', capsule: 'C1', reason: '同为暗底' }, { asset: 'A2', capsule: null }, { asset: 'A3', capsule: 'C7' }] })) });
  const { assignments } = await core.assignToCapsules(cfg('gemini'), analyzed.slice(0, 3), [capsule()], () => analyzed);
  assert.deepEqual(assignments, [{ assetId: 'asset-0', capsuleId: 'cap-1', reason: '同为暗底' }]);
});

// ---------- constitution ----------
const distillReply = (over = {}) => ({
  body: shape.anthropic(
    JSON.stringify({
      positioning: '暗底产品官网，单强调色。',
      principles: ['全页只用 1 个强调色。', 'H1 与正文字号比 ≥ 3:1', '强调色不超过 2 个，正文 16px'],
      antiPatterns: ['禁止紫蓝渐变', '禁止卡片投影', '禁止霓虹发光和紫蓝渐变'],
      tokenSummary: { palette: ['#08090a', 'nope', '#E4F222'], typographyNotes: 'Inter Variable' },
      ...over,
    })
  ),
});
const checkReply = (issues) => ({ body: shape.anthropic(JSON.stringify({ issues })) });

await check('distillConstitution: locked first, user rules verbatim, old AI rules replaced, checker fixes conflicts and repeats', async () => {
  queue(
    distillReply(),
    checkReply([
      { rule: 'G3', type: 'conflict', reason: '强调色数量越出锁定值', fixed: '正文 16px' },
      { rule: 'G6', type: 'duplicate', reason: '紫蓝渐变已锁定', fixed: '禁止霓虹发光' },
      { rule: 'G4', type: 'duplicate', reason: '与锁定禁令相同', fixed: null },
    ])
  );
  const out = await core.distillConstitution(cfg('anthropic'), capsule(), analyzed);
  const { constitution } = out;
  assert.deepEqual(constitution.principles[0], { id: 'p1', text: '全页只用 1 个强调色', pinned: true });
  assert.deepEqual(constitution.principles[1], { id: 'p2', text: '标题用 Inter', pinned: false, userAuthored: true });
  assert.deepEqual(constitution.principles.slice(2).map((r) => r.text), ['H1 与正文字号比 ≥ 3:1', '正文 16px']);
  assert.deepEqual(constitution.antiPatterns.map((r) => r.text), ['禁止紫蓝渐变', '禁止卡片投影', '禁止霓虹发光']);
  assert.equal(out.adjustedRules, 3);
  assert.equal(out.revisedUserRules, 0);
  assert.deepEqual(out.warnings, []);
  assert.deepEqual(out.usage, { inputTokens: 200, outputTokens: 100 });
  assert.deepEqual(constitution.tokenSummary.palette, ['#08090A', '#E4F222']);

  const text = requests[0].body.messages[0].content.at(-1).text;
  assert.match(text, /\[原则\] 全页只用 1 个强调色/);
  assert.match(text, /U1 \[原则\] 标题用 Inter/);
  assert.match(text, /上一版提炼的条款[^\n]*\n- 上一版 AI 条款：留白 ≥ 40%/);
  assert.match(text, /真实 CSS Token 统计/);
  assert.match(requests[1].body.system, /^你是《审美宪法》的校对员/);
  const checkText = requests[1].body.messages[0].content.at(-1).text;
  assert.match(checkText, /\[原则·锁定\] 全页只用 1 个强调色/);
  assert.match(checkText, /\[原则·手写\] 标题用 Inter/);
  assert.match(checkText, /G3 \[原则\] 强调色不超过 2 个，正文 16px/);
  assert.match(checkText, /G6 \[禁令\] 禁止霓虹发光和紫蓝渐变/);
});

await check('distillConstitution: a contradicted user rule is revised and keeps its original wording', async () => {
  queue(distillReply({ userRuleRevisions: [{ rule: 'U1', text: '标题用 Inter Display 600', reason: '4 个参考都用 Display 字重' }] }), checkReply([]));
  const out = await core.distillConstitution(cfg('anthropic'), capsule(), analyzed);
  assert.deepEqual(out.constitution.principles[1], {
    id: 'p2',
    text: '标题用 Inter Display 600',
    pinned: false,
    userAuthored: true,
    revisedFrom: '标题用 Inter',
  });
  assert.equal(out.revisedUserRules, 1);
  assert.match(requests[1].body.messages[0].content.at(-1).text, /\[原则·手写\] 标题用 Inter Display 600/);
});

await check('distillConstitution: a failed check keeps the draft and warns instead of failing', async () => {
  queue(distillReply(), { status: 400, body: { error: { message: 'bad request' } } });
  const out = await core.distillConstitution(cfg('anthropic'), capsule(), analyzed);
  assert.equal(out.adjustedRules, 0);
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0], /^冲突检查没有完成/);
  assert.ok(out.constitution.antiPatterns.some((r) => r.text === '禁止霓虹发光和紫蓝渐变'));
});

await check('distillConstitution: no locked or user rules → no check call', async () => {
  queue(distillReply());
  const out = await core.distillConstitution(
    cfg('anthropic'),
    capsule({ constitution: { positioning: '', principles: [], antiPatterns: [], tokenSummary: { palette: [] } } }),
    analyzed
  );
  assert.equal(requests.length, 1);
  assert.equal(out.constitution.principles.length, 3);
});

// ---------- prompt compile ----------
const pinnedCapsule = capsule({
  constitution: {
    positioning: '暗底产品官网',
    principles: [{ id: 'p1', text: '全页只用 1 个强调色', pinned: true }],
    antiPatterns: [{ id: 'a1', text: '禁止紫蓝渐变', pinned: true }],
    tokenSummary: { palette: ['#08090A'] },
  },
});

await check('compile: vague words + missing locked rules trigger one rewrite', async () => {
  queue(
    { body: shape.openai('# Taste\nA sleek and modern look.\n') },
    { body: shape.openai('```markdown\n# Taste\n- [LOCKED] Use exactly one accent color\n- [LOCKED] MUST NOT use purple-blue gradients\n- Avoid anything sleek\n```') }
  );
  const out = await core.compileTargetPrompt(cfg('openai'), pinnedCapsule, analyzed, 'ui_code', 'en');
  assert.equal(requests.length, 2);
  assert.match(requests[1].body.messages[1].content[0].text, /含有空泛词：sleek/);
  assert.deepEqual(out.warnings, []);
  assert.ok(!out.content.startsWith('```'));
  assert.match(requests[0].body.messages[0].content, /2 locked rules/);
  assert.match(requests[0].body.messages[0].content, /placeholders in curly braces/);
  assert.ok(!requests[0].body.messages[0].content.includes('Timing numbers'));
  assert.match(requests[0].body.messages[1].content[0].text, /Observed CSS tokens/);
});

await check('compile (en): leftover Chinese triggers a rewrite; the capsule name is allowed', async () => {
  queue(
    { body: shape.openai('# 暗色极简产品官网 — Design Taste\n- [LOCKED] 全页只用 1 个强调色\n- [LOCKED] MUST NOT use purple-blue gradients') },
    { body: shape.openai('# 暗色极简产品官网 — Design Taste\n- [LOCKED] Use exactly 1 accent color\n- [LOCKED] MUST NOT use purple-blue gradients') }
  );
  const out = await core.compileTargetPrompt(cfg('openai'), pinnedCapsule, analyzed, 'general', 'en');
  assert.equal(requests.length, 2);
  assert.match(requests[1].body.messages[1].content[0].text, /英文版里有 1 行仍含中文，例如「- \[LOCKED\] 全页只用 1 个强调色」/);
  assert.deepEqual(out.warnings, []);
  assert.match(requests[0].body.messages[0].content, /translate them faithfully/);
});

await check('findChineseLines skips the capsule name', async () => {
  assert.deepEqual(core.findChineseLines('# 暗色官网 — Taste\nok\n用中文', '暗色官网'), ['用中文']);
});

await check('compile: still missing locked rules after rewrite → appended verbatim, vague words reported', async () => {
  queue({ body: shape.openai('# Taste\nstunning') }, { body: shape.openai('# Taste\nstunning again') });
  const out = await core.compileTargetPrompt(cfg('openai'), pinnedCapsule, analyzed, 'video_gen', 'zh');
  assert.match(out.content, /## Locked Rules\n- \[LOCKED\] 全页只用 1 个强调色\n- \[LOCKED\] 禁止紫蓝渐变/);
  assert.deepEqual(out.warnings, ['含有空泛词：stunning']);
  assert.match(requests[0].body.messages[0].content, /Simplified Chinese/);
  assert.match(requests[0].body.messages[0].content, /Timing numbers/);
  assert.ok(!requests[0].body.messages[1].content[0].text.includes('Observed CSS tokens'));
});

await check('compile requests carry no images', async () => {
  assert.ok(requests.every((r) => JSON.stringify(r.body).indexOf('image_url') === -1));
});

await check('findVagueTerms ignores lines that ban the word', async () => {
  assert.deepEqual(core.findVagueTerms('- Avoid a sleek look\n- 禁止高级感\nAn elegant hero'), ['elegant']);
});

server.close();
console.log(`\n${passed} checks passed${process.exitCode ? ', some FAILED' : ''}`);
