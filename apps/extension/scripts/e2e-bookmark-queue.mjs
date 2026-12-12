// End-to-end self-check for the website collector, run against a real Chrome.
//
// Launches an isolated Chrome profile, loads .output/chrome-mv3 through the CDP
// Extensions domain (branded Chrome ignores --load-extension), queues real URLs,
// simulates the user staying on the workbench, then reads every result back
// from IndexedDB. Also checks that the collector window stays minimized, that
// source entries/paths are recorded, and that legacy bookmark items get their
// folder path backfilled from the real bookmark tree.
//
// Usage (from apps/extension, after `pnpm build`):
//   node scripts/e2e-bookmark-queue.mjs [url ...]
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, '..');
const repoRoot = path.resolve(extDir, '../..');
const outDir = path.join(repoRoot, '.cache/e2e');
const { canonicalizeUrl } = await import(path.join(repoRoot, 'packages/core/dist/index.js'));

const CHROME =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const DEFAULT_URLS = [
  'https://robwalker.net/',
  'https://notyourtype.nl/',
  'https://rect.repair/',
  'https://linear.app/',
  'https://stripe.com/',
];
const urls = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_URLS;
const PER_ITEM_BUDGET_MS = 45_000;

// ---------- minimal CDP over --remote-debugging-pipe ----------
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'taste-agent-e2e-'));
const chrome = spawn(
  CHROME,
  [
    `--user-data-dir=${profile}`,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1280,900',
    'about:blank',
  ],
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

async function evaluate(sessionId, fn, ...args) {
  const expression = `(${fn})(...${JSON.stringify(args)})`;
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  return res.result.value;
}

// ---------- in-page helpers (serialized and run inside the workbench page) ----------
async function pageEnqueue(items) {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('taste-agent-local-db');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const tx = db.transaction(['queue', 'settings'], 'readwrite');
  for (const item of items) tx.objectStore('queue').put(item);
  tx.objectStore('settings').put({ key: 'bookmarkQueuePaused', value: false });
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  await chrome.runtime.sendMessage({ type: 'queue:kick' });
  return items.length;
}

async function pageSnapshot(withImages) {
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
  const [queue, assets, blobs] = await Promise.all([all('queue'), all('assets'), all('blobs')]);
  db.close();
  const toDataUrl = (blob) =>
    new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    });
  return {
    queue: queue.map(({ url, status, message, assetId }) => ({ url, status, message, assetId })),
    assets: assets.map((a) => ({
      id: a.id,
      url: a.canonicalUrl,
      status: a.status,
      frames: a.localMedia?.frameBlobKeys ?? [],
      fonts: a.rawWebTokens?.fonts,
      colors: a.rawWebTokens?.colors,
      radii: a.rawWebTokens?.radii,
      maxWidth: a.rawWebTokens?.maxWidth,
      sourceEntry: a.sourceEntry,
      sourcePath: a.sourcePath,
    })),
    blobs: await Promise.all(
      blobs.map(async (b) => ({
        key: b.key,
        type: b.blob.type,
        bytes: b.blob.size,
        width: b.width,
        height: b.height,
        dataUrl: withImages && b.key.endsWith(':frame:0') ? await toDataUrl(b.blob) : undefined,
      }))
    ),
  };
}

// ---------- run ----------
let failed = false;
try {
  const { id: extId } = await send('Extensions.loadUnpacked', { path: path.join(extDir, '.output/chrome-mv3') });
  console.log(`extension loaded: ${extId}`);

  const { targetId } = await send('Target.createTarget', { url: `chrome-extension://${extId}/workbench.html` });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Runtime.enable', {}, sessionId);
  for (let i = 0; i < 40; i++) {
    const ready = await evaluate(sessionId, () => document.readyState === 'complete' && !!document.querySelector('aside'));
    if (ready) break;
    await sleep(250);
  }

  // One real bookmark, queued below without source fields like a pre-upgrade item.
  const legacyUrl = urls[1 % urls.length];
  const barTitle = await evaluate(
    sessionId,
    async (url) => {
      const [bar] = await chrome.bookmarks.get('1');
      const folder = await chrome.bookmarks.create({ parentId: '1', title: 'E2E 灵感' });
      const sub = await chrome.bookmarks.create({ parentId: folder.id, title: '字体' });
      await chrome.bookmarks.create({ parentId: sub.id, title: 'legacy', url });
      return bar.title;
    },
    legacyUrl
  );
  const sourceFor = (url, i) => {
    if (url === legacyUrl) return { expectEntry: 'chrome_bookmark', expectPath: [barTitle, 'E2E 灵感', '字体'] };
    if (i % 3 === 2) return { sourceEntry: 'paste', expectEntry: 'paste', expectPath: undefined };
    const sourcePath = [barTitle, 'E2E 灵感', i % 2 ? '产品' : '作品集'];
    return { sourceEntry: 'chrome_bookmark', sourcePath, expectEntry: 'chrome_bookmark', expectPath: sourcePath };
  };

  const now = Date.now();
  const expectations = new Map();
  const items = urls.map((url, i) => {
    const { expectEntry, expectPath, ...source } = sourceFor(url, i);
    const id = `e2e-${i}-${now}`;
    expectations.set(id, { expectEntry, expectPath });
    return {
      id,
      url,
      canonicalUrl: canonicalizeUrl(url),
      title: url,
      ...source,
      status: 'queued',
      addedAt: new Date(now + i).toISOString(),
    };
  });
  await evaluate(sessionId, pageEnqueue, items);
  console.log(`queued ${items.length} urls`);

  // Simulate the user going back to the workbench while the queue runs.
  await sleep(1500);
  await send('Target.activateTarget', { targetId });
  console.log('workbench brought to front (collector window covered)');

  const deadline = Date.now() + PER_ITEM_BUDGET_MS * urls.length;
  const windowStates = new Set();
  let snap;
  while (Date.now() < deadline) {
    await sleep(3000);
    const states = await evaluate(sessionId, async () => {
      const windows = await chrome.windows.getAll({ populate: true });
      return windows
        .filter((w) => w.tabs?.some((t) => /^https?:/.test(t.url ?? t.pendingUrl ?? '')))
        .map((w) => w.state);
    });
    for (const s of states) windowStates.add(s);
    snap = await evaluate(sessionId, pageSnapshot, false);
    const left = snap.queue.filter((q) => q.status === 'queued' || q.status === 'running').length;
    process.stdout.write(`\r  remaining ${left}/${urls.length}   `);
    if (left === 0) break;
  }
  console.log('');

  // Reopening the workbench runs the bookmark-path backfill for legacy items.
  await send('Page.reload', {}, sessionId);
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    const ok = await evaluate(sessionId, () => document.readyState === 'complete' && !!document.querySelector('aside')).catch(() => false);
    if (ok) break;
  }
  await sleep(1500);
  snap = await evaluate(sessionId, pageSnapshot, true);

  await fs.mkdir(outDir, { recursive: true });
  console.log('\n=== results ===');
  for (const q of snap.queue) {
    const asset = snap.assets.find((a) => a.id === q.assetId);
    const frames = snap.blobs.filter((b) => asset?.frames.includes(b.key));
    const ok = q.status === 'done' && frames.length > 0 && asset?.fonts && asset?.colors;
    if (!ok) failed = true;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${q.status.padEnd(12)} ${q.url}${q.message ? `  (${q.message})` : ''}`);
    const expected = expectations.get(q.assetId);
    if (expected) {
      const sourceOk =
        asset?.sourceEntry === expected.expectEntry &&
        JSON.stringify(asset?.sourcePath) === JSON.stringify(expected.expectPath);
      if (!sourceOk) failed = true;
      console.log(
        `        ${sourceOk ? 'PASS' : 'FAIL'}  source ${asset?.sourceEntry} / ${(asset?.sourcePath ?? []).join(' / ')}` +
          (sourceOk ? '' : `  (expected ${expected.expectEntry} / ${(expected.expectPath ?? []).join(' / ')})`)
      );
    }
    for (const f of frames) {
      const shortEdge = Math.min(f.width, f.height);
      if (f.type !== 'image/webp' || shortEdge > 768) failed = true;
      console.log(`        ${f.key.split(':').slice(1).join(':')}  ${f.type} ${f.width}x${f.height} ${(f.bytes / 1024).toFixed(1)}KB${shortEdge > 768 ? '  SHORT EDGE > 768!' : ''}`);
    }
    if (asset?.fonts) {
      console.log(`        fonts h=${asset.fonts.heading.slice(0, 2).join(' / ')}  b=${asset.fonts.body.slice(0, 2).join(' / ')}`);
      console.log(`        colors bg=${asset.colors.background.slice(0, 3).join(' ')} text=${asset.colors.text.slice(0, 2).join(' ')} accent=${asset.colors.accent.slice(0, 3).join(' ')}`);
    }
    const cover = snap.blobs.find((b) => b.key === `${q.assetId}:frame:0`);
    if (cover?.dataUrl) {
      const file = path.join(outDir, `${new URL(q.url).hostname}.webp`);
      await fs.writeFile(file, Buffer.from(cover.dataUrl.split(',')[1], 'base64'));
    }
  }
  // Expand the whole source tree, open one folder, and screenshot the workbench.
  await evaluate(sessionId, async () => {
    for (let pass = 0; pass < 4; pass++) {
      document.querySelectorAll('aside button[aria-label="展开"]:not(.invisible)').forEach((b) => b.click());
      await new Promise((r) => setTimeout(r, 150));
    }
    const folder = [...document.querySelectorAll('aside button')].find((b) => b.textContent?.startsWith('E2E 灵感'));
    folder?.click();
    await new Promise((r) => setTimeout(r, 300));
  });
  await send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 2, mobile: false }, sessionId);
  await sleep(500);
  const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  await fs.writeFile(path.join(outDir, 'workbench.png'), Buffer.from(shot.data, 'base64'));
  console.log(`workbench screenshot: ${path.join(outDir, 'workbench.png')}`);

  const windows = await send('Target.getTargets');
  const leftover = windows.targetInfos.filter((t) => t.type === 'page' && t.url.startsWith('http')).length;
  console.log(`\ncollector pages still open after run: ${leftover}`);
  const states = [...windowStates];
  const silent = states.length > 0 && states.every((s) => s === 'minimized');
  if (!silent) failed = true;
  console.log(`${silent ? 'PASS' : 'FAIL'}  collector window states seen: ${states.join(', ') || '(none)'} (expected minimized only)`);
  console.log(`cover frames written to ${outDir}`);
} catch (err) {
  failed = true;
  console.error('E2E error:', err);
} finally {
  await send('Browser.close').catch(() => chrome.kill());
  await fs.rm(profile, { recursive: true, force: true }).catch(() => undefined);
  process.exitCode = failed ? 1 : 0;
  console.log(failed ? '\nE2E: FAILED' : '\nE2E: PASSED');
}
