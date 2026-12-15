import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

async function resolveChromeBinary() {
  for (const candidate of DEFAULT_CHROME_CANDIDATES) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  throw new Error(
    '找不到 Chrome 可执行文件。请安装 Google Chrome 或通过环境变量 CHROME_PATH 指定路径。'
  );
}

class CdpConnection {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`));
        else entry.resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    });

    ws.addEventListener('close', () => {
      for (const { reject, method } of this.pending.values()) {
        reject(new Error(`CDP connection closed while waiting for ${method}`));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify(payload));
    });
  }

  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

export class ChromeAuditor {
  constructor() {
    this.proc = null;
    this.cdp = null;
    this.userDataDir = null;
  }

  async start() {
    const binary = await resolveChromeBinary();
    this.userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tastebench-chrome-'));

    const args = [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${this.userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-extensions',
      '--disable-sync',
      '--hide-scrollbars',
      '--mute-audio',
      '--window-size=1440,900',
      'about:blank',
    ];

    this.proc = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });

    const wsUrl = await new Promise((resolve, reject) => {
      let stderrBuf = '';
      const timeout = setTimeout(() => {
        reject(new Error(`启动无头 Chrome 超时（15s）。stderr:\n${stderrBuf.slice(-800)}`));
      }, 15_000);

      this.proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf-8');
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });

      this.proc.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Chrome 提前退出 (code=${code})。stderr:\n${stderrBuf.slice(-800)}`));
      });
    });

    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', (err) => reject(new Error(`CDP WebSocket error: ${err.message || err}`)), {
        once: true,
      });
    });
    this.cdp = new CdpConnection(ws);
  }

  async stop() {
    if (this.cdp) {
      this.cdp.close();
      this.cdp = null;
    }
    if (this.proc) {
      this.proc.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            this.proc?.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 3000);
        this.proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
      this.proc = null;
    }
    if (this.userDataDir) {
      await fs.rm(this.userDataDir, { recursive: true, force: true }).catch(() => {});
      this.userDataDir = null;
    }
  }

  /**
   * Renders an HTML file at 1440x900, saves viewport & full screenshots,
   * and returns deterministic DOM + pixel metrics + transparent compliance score.
   */
  async auditPage({
    htmlPath,
    viewportPngPath,
    fullPngPath,
    archetype = 'showcase',
    expectations = {},
  }) {
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });

    const pageErrors = [];
    const consoleErrors = [];
    let loadResolve = null;
    const loadPromise = new Promise((resolve) => {
      loadResolve = resolve;
    });

    const off = this.cdp.onEvent((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === 'Page.loadEventFired') {
        loadResolve?.();
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const desc = msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'JS error';
        pageErrors.push(String(desc).slice(0, 240));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (text) consoleErrors.push(text.slice(0, 240));
      }
    });

    try {
      await this.cdp.send('Page.enable', {}, sessionId);
      await this.cdp.send('Runtime.enable', {}, sessionId);
      await this.cdp.send(
        'Emulation.setDeviceMetricsOverride',
        { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
        sessionId
      );

      const url = pathToFileURL(path.resolve(htmlPath)).href;
      await this.cdp.send('Page.navigate', { url }, sessionId);

      // Wait for load event (max 10s) + fonts + short layout settle
      await Promise.race([loadPromise, new Promise((r) => setTimeout(r, 10_000))]);
      await this.cdp.send(
        'Runtime.evaluate',
        {
          expression: `Promise.race([document.fonts?.ready ?? Promise.resolve(), new Promise(r => setTimeout(r, 1500))]).then(() => new Promise(r => setTimeout(r, 350)))`,
          awaitPromise: true,
        },
        sessionId
      );

      // 1. Live DOM & Computed-Style Audit
      const domEval = await this.cdp.send(
        'Runtime.evaluate',
        {
          expression: `(${inPageDomAudit.toString()})()`,
          returnByValue: true,
        },
        sessionId
      );
      const domMetrics = domEval.result?.value ?? { error: 'DOM audit failed' };

      // 2. Capture exact 1440x900 viewport PNG
      const vpShot = await this.cdp.send(
        'Page.captureScreenshot',
        { format: 'png', clip: { x: 0, y: 0, width: 1440, height: 900, scale: 1 } },
        sessionId
      );
      await fs.writeFile(viewportPngPath, Buffer.from(vpShot.data, 'base64'));

      // 3. Capture full-page PNG (capped at 4000px height)
      const fullHeight = Math.min(4000, Math.max(900, domMetrics.documentHeight || 900));
      const fullShot = await this.cdp.send(
        'Page.captureScreenshot',
        {
          format: 'png',
          captureBeyondViewport: true,
          clip: { x: 0, y: 0, width: 1440, height: fullHeight, scale: 1 },
        },
        sessionId
      );
      await fs.writeFile(fullPngPath, Buffer.from(fullShot.data, 'base64'));

      // 4. Exact Pixel Audit on viewport screenshot using Chrome's own Canvas
      const canvasHexes = expectations.canvasHexes?.length
        ? expectations.canvasHexes
        : domMetrics.rootBgHex
          ? [domMetrics.rootBgHex]
          : ['#FFFFFF', '#F6F5F2'];

      const pxEval = await this.cdp.send(
        'Runtime.evaluate',
        {
          expression: `(${inPagePixelAudit.toString()})(${JSON.stringify(vpShot.data)}, ${JSON.stringify(canvasHexes)}, ${JSON.stringify(domMetrics.rootBgHex || '#FFFFFF')})`,
          awaitPromise: true,
          returnByValue: true,
        },
        sessionId
      );
      const pixelMetrics = pxEval.result?.value ?? { error: 'Pixel audit failed' };

      const scoring = scoreAudit({
        archetype,
        expectations,
        dom: domMetrics,
        pixels: pixelMetrics,
        pageErrors,
      });

      return {
        archetype,
        pageErrors,
        consoleErrors,
        dom: domMetrics,
        pixels: pixelMetrics,
        score: scoring.total,
        maxScore: scoring.max,
        checks: scoring.checks,
      };
    } finally {
      off();
      await this.cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  }
}

/**
 * Executed inside the rendered page in headless Chrome.
 */
function inPageDomAudit() {
  const toHex = (rgbStr) => {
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

  const bodyStyle = getComputedStyle(document.body);
  const htmlStyle = getComputedStyle(document.documentElement);
  const rootBgHex = toHex(bodyStyle.backgroundColor) || toHex(htmlStyle.backgroundColor) || '#FFFFFF';

  const loadedWebfonts = new Set();
  if (document.fonts) {
    for (const f of document.fonts) {
      if (f.status === 'loaded') {
        loadedWebfonts.add(f.family.replace(/^['"]|['"]$/g, '').toLowerCase());
      }
    }
  }

  const allEls = [...document.querySelectorAll('body *')];
  let visibleElements = 0;
  let shadowViolations = 0;
  let gradientViolations = 0;
  let brokenImages = 0;
  const shadowSamples = [];
  const gradientSamples = [];
  const primaryFonts = new Set();
  let songtiFallbackCount = 0;
  let maxRadiusPx = 0;
  let hasSharpBox = false;
  let hasOversizedPillContainer = false;
  let largestHeading = null;
  const bodyFontSize = parseFloat(bodyStyle.fontSize) || 16;

  const isSongtiRisk = (familyStr) => {
    const parts = familyStr
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
    if (!parts.length) return false;
    const first = parts[0].toLowerCase();
    // Explicit Songti / SimSun
    if (/songti|stsong|simsun|nsimsun|pmingliu|mingliu/.test(first)) return true;
    // Serif webfont declared first, NOT loaded, and falls back to generic serif or Songti (not sans-serif)
    const isDeclaredSerif = /serif|garamond|newsreader|georgia|times|playfair|source han serif|noto serif/.test(first);
    if (isDeclaredSerif && !loadedWebfonts.has(first)) {
      const hasSansFallbackBeforeSerif = parts.some((p) => {
        const lp = p.toLowerCase();
        return /pingfang|yahei|sans-serif|system-ui|inter|helvetica|arial/.test(lp);
      });
      const hasGenericSerif = parts.some((p) => p.toLowerCase() === 'serif');
      if (hasGenericSerif && !hasSansFallbackBeforeSerif) return true;
    }
    return false;
  };

  for (const el of allEls) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'meta' || tag === 'link') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
    visibleElements++;

    if (tag === 'img' && el.complete && el.naturalWidth === 0) {
      brokenImages++;
    }

    if (st.boxShadow && st.boxShadow !== 'none') {
      // Ignore zero-blur/zero-spread/zero-offset invisible shadows
      if (!/0px 0px 0px 0px/.test(st.boxShadow)) {
        shadowViolations++;
        if (shadowSamples.length < 4) shadowSamples.push(`${tag}.${el.className || ''}: ${st.boxShadow.slice(0, 80)}`);
      }
    }

    if (st.backgroundImage && /gradient\(/i.test(st.backgroundImage)) {
      gradientViolations++;
      if (gradientSamples.length < 4) gradientSamples.push(`${tag}: ${st.backgroundImage.slice(0, 80)}`);
    }

    // Check font families on elements with direct text
    const normalizeFontFamily = (raw) => {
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
    const hasDirectText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 0);
    if (hasDirectText) {
      const firstFont = normalizeFontFamily(st.fontFamily.split(',')[0]);
      if (firstFont) primaryFonts.add(firstFont);
      if (isSongtiRisk(st.fontFamily)) songtiFallbackCount++;

      const fs = parseFloat(st.fontSize) || 0;
      const lhRaw = st.lineHeight === 'normal' ? fs * 1.2 : parseFloat(st.lineHeight) || fs * 1.2;
      if (tag === 'h1' || (fs >= 24 && (!largestHeading || fs > largestHeading.fontSize))) {
        if (tag === 'h1' || !largestHeading || largestHeading.tag !== 'h1') {
          largestHeading = {
            tag,
            fontSize: Number(fs.toFixed(1)),
            lineHeightRatio: Number((lhRaw / Math.max(1, fs)).toFixed(2)),
            fontFamily: st.fontFamily,
          };
        }
      }
    }

    // Border radius harmony check on visible box containers
    const hasBoxChrome =
      (st.borderWidth && parseFloat(st.borderWidth) > 0 && st.borderStyle !== 'none') ||
      (toHex(st.backgroundColor) && toHex(st.backgroundColor) !== rootBgHex);
    if (hasBoxChrome && rect.width >= 48 && rect.height >= 24) {
      const r = parseFloat(st.borderRadius) || 0;
      if (r > maxRadiusPx) maxRadiusPx = r;
      if (r <= 1 && rect.width >= 120 && rect.height >= 60) hasSharpBox = true;
      if (r >= 20 && rect.height >= 44 && rect.width >= 120) hasOversizedPillContainer = true;
    }
  }

  const h1FontSize = largestHeading?.fontSize ?? bodyFontSize;
  const h1ToBodyRatio = Number((h1FontSize / Math.max(1, bodyFontSize)).toFixed(2));
  const h1LineHeightRatio = largestHeading?.lineHeightRatio ?? 1.2;

  return {
    rootBgHex,
    documentHeight: document.documentElement.scrollHeight,
    horizontalOverflowPx: Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth)),
    visibleElements,
    brokenImages,
    shadowViolations,
    shadowSamples,
    gradientViolations,
    gradientSamples,
    fontFamiliesUsed: [...primaryFonts].slice(0, 8),
    fontFamilyCount: primaryFonts.size,
    loadedWebfontCount: loadedWebfonts.size,
    songtiFallbackCount,
    bodyFontSize: Number(bodyFontSize.toFixed(1)),
    h1FontSize,
    h1ToBodyRatio,
    h1LineHeightRatio,
    maxContainerRadiusPx: Math.round(maxRadiusPx),
    radiusClash: hasSharpBox && hasOversizedPillContainer,
  };
}

/**
 * Executed inside Chrome to analyze actual rendered first-viewport pixels (zero native PNG deps).
 */
async function inPagePixelAudit(pngBase64, canvasHexes, rootBgHex) {
  const parseHex = (h) => {
    const clean = String(h || '#FFFFFF').replace('#', '');
    if (clean.length !== 6) return [255, 255, 255];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  };

  // Match strictly against the page's actual root canvas background color
  // (tight tolerance <= 8 per channel so tinted cards or off-white panels aren't miscounted as open whitespace)
  const targetCanvasRgbs = [parseHex(rootBgHex || (canvasHexes && canvasHexes[0]) || '#FFFFFF')];

  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = `data:image/png;base64,${pngBase64}`;
  });

  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);

  // Sample every 2nd pixel in X and Y (324,000 samples for 1440x900)
  let sampled = 0;
  let canvasPixels = 0;
  let highSatPixels = 0;
  let accR = 0;
  let accG = 0;
  let accB = 0;
  const hueBuckets = new Array(12).fill(0);

  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      sampled++;

      // Check match against root canvas background color (tolerance <= 8 per channel)
      let isCanvas = false;
      for (let i = 0; i < targetCanvasRgbs.length; i++) {
        const [cr, cg, cb] = targetCanvasRgbs[i];
        if (Math.abs(r - cr) <= 8 && Math.abs(g - cg) <= 8 && Math.abs(b - cb) <= 8) {
          isCanvas = true;
          break;
        }
      }
      if (isCanvas) canvasPixels++;

      // HSV saturation & hue check for high-saturation chromatic accents
      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const max = Math.max(rn, gn, bn);
      const min = Math.min(rn, gn, bn);
      const delta = max - min;
      const sat = max === 0 ? 0 : delta / max;

      if (sat >= 0.5 && max >= 0.35) {
        highSatPixels++;
        accR += r;
        accG += g;
        accB += b;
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

  const distinctChromaticHues = hueBuckets.filter((cnt) => cnt / Math.max(1, sampled) >= 0.0025).length;
  const dominantAccentHex =
    highSatPixels > 20
      ? '#' +
        [accR / highSatPixels, accG / highSatPixels, accB / highSatPixels]
          .map((v) => Math.round(v).toString(16).padStart(2, '0'))
          .join('')
          .toUpperCase()
      : null;

  return {
    sampledPixels: sampled,
    canvasWhitespaceRatio: Number((canvasPixels / Math.max(1, sampled)).toFixed(4)),
    highSatAccentRatio: Number((highSatPixels / Math.max(1, sampled)).toFixed(4)),
    distinctChromaticHues,
    dominantAccentHex,
  };
}

/**
 * Computes a transparent, 100-point deterministic compliance score.
 */
export function scoreAudit({ archetype, expectations = {}, dom, pixels, pageErrors = [] }) {
  const checks = [];
  const add = (id, label, points, max, pass, detail) => {
    checks.push({ id, label, points, max, pass, detail });
  };

  // 1. Render integrity (10 pts)
  const renderOk = pageErrors.length === 0 && dom.brokenImages === 0 && dom.horizontalOverflowPx <= 4 && dom.visibleElements >= 10;
  add(
    'render_integrity',
    '渲染完整性（无 JS 报错 / 断图 / 横向溢出）',
    renderOk ? 10 : Math.max(0, 10 - pageErrors.length * 4 - dom.brokenImages * 3 - (dom.horizontalOverflowPx > 4 ? 4 : 0)),
    10,
    renderOk,
    `jsErrors=${pageErrors.length}, brokenImgs=${dom.brokenImages}, overflow=${dom.horizontalOverflowPx}px`
  );

  // 2. Zero box-shadow discipline (15 pts)
  const shadowPass = dom.shadowViolations === 0;
  add(
    'zero_shadow',
    '零投影扁平纪律（box-shadow: none）',
    shadowPass ? 15 : Math.max(0, 15 - Math.min(15, dom.shadowViolations * 5)),
    15,
    shadowPass,
    `shadowViolations=${dom.shadowViolations}`
  );

  // 3. Zero chromatic gradients (15 pts)
  const gradPass = dom.gradientViolations === 0;
  add(
    'zero_gradient',
    '无渐变背景（平铺纯色画布）',
    gradPass ? 15 : Math.max(0, 15 - Math.min(15, dom.gradientViolations * 5)),
    15,
    gradPass,
    `gradientViolations=${dom.gradientViolations}`
  );

  // 4. Font discipline & zero Songti fallback (15 pts)
  const fontCountOk = dom.fontFamilyCount <= 2;
  const noSongti = dom.songtiFallbackCount === 0;
  const fontPts = (fontCountOk ? 8 : Math.max(0, 8 - (dom.fontFamilyCount - 2) * 3)) + (noSongti ? 7 : 0);
  add(
    'font_safety',
    '字体克制与无土味宋体回退',
    fontPts,
    15,
    fontCountOk && noSongti,
    `families=${dom.fontFamilyCount} (${dom.fontFamiliesUsed.join(', ')}), songtiRisk=${dom.songtiFallbackCount}`
  );

  // 5. Archetype-aware typography scale & line-height (15 pts)
  const ratio = dom.h1ToBodyRatio;
  const lhOk = dom.h1LineHeightRatio <= 1.35;
  let ratioOk = false;
  let targetRange = '';
  if (archetype === 'showcase') {
    ratioOk = ratio >= 2.2 && ratio <= 5.5;
    targetRange = '2.2–5.5x';
  } else if (archetype === 'editorial') {
    ratioOk = ratio >= 1.8 && ratio <= 4.2;
    targetRange = '1.8–4.2x';
  } else {
    // product_app should compress H1 rather than exploding into giant hero text
    ratioOk = ratio >= 1.3 && ratio <= 2.4;
    targetRange = '1.3–2.4x';
  }
  const typePts = (ratioOk ? 9 : 3) + (lhOk ? 6 : 2);
  add(
    'type_scale',
    `字阶比例与行高适配 (${archetype})`,
    typePts,
    15,
    ratioOk && lhOk,
    `H1/body=${ratio}x (target ${targetRange}), H1 lh=${dom.h1LineHeightRatio}`
  );

  // 6. Archetype-aware first-viewport whitespace ratio (15 pts)
  const ws = pixels.canvasWhitespaceRatio ?? 0;
  const minWs =
    archetype === 'showcase'
      ? expectations.minShowcaseWhitespace ?? 0.55
      : archetype === 'editorial'
        ? 0.48
        : 0.35;
  const wsPass = ws >= minWs;
  const wsPts = wsPass ? 15 : Math.max(0, Math.round(15 * (ws / Math.max(0.1, minWs))));
  add(
    'whitespace_ratio',
    `首屏画布留白率 (${archetype})`,
    wsPts,
    15,
    wsPass,
    `${(ws * 100).toFixed(1)}% (target >= ${(minWs * 100).toFixed(0)}%)`
  );

  // 7. Chromatic restraint: accent pixel budget + single-hue discipline + radius harmony (15 pts)
  const maxAccent = expectations.maxAccentRatio ?? 0.08;
  const accRatio = pixels.highSatAccentRatio ?? 0;
  const accentOk = accRatio <= maxAccent + 0.02; // allow 2% visual buffer for hero object
  const hueOk = (pixels.distinctChromaticHues ?? 0) <= 2;
  const radiusOk = !dom.radiusClash;
  const chromaPts = (accentOk ? 7 : Math.max(0, Math.round(7 * (1 - Math.min(1, accRatio - maxAccent))))) + (hueOk ? 5 : 1) + (radiusOk ? 3 : 0);
  add(
    'chromatic_and_radius',
    '单点强调色克制与圆角统一',
    chromaPts,
    15,
    accentOk && hueOk && radiusOk,
    `accent=${(accRatio * 100).toFixed(2)}% (limit <=${((maxAccent + 0.02) * 100).toFixed(0)}%), hues=${pixels.distinctChromaticHues}, radiusClash=${dom.radiusClash}`
  );

  const total = checks.reduce((s, c) => s + c.points, 0);
  const max = checks.reduce((s, c) => s + c.max, 0);
  return { total, max, checks };
}
