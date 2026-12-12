// Prompt lab, step 1: collect real websites with the built extension and export
// them (asset records + viewport frames) for offline prompt testing.
//
// Usage (from apps/extension, after `pnpm build`):
//   node scripts/prompt-lab-collect.mjs [url ...]
// Output: <repo>/.cache/prompt-lab/assets/<id>.json and frames/<id>-<n>.webp
// (PROMPT_LAB_DIR overrides the directory; existing runs are never touched).
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, '..');
const repoRoot = path.resolve(extDir, '../..');
const labDir = path.resolve(process.env.PROMPT_LAB_DIR || path.join(repoRoot, '.cache/prompt-lab'));
const { canonicalizeUrl } = await import(path.join(repoRoot, 'packages/core/dist/index.js'));

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEFAULT_URLS = [
  ['https://linear.app/', '产品'],
  ['https://vercel.com/', '产品'],
  ['https://www.raycast.com/', '产品'],
  ['https://resend.com/', '产品'],
  ['https://notyourtype.nl/', '作品集'],
  ['https://robwalker.net/', '作品集'],
  ['https://www.pentagram.com/', '作品集'],
  ['https://rauno.me/', '作品集'],
  ['https://example.com/', '杂项'],
  ['https://linear.app/this-page-does-not-exist-404', '杂项'],
];
const args = process.argv.slice(2);
const urls = args.length ? args.map((u) => [u, '收集']) : DEFAULT_URLS;

const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'taste-agent-lab-'));
const chrome = spawn(
  CHROME,
  [`--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] }
);
let nextId = 1;
const pending = new Map();
let buffer = '';
chrome.stdio[4].on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let end;
  while ((end = buffer.indexOf('\0')) >= 0) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  }
});
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let sessionId;
async function evaluate(fn, ...a) {
  const res = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true }, sessionId);
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  return res.result.value;
}

async function pageDb(op, items) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('taste-agent-local-db');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const all = (store) =>
    new Promise((resolve) => {
      const req = db.transaction(store).objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result);
    });
  try {
    if (op === 'enqueue') {
      const tx = db.transaction(['queue', 'settings'], 'readwrite');
      for (const item of items) tx.objectStore('queue').put(item);
      tx.objectStore('settings').put({ key: 'bookmarkQueuePaused', value: false });
      await new Promise((r) => (tx.oncomplete = r));
      await chrome.runtime.sendMessage({ type: 'queue:kick' });
      return true;
    }
    if (op === 'progress') {
      const queue = await all('queue');
      return queue.filter((q) => q.status === 'queued' || q.status === 'running').length;
    }
    const [queue, assets, blobs] = await Promise.all([all('queue'), all('assets'), all('blobs')]);
    const toDataUrl = (blob) =>
      new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(blob);
      });
    const byKey = new Map(blobs.map((b) => [b.key, b]));
    return {
      queue: queue.map(({ url, status, message }) => ({ url, status, message })),
      assets: await Promise.all(
        assets.map(async (a) => ({
          asset: a,
          frames: await Promise.all((a.localMedia.frameBlobKeys ?? []).map((k) => (byKey.get(k) ? toDataUrl(byKey.get(k).blob) : null))),
        }))
      ),
    };
  } finally {
    db.close();
  }
}

let failed = false;
try {
  const { id: extId } = await send('Extensions.loadUnpacked', { path: path.join(extDir, '.output/chrome-mv3') });
  const { targetId } = await send('Target.createTarget', { url: `chrome-extension://${extId}/workbench.html` });
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  await send('Runtime.enable', {}, sessionId);
  for (let i = 0; i < 40 && !(await evaluate(() => document.readyState === 'complete' && !!document.querySelector('aside')).catch(() => false)); i++) await sleep(250);

  const now = Date.now();
  await evaluate(
    pageDb,
    'enqueue',
    urls.map(([url, folder], i) => ({
      id: `lab-${String(i + 1).padStart(2, '0')}`,
      url,
      canonicalUrl: canonicalizeUrl(url),
      title: url,
      sourceEntry: 'chrome_bookmark',
      sourcePath: ['书签栏', '灵感', folder],
      status: 'queued',
      addedAt: new Date(now + i).toISOString(),
    }))
  );
  console.log(`collecting ${urls.length} sites…`);
  const deadline = Date.now() + 50_000 * urls.length;
  while (Date.now() < deadline) {
    await sleep(3000);
    const left = await evaluate(pageDb, 'progress');
    process.stdout.write(`\r  remaining ${left}/${urls.length}   `);
    if (left === 0) break;
  }
  console.log('');

  const snap = await evaluate(pageDb, 'export');
  await fs.rm(path.join(labDir, 'assets'), { recursive: true, force: true });
  await fs.rm(path.join(labDir, 'frames'), { recursive: true, force: true });
  await fs.mkdir(path.join(labDir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(labDir, 'frames'), { recursive: true });
  for (const q of snap.queue) console.log(`  ${q.status.padEnd(12)} ${q.url}${q.message ? `  (${q.message})` : ''}`);
  for (const { asset, frames } of snap.assets) {
    const files = [];
    for (const [i, dataUrl] of frames.entries()) {
      if (!dataUrl) continue;
      const file = path.join(labDir, 'frames', `${asset.id}-${i}.webp`);
      await fs.writeFile(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
      files.push(file);
    }
    await fs.writeFile(path.join(labDir, 'assets', `${asset.id}.json`), JSON.stringify({ asset, frames: files }, null, 2));
  }
  console.log(`exported ${snap.assets.length} assets to ${labDir}`);
} catch (err) {
  failed = true;
  console.error('prompt-lab collect error:', err);
} finally {
  await send('Browser.close').catch(() => chrome.kill());
  await fs.rm(profile, { recursive: true, force: true }).catch(() => undefined);
  process.exitCode = failed ? 1 : 0;
}
