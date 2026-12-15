import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { TasteCapsule } from '@taste-agent/core';

export type AuditSurfaceType = 'showcase' | 'editorial' | 'product_app' | 'marketing';

export interface CritiqueViolation {
  ruleId: string;
  severity: 'critical' | 'warning';
  message: string;
  offendingSelectors: string[];
  fixHint: string;
}

export interface CritiqueAuditResult {
  passed: boolean;
  score: number;
  maxScore: number;
  attempt: number;
  maxAttempts: number;
  nextAction: 'PASS' | 'REVISE_AND_RECHECK' | 'STOP_AND_REPORT';
  surfaceType: AuditSurfaceType;
  targetUrl: string;
  violations: CritiqueViolation[];
  metrics: {
    rootBgHex: string;
    visibleElements: number;
    pageErrors: number;
    brokenImages: number;
    horizontalOverflowPx: number;
    shadowViolations: number;
    gradientViolations: number;
    fontFamilyCount: number;
    fontFamiliesUsed: string[];
    songtiFallbackCount: number;
    h1ToBodyRatio: number;
    h1LineHeightRatio: number;
    whitespacePct: number;
    accentPct: number;
    distinctChromaticHues: number;
    radiusClash: boolean;
  };
  viewportPngBase64: string;
}

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((x): x is string => Boolean(x));

async function resolveChrome(): Promise<string> {
  for (const bin of CHROME_CANDIDATES) {
    try {
      await fs.access(bin);
      return bin;
    } catch {
      // try next
    }
  }
  throw new Error('找不到 Chrome 可执行文件，请安装 Google Chrome 或设置 CHROME_PATH。');
}

/**
 * Strictly restricts critique targets to:
 *   1. Local dev servers (`http://localhost:*`, `http://127.0.0.1:*`, `http://[::1]:*`)
 *   2. Existing local `.html` / `.htm` preview files
 * Blocks external/public URLs and non-HTML sensitive files.
 */
export async function resolveSafeAuditTarget(raw: string): Promise<string> {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]') {
      throw new Error('安全限制：critique_output 只允许审计本机 localhost / 127.0.0.1 预览服务或本地 .html 文件，禁止访问公网 URL。');
    }
    return u.toString();
  }

  let absPath: string;
  if (/^file:\/\//i.test(trimmed)) {
    absPath = fileURLToPath(trimmed);
  } else {
    absPath = path.resolve(trimmed);
  }

  const ext = path.extname(absPath).toLowerCase();
  if (ext !== '.html' && ext !== '.htm') {
    throw new Error('安全限制：本地文件审计仅允许 .html / .htm 预览文件。');
  }
  const real = await fs.realpath(absPath);
  const stat = await fs.stat(real);
  if (!stat.isFile()) throw new Error('目标路径不是可读文件。');
  return pathToFileURL(real).href;
}

interface CapsuleExpectations {
  forbidShadow: boolean;
  forbidGradient: boolean;
  forbidSongti: boolean;
  maxAccentRatio: number;
  minShowcaseWhitespace: number;
}

export function extractCapsuleExpectations(capsule: TasteCapsule): CapsuleExpectations {
  const bag = [
    capsule.compiledPrompts.ui_code?.content ?? '',
    capsule.constitution.positioning,
    ...capsule.constitution.principles.map((p) => p.text),
    ...capsule.constitution.antiPatterns.map((a) => a.text),
  ].join('\n');
  const lower = bag.toLowerCase();

  const forbidShadow =
    /box-shadow\s*:\s*none|must not apply any\s*`?box-shadow|no\s+drop\s+shadow|零投影|禁止.*投影|无投影/.test(lower);
  const forbidGradient =
    /no gradients|zero chromatic gradients|must not use[^\n]*gradient|禁止.*渐变|无渐变/.test(lower);
  const forbidSongti =
    /songti|simsun|nsimsun|宋体/.test(lower);

  const accentPctMatch = bag.match(/(?:≤|<=|below|under)\s*(\d{1,2})\s*%\s*(?:of\s*(?:ui|viewport)|面积)/i);
  const maxAccentRatio = accentPctMatch ? Math.min(0.25, Math.max(0.02, Number(accentPctMatch[1]) / 100)) : 0.08;

  const wsMatch = bag.match(/(?:≥|>=|at least|maintain)\s*(\d{2})\s*%\s*(?:–|-)?(?:\d{2}%)?\s*(?:open|background)?\s*(?:whitespace|留白)/i);
  const minShowcaseWhitespace = wsMatch ? Math.min(0.8, Math.max(0.4, Number(wsMatch[1]) / 100)) : 0.55;

  return { forbidShadow, forbidGradient, forbidSongti, maxAccentRatio, minShowcaseWhitespace };
}

interface DomAuditPayload {
  rootBgHex: string;
  horizontalOverflowPx: number;
  visibleElements: number;
  brokenImages: number;
  shadowViolations: number;
  shadowSamples: string[];
  gradientViolations: number;
  gradientSamples: string[];
  fontFamiliesUsed: string[];
  fontFamilyCount: number;
  songtiFallbackCount: number;
  songtiSamples: string[];
  bodyFontSize: number;
  h1FontSize: number;
  h1ToBodyRatio: number;
  h1LineHeightRatio: number;
  radiusClash: boolean;
}

interface PixelAuditPayload {
  canvasWhitespaceRatio: number;
  highSatAccentRatio: number;
  distinctChromaticHues: number;
}

function inPageDomAudit(): DomAuditPayload {
  const toHex = (rgbStr: string): string | null => {
    const m = String(rgbStr || '').match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\s*\)/);
    if (!m) return null;
    if (m[4] !== undefined && Number(m[4]) === 0) return null;
    return (
      '#' +
      [m[1], m[2], m[3]]
        .map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()
    );
  };

  const describeSelector = (el: Element): string => {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id}` : '';
    const cls =
      typeof el.className === 'string' && el.className.trim()
        ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
        : '';
    return `${tag}${id}${cls}`;
  };

  const normalizeFont = (raw: string): string => {
    const clean = String(raw || '').trim().replace(/^['"]|['"]$/g, '');
    const low = clean.toLowerCase();
    if (!clean) return '';
    if (/^(ui-sans-serif|system-ui|-apple-system|blinkmacsystemfont|sans-serif|segoe ui|pingfang sc|microsoft yahei|helvetica neue|arial)$/.test(low)) {
      return 'system-sans';
    }
    if (/^(ui-monospace|monospace|sfmono-regular|menlo|monaco|consolas|courier new)$/.test(low)) {
      return 'system-mono';
    }
    return clean;
  };

  const bodyStyle = getComputedStyle(document.body);
  const htmlStyle = getComputedStyle(document.documentElement);
  const rootBgHex = toHex(bodyStyle.backgroundColor) || toHex(htmlStyle.backgroundColor) || '#FFFFFF';

  const loadedWebfonts = new Set<string>();
  if (document.fonts) {
    for (const f of document.fonts) {
      if (f.status === 'loaded') loadedWebfonts.add(f.family.replace(/^['"]|['"]$/g, '').toLowerCase());
    }
  }

  const isSongtiRisk = (familyStr: string): boolean => {
    const parts = familyStr
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
    if (!parts.length) return false;
    const first = parts[0].toLowerCase();
    if (/songti|stsong|simsun|nsimsun|pmingliu|mingliu/.test(first)) return true;
    const isDeclaredSerif = /serif|garamond|newsreader|georgia|times|playfair|source han serif|noto serif/.test(first);
    if (isDeclaredSerif && !loadedWebfonts.has(first)) {
      const hasSansFallback = parts.some((p) => /pingfang|yahei|sans-serif|system-ui|inter|helvetica|arial/.test(p.toLowerCase()));
      const hasGenericSerif = parts.some((p) => p.toLowerCase() === 'serif');
      if (hasGenericSerif && !hasSansFallback) return true;
    }
    return false;
  };

  let visibleElements = 0;
  let shadowViolations = 0;
  let gradientViolations = 0;
  let brokenImages = 0;
  let songtiFallbackCount = 0;
  const shadowSamples: string[] = [];
  const gradientSamples: string[] = [];
  const songtiSamples: string[] = [];
  const primaryFonts = new Set<string>();
  let hasSharpBox = false;
  let hasOversizedPillContainer = false;
  let largestHeading: { tag: string; fontSize: number; lineHeightRatio: number } | null = null;
  const bodyFontSize = parseFloat(bodyStyle.fontSize) || 16;

  for (const el of Array.from(document.querySelectorAll('body *'))) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'meta' || tag === 'link') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
    visibleElements++;

    if (tag === 'img') {
      const imgEl = el as HTMLImageElement;
      if (imgEl.complete && imgEl.naturalWidth === 0) brokenImages++;
    }

    if (st.boxShadow && st.boxShadow !== 'none' && !/0px 0px 0px 0px/.test(st.boxShadow)) {
      shadowViolations++;
      if (shadowSamples.length < 6) shadowSamples.push(`${describeSelector(el)} -> box-shadow: ${st.boxShadow.slice(0, 70)}`);
    }

    if (st.backgroundImage && /gradient\(/i.test(st.backgroundImage)) {
      gradientViolations++;
      if (gradientSamples.length < 6) gradientSamples.push(`${describeSelector(el)} -> ${st.backgroundImage.slice(0, 70)}`);
    }

    const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 0);
    if (hasDirectText) {
      const firstFont = normalizeFont(st.fontFamily.split(',')[0] ?? '');
      if (firstFont) primaryFonts.add(firstFont);
      if (isSongtiRisk(st.fontFamily)) {
        songtiFallbackCount++;
        if (songtiSamples.length < 4) songtiSamples.push(`${describeSelector(el)} -> font-family: ${st.fontFamily.slice(0, 70)}`);
      }
      const fs = parseFloat(st.fontSize) || 0;
      const lhRaw = st.lineHeight === 'normal' ? fs * 1.2 : parseFloat(st.lineHeight) || fs * 1.2;
      if (tag === 'h1' || (fs >= 24 && (!largestHeading || fs > largestHeading.fontSize))) {
        if (tag === 'h1' || !largestHeading || largestHeading.tag !== 'h1') {
          largestHeading = { tag, fontSize: Number(fs.toFixed(1)), lineHeightRatio: Number((lhRaw / Math.max(1, fs)).toFixed(2)) };
        }
      }
    }

    const hasBoxChrome =
      (st.borderWidth && parseFloat(st.borderWidth) > 0 && st.borderStyle !== 'none') ||
      (toHex(st.backgroundColor) && toHex(st.backgroundColor) !== rootBgHex);
    if (hasBoxChrome && rect.width >= 48 && rect.height >= 24) {
      const r = parseFloat(st.borderRadius) || 0;
      if (r <= 1 && rect.width >= 120 && rect.height >= 60) hasSharpBox = true;
      if (r >= 20 && rect.height >= 44 && rect.width >= 120) hasOversizedPillContainer = true;
    }
  }

  const h1FontSize = largestHeading?.fontSize ?? bodyFontSize;
  return {
    rootBgHex,
    horizontalOverflowPx: Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)),
    visibleElements,
    brokenImages,
    shadowViolations,
    shadowSamples,
    gradientViolations,
    gradientSamples,
    fontFamiliesUsed: [...primaryFonts].slice(0, 8),
    fontFamilyCount: primaryFonts.size,
    songtiFallbackCount,
    songtiSamples,
    bodyFontSize: Number(bodyFontSize.toFixed(1)),
    h1FontSize,
    h1ToBodyRatio: Number((h1FontSize / Math.max(1, bodyFontSize)).toFixed(2)),
    h1LineHeightRatio: largestHeading?.lineHeightRatio ?? 1.2,
    radiusClash: hasSharpBox && hasOversizedPillContainer,
  };
}

async function inPagePixelAudit(pngBase64: string, rootBgHex: string): Promise<PixelAuditPayload> {
  const clean = String(rootBgHex || '#FFFFFF').replace('#', '');
  const [cr, cg, cb] =
    clean.length === 6
      ? [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)]
      : [255, 255, 255];

  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = `data:image/png;base64,${pngBase64}`;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);

  let sampled = 0;
  let canvasPixels = 0;
  let highSatPixels = 0;
  const hueBuckets = new Array<number>(12).fill(0);

  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      sampled++;
      if (Math.abs(r - cr) <= 8 && Math.abs(g - cg) <= 8 && Math.abs(b - cb) <= 8) canvasPixels++;

      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const max = Math.max(rn, gn, bn);
      const min = Math.min(rn, gn, bn);
      const delta = max - min;
      const sat = max === 0 ? 0 : delta / max;
      if (sat >= 0.5 && max >= 0.35) {
        highSatPixels++;
        let hue = 0;
        if (delta > 0) {
          if (max === rn) hue = ((gn - bn) / delta) % 6;
          else if (max === gn) hue = (bn - rn) / delta + 2;
          else hue = (rn - gn) / delta + 4;
          hue = (hue * 60 + 360) % 360;
        }
        hueBuckets[Math.floor(hue / 30) % 12]++;
      }
    }
  }

  return {
    canvasWhitespaceRatio: Number((canvasPixels / Math.max(1, sampled)).toFixed(4)),
    highSatAccentRatio: Number((highSatPixels / Math.max(1, sampled)).toFixed(4)),
    distinctChromaticHues: hueBuckets.filter((cnt) => cnt / Math.max(1, sampled) >= 0.0025).length,
  };
}

/**
 * Runs a real headless Chrome (1440x900) deterministic DOM & pixel aesthetic critique
 * against the target Taste Capsule. Zero LLM inference inside MCP.
 */
export async function runDeterministicCritique(input: {
  capsule: TasteCapsule;
  targetUrl: string;
  surfaceType: AuditSurfaceType;
  attempt: number;
  maxAttempts?: number;
}): Promise<CritiqueAuditResult> {
  const maxAttempts = input.maxAttempts ?? 3;
  const safeUrl = await resolveSafeAuditTarget(input.targetUrl);
  const expectations = extractCapsuleExpectations(input.capsule);
  const chromeBin = await resolveChrome();
  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'taste-critique-'));

  const proc = spawn(
    chromeBin,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-sync',
      '--hide-scrollbars',
      '--mute-audio',
      '--window-size=1440,900',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  let ws: WebSocket | null = null;
  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let stderrBuf = '';
      const timer = setTimeout(() => reject(new Error('启动无头 Chrome 超时')), 15_000);
      proc.stderr.on('data', (d: Buffer) => {
        stderrBuf += d.toString('utf-8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chrome 退出 (code=${code}): ${stderrBuf.slice(-400)}`));
      });
    });

    ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      ws!.addEventListener('open', () => resolve(), { once: true });
      ws!.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')), { once: true });
    });

    let nextId = 1;
    const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
    const listeners = new Set<(msg: any) => void>();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data));
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id)!;
        pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message));
        else p.resolve(m.result);
      } else if (m.method) {
        for (const fn of listeners) fn(m);
      }
    });

    const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
      new Promise<any>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws!.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });

    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const pageErrors: string[] = [];
    let loadResolve: (() => void) | null = null;
    const loadPromise = new Promise<void>((r) => {
      loadResolve = r;
    });
    listeners.add((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === 'Page.loadEventFired') loadResolve?.();
      if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(String(msg.params?.exceptionDetails?.exception?.description || 'JS Error').slice(0, 180));
      }
    });

    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send(
      'Emulation.setDeviceMetricsOverride',
      { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
      sessionId
    );
    await send('Page.navigate', { url: safeUrl }, sessionId);
    await Promise.race([loadPromise, new Promise((r) => setTimeout(r, 10_000))]);
    await send(
      'Runtime.evaluate',
      {
        expression: `Promise.race([document.fonts?.ready ?? Promise.resolve(), new Promise(r => setTimeout(r, 1500))]).then(() => new Promise(r => setTimeout(r, 350)))`,
        awaitPromise: true,
      },
      sessionId
    );

    const domRes = await send(
      'Runtime.evaluate',
      { expression: `(${inPageDomAudit.toString()})()`, returnByValue: true },
      sessionId
    );
    const dom = domRes.result.value as DomAuditPayload;

    const shot = await send(
      'Page.captureScreenshot',
      { format: 'png', clip: { x: 0, y: 0, width: 1440, height: 900, scale: 1 } },
      sessionId
    );
    const viewportPngBase64 = String(shot.data);

    const pxRes = await send(
      'Runtime.evaluate',
      {
        expression: `(${inPagePixelAudit.toString()})(${JSON.stringify(viewportPngBase64)}, ${JSON.stringify(dom.rootBgHex)})`,
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId
    );
    const pixels = pxRes.result.value as PixelAuditPayload;

    // Score & collect actionable selector-level violations
    let score = 0;
    const violations: CritiqueViolation[] = [];

    // 1. Render integrity (10 pts)
    const renderOk = pageErrors.length === 0 && dom.brokenImages === 0 && dom.horizontalOverflowPx <= 4 && dom.visibleElements >= 5;
    score += renderOk ? 10 : Math.max(0, 10 - pageErrors.length * 4 - dom.brokenImages * 3 - (dom.horizontalOverflowPx > 4 ? 4 : 0));
    if (!renderOk) {
      violations.push({
        ruleId: 'render_integrity',
        severity: 'critical',
        message: `Rendering issue: jsErrors=${pageErrors.length}, brokenImages=${dom.brokenImages}, horizontalOverflow=${dom.horizontalOverflowPx}px`,
        offendingSelectors: pageErrors.slice(0, 4),
        fixHint: 'Fix runtime JS exceptions, replace broken image URLs, and eliminate horizontal overflow at 1440px.',
      });
    }

    // 2. Zero box-shadow (15 pts)
    if (dom.shadowViolations === 0) {
      score += 15;
    } else {
      score += expectations.forbidShadow ? Math.max(0, 15 - dom.shadowViolations * 5) : 12;
      if (expectations.forbidShadow) {
        violations.push({
          ruleId: 'zero_shadow',
          severity: 'critical',
          message: `Found ${dom.shadowViolations} element(s) with non-none box-shadow, violating the capsule's zero-elevation rule.`,
          offendingSelectors: dom.shadowSamples,
          fixHint: 'Set `box-shadow: none` on all listed selectors; use spacing and 1px light borders for separation instead.',
        });
      }
    }

    // 3. Zero gradient (15 pts)
    if (dom.gradientViolations === 0) {
      score += 15;
    } else {
      score += expectations.forbidGradient ? Math.max(0, 15 - dom.gradientViolations * 5) : 12;
      if (expectations.forbidGradient) {
        violations.push({
          ruleId: 'zero_gradient',
          severity: 'critical',
          message: `Found ${dom.gradientViolations} element(s) using CSS gradients, violating the flat canvas Anti-Pattern.`,
          offendingSelectors: dom.gradientSamples,
          fixHint: 'Remove all linear-gradient/radial-gradient backgrounds on the listed selectors and use flat palette tokens.',
        });
      }
    }

    // 4. Font discipline & no Songti fallback (15 pts)
    const fontCountOk = dom.fontFamilyCount <= 2;
    const noSongti = dom.songtiFallbackCount === 0;
    score += (fontCountOk ? 8 : Math.max(0, 8 - (dom.fontFamilyCount - 2) * 3)) + (noSongti ? 7 : 0);
    if (!noSongti && expectations.forbidSongti) {
      violations.push({
        ruleId: 'songti_fallback',
        severity: 'critical',
        message: `Found ${dom.songtiFallbackCount} text node(s) risking OS Songti/SimSun serif fallback without a bundled serif webfont.`,
        offendingSelectors: dom.songtiSamples,
        fixHint: 'Remove generic `serif` / `Songti SC` / `SimSun` fallbacks and fall back to `"PingFang SC", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif`.',
      });
    }
    if (!fontCountOk) {
      violations.push({
        ruleId: 'font_restraint',
        severity: 'warning',
        message: `Page uses ${dom.fontFamilyCount} distinct font families (${dom.fontFamiliesUsed.join(', ')}); limit is <= 2.`,
        offendingSelectors: [],
        fixHint: 'Consolidate typography into at most 1–2 font families.',
      });
    }

    // 5. Archetype-aware type scale & line-height (15 pts)
    const ratio = dom.h1ToBodyRatio;
    const lhOk = dom.h1LineHeightRatio <= 1.35;
    let ratioOk = false;
    let rangeStr = '';
    if (input.surfaceType === 'showcase') {
      ratioOk = ratio >= 2.2 && ratio <= 5.5;
      rangeStr = '2.2–5.5x';
    } else if (input.surfaceType === 'editorial') {
      ratioOk = ratio >= 1.8 && ratio <= 4.2;
      rangeStr = '1.8–4.2x';
    } else if (input.surfaceType === 'product_app') {
      ratioOk = ratio >= 1.3 && ratio <= 2.4;
      rangeStr = '1.3–2.4x';
    } else {
      ratioOk = ratio >= 2.0 && ratio <= 4.8;
      rangeStr = '2.0–4.8x';
    }
    score += (ratioOk ? 9 : 3) + (lhOk ? 6 : 2);
    if (!ratioOk || !lhOk) {
      violations.push({
        ruleId: 'type_scale',
        severity: 'warning',
        message: `Typography scale mismatch for ${input.surfaceType}: H1/body=${ratio}x (expected ${rangeStr}), H1 line-height=${dom.h1LineHeightRatio} (expected <= 1.35).`,
        offendingSelectors: ['h1'],
        fixHint: `Adjust H1 font-size to stay within ${rangeStr} of body size and tighten H1 line-height to 1.05–1.25.`,
      });
    }

    // 6. Whitespace discipline (15 pts)
    const minWs =
      input.surfaceType === 'showcase'
        ? expectations.minShowcaseWhitespace
        : input.surfaceType === 'editorial'
          ? 0.48
          : 0.35;
    const wsPass = pixels.canvasWhitespaceRatio >= minWs;
    score += wsPass ? 15 : Math.max(0, Math.round(15 * (pixels.canvasWhitespaceRatio / Math.max(0.1, minWs))));
    if (!wsPass) {
      violations.push({
        ruleId: 'whitespace_ratio',
        severity: 'warning',
        message: `First-viewport open canvas whitespace is ${(pixels.canvasWhitespaceRatio * 100).toFixed(1)}%, below the ${(minWs * 100).toFixed(0)}% target for ${input.surfaceType}.`,
        offendingSelectors: ['main', 'header'],
        fixHint: 'Increase vertical breathing room, reduce boxed card density above the fold, and let the flat canvas breathe.',
      });
    }

    // 7. Accent color restraint & radius harmony (15 pts)
    const accLimit = expectations.maxAccentRatio + 0.02;
    const accentOk = pixels.highSatAccentRatio <= accLimit;
    const hueOk = pixels.distinctChromaticHues <= 2;
    const radiusOk = !dom.radiusClash;
    score +=
      (accentOk ? 7 : Math.max(0, Math.round(7 * (1 - Math.min(1, pixels.highSatAccentRatio - expectations.maxAccentRatio))))) +
      (hueOk ? 5 : 1) +
      (radiusOk ? 3 : 0);
    if (!accentOk || !hueOk) {
      violations.push({
        ruleId: 'chromatic_restraint',
        severity: pixels.distinctChromaticHues >= 4 ? 'critical' : 'warning',
        message: `Saturated accent covers ${(pixels.highSatAccentRatio * 100).toFixed(2)}% of first viewport (limit <= ${(accLimit * 100).toFixed(0)}%) across ${pixels.distinctChromaticHues} distinct hue buckets (limit <= 2).`,
        offendingSelectors: [],
        fixHint: 'Confine high-saturation accent color strictly to 1 primary focal/active signal; revert routine backgrounds and buttons to neutral monochrome.',
      });
    }
    if (!radiusOk) {
      violations.push({
        ruleId: 'radius_clash',
        severity: 'warning',
        message: 'Mixed sharp 0px wireframe boxes with oversized >=20px pill containers.',
        offendingSelectors: [],
        fixHint: 'Harmonize container (0–4px) and control (2–4px) border radii.',
      });
    }

    const criticalCount = violations.filter((v) => v.severity === 'critical').length;
    const passed = score >= 85 && criticalCount === 0;
    const nextAction = passed
      ? 'PASS'
      : input.attempt >= maxAttempts
        ? 'STOP_AND_REPORT'
        : 'REVISE_AND_RECHECK';

    return {
      passed,
      score,
      maxScore: 100,
      attempt: input.attempt,
      maxAttempts,
      nextAction,
      surfaceType: input.surfaceType,
      targetUrl: safeUrl,
      violations,
      metrics: {
        rootBgHex: dom.rootBgHex,
        visibleElements: dom.visibleElements,
        pageErrors: pageErrors.length,
        brokenImages: dom.brokenImages,
        horizontalOverflowPx: dom.horizontalOverflowPx,
        shadowViolations: dom.shadowViolations,
        gradientViolations: dom.gradientViolations,
        fontFamilyCount: dom.fontFamilyCount,
        fontFamiliesUsed: dom.fontFamiliesUsed,
        songtiFallbackCount: dom.songtiFallbackCount,
        h1ToBodyRatio: dom.h1ToBodyRatio,
        h1LineHeightRatio: dom.h1LineHeightRatio,
        whitespacePct: Number((pixels.canvasWhitespaceRatio * 100).toFixed(1)),
        accentPct: Number((pixels.highSatAccentRatio * 100).toFixed(2)),
        distinctChromaticHues: pixels.distinctChromaticHues,
        radiusClash: dom.radiusClash,
      },
      viewportPngBase64,
    };
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    proc.kill('SIGTERM');
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}
