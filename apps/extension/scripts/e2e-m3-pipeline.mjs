// End-to-end self-check for milestone 3 (analysis → capsules → constitution →
// prompts), run against a real Chrome with the built extension.
//
// No real API key or network is needed: a local HTTP server impersonates
// Gemini, and assets are seeded straight into IndexedDB with generated WebP
// screenshots. Every step is driven through the workbench UI, then verified in
// IndexedDB and in the requests the mock model received.
//
// Usage (from apps/extension, after `pnpm build`):
//   node scripts/e2e-m3-pipeline.mjs
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, '..');
const repoRoot = path.resolve(extDir, '../..');
const outDir = path.join(repoRoot, '.cache/e2e');
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const API_KEY = 'e2e-key';
let trialRelay;

// ---------- mock Gemini ----------
const requests = [];
const kindOf = (system) =>
  system.startsWith('你是资深的视觉设计') ? 'analyze'
  : system.startsWith('你是审美策展人') ? 'group'
  : system.startsWith('你负责把新解析的素材') ? 'assign'
  : system.startsWith('你是审美总监') ? 'distill'
  : system.startsWith('你是《审美宪法》的校对员') ? 'check'
  : 'compile';

const dna = (title) => {
  const portfolio = title.includes('作品集');
  return {
    isAestheticContent: !title.includes('404'),
    ...(title.includes('404') ? { noiseReason: '这是 404 错误页' } : {}),
    domain: 'web_ui',
    summary: portfolio ? '米白底黑字，衬线大标题占首屏 40%。' : '近黑底单强调色，H1 72px 对正文 16px。',
    palette: portfolio
      ? [{ hex: '#F4F1EA', role: 'bg', weight: 0.7 }, { hex: '#111111', role: 'text', weight: 0.3 }]
      : [{ hex: '#08090A', role: 'bg', weight: 0.7 }, { hex: '#F7F8F8', role: 'text', weight: 0.25 }, { hex: '#E4F222', role: 'accent', weight: 0.05 }],
    visualTraits: { density: 'airy', contrast: 'high', typographyMood: portfolio ? 'GT Sectra 衬线' : 'Inter 510' },
    inferredAntiPatterns: ['禁止卡片投影', '禁止超过 2 个字体家族'],
    tags: portfolio ? ['作品集', '衬线'] : ['暗色', '产品官网'],
    aestheticScore: title.includes('404') ? 2 : 8,
  };
};

let distillCount = 0;
function reply(kind, system, text) {
  if (kind === 'analyze') return dna(text.match(/^标题：(.*)$/m)?.[1] ?? '');
  const rows = [...text.matchAll(/^([AC]\d+): (\{.*\})$/gm)].map((m) => ({ label: m[1], data: JSON.parse(m[2]) }));
  if (kind === 'group') {
    const pick = (word) => rows.filter((r) => r.label.startsWith('A') && r.data.title.includes(word)).map((r) => r.label);
    return {
      capsules: [
        { name: '暗色极简产品官网', description: 'SaaS 产品官网', primaryMedia: 'website', assets: pick('产品站'), rationale: '同为近黑底单强调色' },
        { name: '编辑感作品集', description: '个人作品集', primaryMedia: 'website', assets: pick('作品集'), rationale: '米白底衬线标题' },
        { name: '画布式展览设计', description: '独立展览页面', primaryMedia: 'website', assets: pick('画布设计'), rationale: '以展品组织首屏' },
      ],
    };
  }
  if (kind === 'assign') {
    const product = rows.find((r) => r.label.startsWith('C') && r.data.name.includes('产品'));
    return {
      assignments: rows
        .filter((r) => r.label.startsWith('A'))
        .map((r) => ({
          asset: r.label,
          capsule: r.data.title.includes('产品站') ? product?.label ?? null : null,
          reason: '同为近黑底单强调色',
        })),
    };
  }
  if (kind === 'distill') {
    distillCount++;
    return {
      positioning: 'SaaS 产品官网，近黑底配单一荧光强调色。',
      principles:
        distillCount === 1
          ? ['全页只用 1 个强调色 #E4F222，面积 ≤ 5%', 'H1 与正文字号比 ≥ 4:1', '正文 16px，行高 1.6']
          : ['全页只用 1 个强调色 #E4F222，面积 ≤ 5%。', '内容最大宽度 1200px', '分区间距 120–160px', '按钮圆角 8px', '强调色可用 2 个'],
      antiPatterns: ['禁止紫蓝渐变', '禁止卡片投影', '禁止超过 2 个字体家族'],
      tokenSummary: { palette: ['#08090A', '#F7F8F8', '#E4F222'], typographyNotes: 'Inter 510 / 400' },
    };
  }
  if (kind === 'check') {
    const conflict = text.match(/^(G\d+) \[原则\] 强调色可用 2 个$/m)?.[1];
    return { issues: conflict ? [{ rule: conflict, type: 'conflict', reason: '越出锁定的单强调色', fixed: null }] : [] };
  }
  const english = system.includes('Write everything in English');
  const locked = [...text.matchAll(/^- \[LOCKED\] (.*)$/gm)].map((m, i) => (english ? `Locked rule ${i + 1}, translated` : m[1]));
  const target = system.match(/Target: (.*)/)?.[1] ?? '';
  return [
    `# Taste — ${target.slice(0, 40)}`,
    '## Positioning',
    'Near-black SaaS site with a single #E4F222 accent.',
    '## Rules',
    ...locked.map((t) => `- [LOCKED] ${t}`),
    '- Body 16px / line-height 1.6',
    '## Anti-Patterns',
    '- MUST NOT use purple-blue gradients',
  ].join('\n');
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      return res.end();
    }
    const body = JSON.parse(raw || '{}');
    const system = body.systemInstruction?.parts?.[0]?.text ?? '';
    const parts = body.contents?.[0]?.parts ?? [];
    const text = parts.find((p) => p.text)?.text ?? '';
    const kind = kindOf(system);
    requests.push({ kind, url: req.url, key: req.headers['x-goog-api-key'], system, text, images: parts.filter((p) => p.inlineData).map((p) => p.inlineData.mimeType) });
    const out = reply(kind, system, text);
    const respond = () => {
      res.writeHead(200, { 'content-type': 'application/json', ...cors });
      res.end(JSON.stringify({
        candidates: [{ content: { parts: [{ text: typeof out === 'string' ? out : JSON.stringify(out) }] } }],
        usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 300 },
      }));
    };
    // Exercise Chrome's service-worker lifecycle threshold through the real trial relay.
    if (kind === 'analyze' && text.includes('好友试用素材')) setTimeout(respond, 32_000);
    else respond();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---------- minimal CDP over --remote-debugging-pipe ----------
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'taste-agent-e2e-m3-'));

async function startTrialRelay() {
  const configPath = path.join(profile, 'trial-config.json');
  const invite = 'e2e-trial-code-only-not-a-live-secret';
  await fs.writeFile(configPath, JSON.stringify({
    upstream: { provider: 'gemini', baseUrl: base },
    models: [
      { id: 'trial-vision', label: '试用视觉模型', roles: ['parse'], supportsImages: true },
      { id: 'trial-writer', label: '试用编译模型', roles: ['compile'], supportsImages: false },
    ],
  }));
  trialRelay = spawn(process.execPath, [path.join(repoRoot, 'scripts/trial-relay.mjs'), configPath], {
    env: { ...process.env, TASTE_TRIAL_HOST: '127.0.0.1', TASTE_TRIAL_PORT: '0', TASTE_TRIAL_UPSTREAM_KEY: API_KEY, TASTE_TRIAL_INVITE: invite, TASTE_TRIAL_EXPIRES_AT: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('trial relay did not start')), 10_000);
    const fail = (err) => { clearTimeout(timer); reject(err); };
    trialRelay.once('error', fail);
    trialRelay.once('exit', (code) => fail(new Error(`trial relay exited with ${code}`)));
    trialRelay.stdout.on('data', (chunk) => {
      const match = chunk.toString().match(/127\.0\.0\.1:(\d+)/);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const { encodeTrialCode } = await import(path.join(repoRoot, 'packages/core/dist/index.js'));
  return { baseUrl, invite, code: encodeTrialCode({ baseUrl, invite }) };
}

const chrome = spawn(
  CHROME,
  [`--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--window-size=1440,900', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] }
);
const toChrome = chrome.stdio[3];
const fromChrome = chrome.stdio[4];
let nextId = 1;
const pending = new Map();
let buffer = '';
fromChrome.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let end;
  while ((end = buffer.indexOf('\0')) >= 0) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`)) : resolve(msg.result);
    }
  }
});
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    toChrome.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let sessionId;
async function evaluate(fn, ...args) {
  const expression = `(${fn})(...${JSON.stringify(args)})`;
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  return res.result.value;
}

async function waitFor(label, fn, args = [], timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await evaluate(fn, ...args).catch(() => undefined);
    if (value) return value;
    await sleep(300);
  }
  throw new Error(`timed out waiting for: ${label}`);
}

let failed = false;
let passed = 0;
function check(name, ok, detail = '') {
  if (ok) passed++;
  else failed = true;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

// ---------- in-page helpers ----------
async function pageDb(op, payload) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('taste-agent-local-db');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const all = (store) =>
    new Promise((resolve, reject) => {
      const req = db.transaction(store).objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  try {
    if (op === 'read') {
      const [assets, capsules, analysis] = await Promise.all([all('assets'), all('capsules'), all('analysis')]);
      return { assets, capsules, analysis };
    }
    const shot = async (bg, fg) => {
      const canvas = new OffscreenCanvas(768, 480);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, 768, 480);
      ctx.fillStyle = fg;
      ctx.fillRect(64, 96, 420, 56);
      ctx.fillRect(64, 176, 300, 14);
      ctx.fillRect(64, 200, 260, 14);
      return canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
    };
    const blobs = [];
    for (const a of payload.assets) {
      const dark = !a.title.includes('作品集');
      blobs.push({ key: `${a.id}:frame:0`, blob: await shot(dark ? '#08090A' : '#F4F1EA', dark ? '#E4F222' : '#111111') });
    }
    const tx = db.transaction(['assets', 'blobs', 'settings'], 'readwrite');
    for (const a of payload.assets) tx.objectStore('assets').put(a);
    for (const b of blobs) {
      tx.objectStore('blobs').put({ key: b.key, mimeType: 'image/webp', blob: b.blob, width: 768, height: 480, createdAt: new Date().toISOString() });
    }
    if (payload.settings) for (const s of payload.settings) tx.objectStore('settings').put(s);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } finally {
    db.close();
  }
}

function pageClick(text, exact, within) {
  const root = within ? document.querySelector(within) : document;
  if (!root) return 'no-root';
  const btn = [...root.querySelectorAll('button')].find((b) => {
    const t = b.textContent.trim();
    return exact ? t === text : t.startsWith(text);
  });
  if (!btn) return 'missing';
  if (btn.disabled) return 'disabled';
  btn.click();
  return 'ok';
}

async function pageSetValue(selector, value, enter) {
  const el = document.querySelector(selector);
  if (!el) return false;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  if (enter) {
    // Let React commit the new value before the key handler reads it.
    await new Promise((r) => setTimeout(r, 100));
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  }
  return true;
}

const bodyHas = (text) => document.body.innerText.includes(text);

async function click(text, { exact = false, within = null } = {}) {
  const deadline = Date.now() + 10_000;
  let state;
  while (Date.now() < deadline) {
    state = await evaluate(pageClick, text, exact, within);
    if (state === 'ok') return;
    await sleep(250);
  }
  throw new Error(`could not click "${text}": ${state}`);
}
const read = () => evaluate(pageDb, 'read');
async function waitDb(label, predicate, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await read().catch(() => null);
    if (snap && predicate(snap)) return snap;
    await sleep(400);
  }
  throw new Error(`timed out waiting for: ${label}`);
}
const capsuleIn = (snap, id) => snap.capsules.find((c) => c.id === id);
async function screenshot(name) {
  await sleep(600);
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId);
  const file = path.join(outDir, name);
  await fs.writeFile(file, Buffer.from(shot.data, 'base64'));
  console.log(`      screenshot ${file}`);
}
async function reload() {
  await send('Page.reload', {}, sessionId);
  await sleep(500);
  await waitFor('workbench ready', () => document.readyState === 'complete' && !!document.querySelector('[data-studio-nav]'));
  await sleep(500);
}

// ---------- fixtures ----------
const now = Date.now();
const asset = (n, title, folder, status = 'pending') => ({
  id: `m3-${n}`,
  sourcePlatform: 'chrome_bookmark',
  sourceEntry: 'chrome_bookmark',
  sourcePath: ['书签栏', 'E2E 灵感', folder],
  mediaType: 'website',
  canonicalUrl: `https://e2e-${n}.example/`,
  title,
  capturedAt: new Date(now - n * 1000).toISOString(),
  localMedia: { coverBlobKey: `m3-${n}:frame:0`, frameBlobKeys: [`m3-${n}:frame:0`] },
  rawWebTokens: {
    fonts: { heading: [folder === '作品集' ? 'GT Sectra' : 'Inter'], body: ['Inter'] },
    colors: { background: [folder === '作品集' ? '#F4F1EA' : '#08090A'], text: ['#F7F8F8'], accent: ['#E4F222'] },
    radii: ['8px'],
    shadows: [],
    maxWidth: '1200px',
  },
  status,
  capsuleIds: [],
});
const initial = [
  ...[1, 2, 3, 4].map((n) => asset(n, `产品站 ${n}`, '产品')),
  ...[5, 6, 7].map((n) => asset(n, `作品集 ${n - 4}`, '作品集')),
  asset(8, '404 Not Found', '产品'),
];
const providerConfig = (model) => ({ provider: 'gemini', baseUrl: base, apiKey: API_KEY, model, inputPricePerMTok: 0.3, outputPricePerMTok: 2.5 });

// ---------- run ----------
try {
  await fs.mkdir(outDir, { recursive: true });
  const { id: extId } = await send('Extensions.loadUnpacked', { path: path.join(extDir, '.output/chrome-mv3') });
  console.log(`extension loaded: ${extId}; mock model at ${base}`);
  const { targetId } = await send('Target.createTarget', { url: `chrome-extension://${extId}/workbench.html` });
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  await send('Runtime.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false }, sessionId);
  await waitFor('workbench ready', () => document.readyState === 'complete' && !!document.querySelector('[data-studio-nav]'));

  await evaluate(pageDb, 'seed', {
    assets: initial,
    settings: [{ key: 'modelSettings', value: { parse: providerConfig('mock-parse'), compile: providerConfig('mock-compile') } }],
  });
  await reload();

  // 1. Batch analysis from the inbox.
  console.log('\n— analysis');
  await click('解析 8 条');
  await waitFor('analyze dialog', bodyHas, ['开始解析']);
  const dialogText = await evaluate(() => document.body.innerText);
  check('analyze dialog shows model and estimate with USD', /mock-parse/.test(dialogText) && /预估用量/.test(dialogText) && /\$\d/.test(dialogText));
  await click('开始解析', { exact: true });
  let snap = await waitDb('all analyzed', (s) => s.assets.length === 8 && s.assets.every((a) => a.status === 'ready' || a.status === 'noise'), 60_000);
  const ready = snap.assets.filter((a) => a.status === 'ready');
  const noise = snap.assets.filter((a) => a.status === 'noise');
  check('7 assets ready, 404 page marked as noise', ready.length === 7 && noise.length === 1 && noise[0].title.includes('404'));
  check('noise reason stored', noise[0]?.analysis?.noiseReason === '这是 404 错误页');
  check('analysis meta recorded (model, usage)', ready.every((a) => a.analysis?.model === 'mock-parse' && a.analysis.usage.inputTokens === 1200 && a.dna?.summary));
  const analyzeReqs = requests.filter((r) => r.kind === 'analyze');
  check('analysis requests carry WebP screenshots (≤3) and the real CSS tokens', analyzeReqs.length === 8 && analyzeReqs.every((r) => r.images.length >= 1 && r.images.length <= 3 && r.images.every((m) => m === 'image/webp') && r.text.includes('真实 CSS Token')));
  await waitFor('noise tab count', bodyHas, ['疑似噪音']);
  await screenshot('m3-inbox.png');
  await click('灵感墙', { exact: true });
  await screenshot('m3-moodboard.png');
  await click('策展', { exact: true });

  // 2. The inbox proposes grouping automatically and keeps it after reload.
  console.log('\n— grouping');
  await waitFor('automatic inbox grouping', bodyHas, ['建议新建 2 个胶囊'], 60_000);
  snap = await read();
  check('inbox grouping waits for confirmation', snap.capsules.length === 0 && ready.every((asset) =>
    snap.assets.find((latest) => latest.id === asset.id).capsuleIds.length === 0
  ));
  await reload();
  await waitFor('grouping restored in inbox', bodyHas, ['建议新建 2 个胶囊']);
  check('reloading the inbox does not repeat grouping', requests.filter((r) => r.kind === 'group').length === 1);
  await screenshot('m3-grouping.png');
  await click('确认建议', { exact: true });
  snap = await waitDb('confirmed capsules created', (state) => state.capsules.length === 2);
  const product = snap.capsules.find((c) => c.name === '暗色极简产品官网');
  const portfolio = snap.capsules.find((c) => c.name === '编辑感作品集');
  check('grouping created 2 capsules with the right members', product?.assetIds.length === 4 && portfolio?.assetIds.length === 3);
  check('assets point back to their capsule', snap.assets.filter((a) => a.capsuleIds.includes(product?.id)).length === 4);
  check('noise asset was not sent to grouping', !requests.find((r) => r.kind === 'group')?.text.includes('404'));
  await click('审美胶囊', { within: '[data-studio-nav]' });
  await screenshot('m3-capsules.png');

  // 3. Review existing assignments and new capsules together.
  console.log('\n— suggestion');
  const next = [asset(9, '产品站 5', '产品'), asset(10, '产品站 待确认', '产品'),
    ...Array.from({ length: 5 }, (_, i) => asset(11 + i, `画布设计 ${i + 1}`, '画布设计'))];
  await evaluate(pageDb, 'seed', { assets: next });
  await reload();
  await click('解析 7 条');
  await click('开始解析', { exact: true });
  await waitFor('both suggestion kinds in the inbox', bodyHas, ['建议新建 1 个胶囊 · 归入已有胶囊 2 条'], 60_000);
  check('assign request used the parse model', requests.some((r) => r.kind === 'assign' && r.url.includes('mock-parse')));
  const latestGroup = requests.filter((r) => r.kind === 'group').at(-1);
  check('grouping uses the compile model and excludes existing assignments',
    latestGroup.url.includes('mock-compile') && latestGroup.text.includes('画布设计') && !latestGroup.text.includes('产品站 5'));
  snap = await read();
  check('both suggestion types wait for confirmation', snap.capsules.length === 2 &&
    next.every((asset) => snap.assets.find((latest) => latest.id === asset.id).capsuleIds.length === 0));

  await click('查看和调整', { exact: true });
  await waitFor('combined review', bodyHas, ['调整分组建议']);
  await evaluate(pageSetValue, 'select[aria-label="「产品站 待确认」归入哪个胶囊"]', '');
  await evaluate(pageSetValue, 'input[aria-label="胶囊名称"]', '画布作品展览');
  await click('保存调整', { exact: true });
  snap = await waitDb('combined review accepted', (state) => capsuleIn(state, product.id)?.assetIds.includes('m3-9') &&
    state.capsules.some((capsule) => capsule.name === '画布作品展览'));
  const a9 = snap.assets.find((a) => a.id === 'm3-9');
  const skipped = snap.assets.find((a) => a.id === 'm3-10');
  const canvas = snap.capsules.find((c) => c.name === '画布作品展览');
  check('adjusting suggestions creates the renamed capsule and assigns the selected asset',
    canvas.assetIds.length === 5 && !a9.capsuleSuggestion && a9.capsuleIds.includes(product.id));
  check('an ignored suggestion is left in the inbox', !skipped.capsuleSuggestion && skipped.capsuleIds.length === 0);

  // 4. Constitution: distill, pin, add, re-distill.
  console.log('\n— constitution');
  await click('审美胶囊', { within: '[data-studio-nav]' });
  await waitFor('capsule card', (id) => {
    const card = document.querySelector(`[data-capsule-id="${id}"]`);
    card?.click();
    return !!card;
  }, [product.id]);
  await click('工作台', { exact: true });
  await click('提炼宪法', { exact: true });
  await waitFor('constitution distilled', () => document.querySelectorAll('[data-rules="principles"] li').length > 0);
  snap = await read();
  let cap = snap.capsules.find((c) => c.id === product.id);
  check('first distillation stored rules and covered 5 members', cap.constitution.principles.length === 3 && cap.distilledAssetIds.length === 5 && !!cap.constitutionUpdatedAt);
  const pinned = cap.constitution.principles[0];
  await click('锁定', { exact: true, within: '[data-rules="principles"] li:first-child' });
  await waitFor('rule pinned', () => document.querySelector('[data-rules="principles"] li:first-child')?.dataset.rulePinned === 'true');
  check('first distillation (nothing locked or hand-written) made no check call', !requests.some((r) => r.kind === 'check'));
  await evaluate(pageSetValue, 'input[placeholder^="+ 添加一条原则"]', 'Logo 区高度 64px', true);
  await waitFor('hand rule added', bodyHas, ['Logo 区高度 64px']);
  await click('重新提炼', { exact: true });
  await waitFor('second distillation', () => !document.body.innerText.includes('提炼中…') && document.body.innerText.includes('内容最大宽度 1200px'), [], 30_000);
  snap = await read();
  cap = snap.capsules.find((c) => c.id === product.id);
  const distillReq = requests.filter((r) => r.kind === 'distill').at(-1);
  const checkReq = requests.filter((r) => r.kind === 'check').at(-1);
  check('pinned rule kept verbatim and first after re-distill', cap.constitution.principles[0].id === pinned.id && cap.constitution.principles[0].text === pinned.text && cap.constitution.principles[0].pinned);
  check('hand-written rule kept verbatim right after it', cap.constitution.principles[1]?.text === 'Logo 区高度 64px' && cap.constitution.principles[1].userAuthored === true);
  check('near-duplicate of the pinned rule dropped', cap.constitution.principles.filter((r) => r.text.startsWith('全页只用 1 个强调色')).length === 1);
  check('distill prompt carried the locked and hand-written rules', distillReq.text.includes(`[原则] ${pinned.text}`) && distillReq.text.includes('U1 [原则] Logo 区高度 64px'));
  check(
    'check call saw kept rules; the conflicting rule was dropped and reported',
    !!checkReq && checkReq.text.includes('[原则·手写] Logo 区高度 64px') && !cap.constitution.principles.some((r) => r.text === '强调色可用 2 个') && (await evaluate(bodyHas, '已自动改写或删除'))
  );
  check('distill used the compile model without images', distillReq.url.includes('mock-compile') && distillReq.images.length === 0);
  await screenshot('m3-constitution.png');

  // 5. Compile, edit, roll back, compile all.
  console.log('\n— prompts');
  await click('编译', { exact: true });
  await waitFor('ui_code compiled', () => !!document.querySelector('[data-prompt-editor]'));
  snap = await read();
  cap = snap.capsules.find((c) => c.id === product.id);
  const v1 = cap.compiledPrompts.ui_code;
  check(
    'ui_code prompt v1: translated locked rule, no leftover Chinese, one call',
    v1?.version === 1 && v1.content.includes('[LOCKED] Locked rule 1, translated') && !/[\u4e00-\u9fff]/.test(v1.content) && v1.language === 'en' && requests.filter((r) => r.kind === 'compile').length === 1
  );
  const compileReq = requests.filter((r) => r.kind === 'compile').at(-1);
  check('compile request: English, DESIGN_TASTE target, CSS tokens, no images', /Write everything in English/.test(compileReq.system) && /DESIGN_TASTE\.md/.test(compileReq.system) && compileReq.text.includes('Observed CSS tokens') && compileReq.images.length === 0);

  await evaluate(pageSetValue, '[data-prompt-editor]', `${v1.content}\n- MUST NOT use more than 2 font families`);
  await click('作品舞台', { exact: true });
  await waitFor('capsule stage shows collected previews, principles, and hex palette', () => {
    const stage = document.querySelector('section[aria-labelledby="stage-title"]');
    return stage?.querySelectorAll('[data-stage-work]').length === 5 &&
      !!stage.querySelector('img')?.naturalWidth &&
      stage.innerText.includes('代表原则') &&
      stage.innerText.includes('已锁定') &&
      stage.innerText.includes('#E4F222') &&
      !document.querySelector('[data-prompt-editor]').getClientRects().length;
  });
  await screenshot('m3-stage.png');
  await click('产品站 1', { within: 'section[aria-labelledby="stage-title"]' });
  await waitFor('stage opens the asset detail', () => {
    const detail = [...document.querySelectorAll('aside')].find((aside) => aside.querySelector('h2')?.textContent === '产品站 1');
    return detail?.querySelector('a')?.href === 'https://e2e-1.example/' &&
      detail.innerText.includes('视口截图') && detail.innerText.includes('我的批注');
  });
  await click('关闭', { exact: true });
  await click('工作台', { exact: true });
  check('returning from the stage preserves the unsaved prompt draft', await evaluate(() =>
    document.querySelector('[data-prompt-editor]').value.endsWith('MUST NOT use more than 2 font families')
  ));
  await click('保存为 v2', { exact: true });
  snap = await waitDb('v2 saved', (s) => capsuleIn(s, product.id).compiledPrompts.ui_code?.version === 2);
  cap = capsuleIn(snap, product.id);
  check('manual edit saved as v2 (userEdited)', cap.compiledPrompts.ui_code.userEdited && cap.compiledPrompts.ui_code.history.length === 1 && cap.compiledPrompts.ui_code.content.includes('2 font families'));

  await sleep(300);
  await evaluate(pageSetValue, 'select[aria-label="版本"]', '1');
  await waitFor('diff shown', bodyHas, ['回滚到 v1']);
  await screenshot('m3-capsule-diff.png');
  await click('回滚到 v1', { exact: true });
  snap = await waitDb('rolled back', (s) => capsuleIn(s, product.id).compiledPrompts.ui_code?.version === 3);
  cap = capsuleIn(snap, product.id);
  check('rollback restores v1 content as v3', cap.compiledPrompts.ui_code.content === v1.content && cap.compiledPrompts.ui_code.history.length === 2);

  await click('全部编译', { exact: true });
  snap = await waitDb(
    'all targets compiled',
    (s) => ['video_gen', 'image_gen', 'general'].every((t) => capsuleIn(s, product.id).compiledPrompts[t]) && capsuleIn(s, product.id).compiledPrompts.ui_code.version === 4,
    60_000
  );
  cap = capsuleIn(snap, product.id);
  check('compile all produced all 4 targets with locked rules', ['ui_code', 'video_gen', 'image_gen', 'general'].every((t) => cap.compiledPrompts[t]?.content.includes('[LOCKED] Locked rule 1, translated')));
  await waitFor('compile finished', () => !document.body.innerText.includes('编译中'), [], 10_000);
  await screenshot('m3-capsule.png');

  await click('中文', { exact: true });
  await waitFor('language stale hint', bodyHas, ['语言已切换']);
  check('switching to 中文 marks prompts as stale', true);

  // 6. Both exhibition views link locally calculated traits back to the evidence.
  console.log('\n— exhibition');
  const beforeExhibition = requests.length;
  await click('审美展厅', { exact: true, within: '[data-studio-nav]' });
  await waitFor('the exhibition shows analyzed works only', bodyHas, ['14 件已解析作品']);
  await waitFor('typography classifier recognizes Inter as sans-serif', () =>
    document.querySelector('section[aria-labelledby="exhibition-profile"]')?.innerText.includes('无衬线字体')
  );
  await click('布局密度', { within: 'section[aria-labelledby="exhibition-profile"]' });
  await waitFor('profile evidence', bodyHas, ['14 / 14 件作品出现']);
  await click('背景用色', { within: 'section[aria-labelledby="exhibition-profile"]' });
  await evaluate(pageSetValue, 'select[aria-label="同维度特征"]', 'color:浅色中性背景');
  await waitFor('other observations in the selected dimension sync left and right panels', () => {
    const panel = document.querySelector('section[aria-labelledby="exhibition-evidence"]');
    const profile = document.querySelector('section[aria-labelledby="exhibition-profile"]');
    return panel?.querySelector('h2')?.textContent === '浅色中性背景' &&
      panel.innerText.includes('3 / 14 件作品出现') &&
      profile?.innerText.includes('浅色中性背景');
  });
  await screenshot('m3-exhibition-profile.png');
  await evaluate(pageSetValue, 'select[aria-label="素材范围"]', '__assigned__');
  await waitFor('assigned-capsules scope excludes unassigned assets', bodyHas, ['13 件已解析作品 · 3 个相关胶囊']);
  await evaluate(pageSetValue, 'select[aria-label="素材范围"]', '');
  await click('知识图谱', { exact: true });
  await waitFor('knowledge graph has local connections', () => !!document.querySelector('section[aria-labelledby="exhibition-graph"] svg path'));
  await screenshot('m3-exhibition-graph.png');
  await evaluate(pageSetValue, 'select[aria-label="从偏好出发"]', 'preference:tag:产品官网');
  await waitFor('an existing asset tag is a valid graph entry', () => document.querySelector('[data-graph-focus="preference"]')?.innerText.includes('产品官网'));
  await evaluate(pageSetValue, 'select[aria-label="素材范围"]', product.id);
  await waitFor('the graph scopes to one capsule', bodyHas, ['5 件已解析作品 · 1 个相关胶囊']);
  await evaluate(pageSetValue, 'select[aria-label="从偏好出发"]', 'preference:density:疏朗布局');
  await click('暗色极简产品官网', { within: 'section[aria-labelledby="exhibition-graph"]' });
  await waitFor('a capsule node reveals its supporting works and preferences', () =>
    document.querySelector('[data-graph-focus="group"]')?.innerText.includes('暗色极简产品官网') &&
    !!document.querySelector('ul[aria-label="胶囊内的偏好"] button') &&
    !!document.querySelector('button[aria-label="展开作品 产品站 5"]')
  );
  await click('产品站 5', { within: 'section[aria-labelledby="exhibition-graph"]' });
  await waitFor('a work node reveals its capsule and observed preferences', () =>
    document.querySelector('[data-graph-focus="work"]')?.innerText.includes('产品站 5') &&
    !!document.querySelector('ul[aria-label="作品所在的胶囊"] button') &&
    !!document.querySelector('ul[aria-label="从作品中观察到的偏好"] button')
  );
  await click('查看原始截图与详情', { exact: true, within: 'section[aria-labelledby="exhibition-evidence"]' });
  await waitFor('gallery evidence opens original asset details', () => [...document.querySelectorAll('aside')].some((aside) =>
    aside.querySelector('h2')?.textContent === '产品站 5' && aside.querySelector('a')?.href === 'https://e2e-9.example/' &&
    aside.innerText.includes('视口截图') && aside.innerText.includes('我的批注')
  ));
  await click('关闭', { exact: true });
  await click('暗色极简产品官网', { exact: true, within: 'nav[aria-label="图谱浏览路径"]' });
  await click('打开胶囊工作台', { exact: true, within: 'section[aria-labelledby="exhibition-evidence"]' });
  await click('← 审美展厅', { exact: true });
  await waitFor('return to the graph without losing scope', (id) =>
    document.querySelector('select[aria-label="素材范围"]')?.value === id &&
    document.querySelector('[data-graph-focus="group"]')?.innerText.includes('暗色极简产品官网'), [product.id]);
  check('the exhibition uses existing data without model requests', requests.length === beforeExhibition);

  // 7. Global request checks.
  console.log('\n— requests');
  check('every model request used the configured key', requests.every((r) => r.key === API_KEY));
  check('only analysis requests carried images', requests.every((r) => (r.kind === 'analyze') === r.images.length > 0));
  console.log(`      ${requests.length} model requests: ${Object.entries(requests.reduce((m, r) => ({ ...m, [r.kind]: (m[r.kind] ?? 0) + 1 }), {})).map(([k, n]) => `${k} ${n}`).join(', ')}`);

  console.log('\n— friend trial');
  const trial = await startTrialRelay();
  const trialHeaders = { authorization: `Bearer ${trial.invite}`, 'content-type': 'application/json' };
  const unauthorized = await fetch(`${trial.baseUrl}/v1/models`);
  const forbidden = await fetch(`${trial.baseUrl}/v1/generate`, {
    method: 'POST', headers: trialHeaders,
    body: JSON.stringify({ role: 'parse', model: 'trial-writer', system: '', text: 'denied', maxOutputTokens: 16 }),
  });
  check('trial relay requires an invite and enforces model roles', unauthorized.status === 401 && forbidden.status === 403);

  await click('设置', { exact: true, within: '[data-studio-nav]' });
  await click('使用试用码', { exact: true });
  await evaluate(pageSetValue, '#trial-code', trial.code);
  await click('连接并加载模型', { exact: true });
  await waitFor('trial catalog filters models for each role', () => {
    const selects = document.querySelectorAll('#trial-title ~ div select');
    return selects[0]?.options.length === 1 && selects[0].value === 'trial-vision' &&
      selects[1]?.options.length === 1 && selects[1].value === 'trial-writer';
  });
  await click('测试所选模型', { exact: true });
  await waitFor('both trial roles pass a text request', bodyHas, ['两个模型均已通过文本连接测试。']);
  await click('保存并启用试用', { exact: true });
  await waitFor('trial settings active', bodyHas, ['已启用试用模型。']);
  await screenshot('m3-trial-settings.png');

  const trialAsset = asset(30, '好友试用素材', '试用');
  await evaluate(pageDb, 'seed', { assets: [trialAsset] });
  await reload();
  await click('解析 1 条');
  await click('开始解析', { exact: true });
  snap = await waitDb('slow image analysis through trial relay', (s) => s.assets.some((a) => a.id === trialAsset.id && a.status === 'ready'), 70_000);
  const tried = snap.assets.find((a) => a.id === trialAsset.id);
  const modelRequest = requests.find((r) => r.kind === 'analyze' && r.text.includes('好友试用素材'));
  check('slow trial analysis forwards the image with the upstream key held only by the relay',
    tried.analysis?.provider === 'trial' && tried.analysis.model === 'trial-vision' &&
    modelRequest?.key === API_KEY && modelRequest.images[0] === 'image/webp');

  await click('设置', { exact: true, within: '[data-studio-nav]' });
  await waitFor('trial mode persisted across reload', bodyHas, ['正在使用试用模型']);
  await click('自己的 API Key', { exact: true });
  await waitFor('personal model settings were preserved', () =>
    [...document.querySelectorAll('input')].some((input) => input.value === 'mock-parse'));
  await click('保存模型设置', { exact: true });
  await waitFor('personal settings restored', bodyHas, ['已保存']);
} catch (err) {
  failed = true;
  console.error('E2E error:', err);
} finally {
  await send('Browser.close').catch(() => chrome.kill());
  trialRelay?.kill();
  server.close();
  await fs.rm(profile, { recursive: true, force: true }).catch(() => undefined);
  process.exitCode = failed ? 1 : 0;
  console.log(failed ? `\nE2E m3: FAILED (${passed} passed)` : `\nE2E m3: PASSED (${passed} checks)`);
}
