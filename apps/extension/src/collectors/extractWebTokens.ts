export interface ExtractedPage {
  ok: true;
  title: string;
  finalUrl: string;
  looksLikeLogin: boolean;
  scrollHeight: number;
  viewportHeight: number;
  tokens: {
    fonts: { heading: string[]; body: string[] };
    typeScale?: { heading?: string; subheading?: string; body?: string };
    colors: { background: string[]; text: string[]; accent: string[] };
    borders?: string[];
    radii: string[];
    containerRadii?: string[];
    controlRadii?: string[];
    shadows: string[];
    maxWidth?: string;
  };
}

/**
 * Injected into the target page via chrome.scripting.executeScript({ func }).
 * Must stay fully self-contained: no imports, no references to outer scope,
 * because Chrome serializes the function source into the page.
 */
export function extractWebTokens(): ExtractedPage {
  const MAX_NODES = 2500;

  const parseRgb = (value: string): [number, number, number, number] | null => {
    const m = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
    if (!m) return null;
    let alpha = 1;
    if (m[4] !== undefined) {
      alpha = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    }
    return [parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), alpha];
  };

  const rgbToHex = (r: number, g: number, b: number): string =>
    `#${[r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

  const toHex = (value: string, minAlpha = 0.5, blendOn?: [number, number, number]): string | null => {
    const parsed = parseRgb(value);
    if (!parsed) return null;
    const [r, g, b, alpha] = parsed;
    if (alpha < minAlpha) return null;
    if (blendOn && alpha < 0.99) {
      return rgbToHex(
        r * alpha + blendOn[0] * (1 - alpha),
        g * alpha + blendOn[1] * (1 - alpha),
        b * alpha + blendOn[2] * (1 - alpha)
      );
    }
    return rgbToHex(r, g, b);
  };

  const saturation = (hex: string): number => {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max === min) return 0;
    const l = (max + min) / 2;
    const d = max - min;
    return l > 0.5 ? d / (2 - max - min) : d / (max + min);
  };

  const bump = (map: Map<string, number>, key: string | null | undefined, weight = 1) => {
    if (!key) return;
    map.set(key, (map.get(key) ?? 0) + weight);
  };

  const top = (map: Map<string, number>, n: number): string[] =>
    [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);

  const cleanFont = (family: string): string =>
    family
      .split(',')
      .map((f) => f.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean)
      .slice(0, 3)
      .join(', ');

  const isVisible = (el: Element, rect: DOMRect, style: CSSStyleDeclaration): boolean =>
    rect.width > 0 &&
    rect.height > 0 &&
    style.visibility !== 'hidden' &&
    style.display !== 'none' &&
    parseFloat(style.opacity || '1') > 0.1 &&
    el.getClientRects().length > 0;

  const isCookieBanner = (el: Element): boolean =>
    !!el.closest(
      '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], [aria-label*="cookie" i], [id*="onetrust" i], [class*="onetrust" i]'
    );

  const headingFonts = new Map<string, number>();
  const bodyFonts = new Map<string, number>();
  const headingScale = new Map<string, number>();
  const subheadingScale = new Map<string, number>();
  const bodyScale = new Map<string, number>();
  const bgColors = new Map<string, number>();
  const textColors = new Map<string, number>();
  const accentColors = new Map<string, number>();
  const borders = new Map<string, number>();
  const radii = new Map<string, number>();
  const containerRadii = new Map<string, number>();
  const controlRadii = new Map<string, number>();
  const shadows = new Map<string, number>();
  const containerWidths = new Map<string, number>();

  const rootBg = toHex(getComputedStyle(document.body).backgroundColor) ??
    toHex(getComputedStyle(document.documentElement).backgroundColor) ?? '#FFFFFF';
  const rootRgb: [number, number, number] = [
    parseInt(rootBg.slice(1, 3), 16),
    parseInt(rootBg.slice(3, 5), 16),
    parseInt(rootBg.slice(5, 7), 16),
  ];
  bump(bgColors, rootBg, 50);

  const formatTypeSpec = (style: CSSStyleDeclaration, sizePx: number): string => {
    const roundedSize = Math.round(sizePx);
    const weight = style.fontWeight || '400';
    const lhRaw = parseFloat(style.lineHeight);
    const lh = Number.isFinite(lhRaw) && sizePx > 0 ? (lhRaw / sizePx).toFixed(2) : 'normal';
    return `${roundedSize}px / ${weight} / lh ${lh}`;
  };

  const viewportArea = window.innerWidth * window.innerHeight;
  const nodes = Array.from(document.body.querySelectorAll('*')).slice(0, MAX_NODES);

  for (const el of nodes) {
    if (isCookieBanner(el)) continue;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (!isVisible(el, rect, style)) continue;

    const area = rect.width * rect.height;
    const tag = el.tagName.toLowerCase();
    const interactive =
      tag === 'button' ||
      tag === 'input' ||
      tag === 'select' ||
      tag === 'textarea' ||
      tag === 'a' ||
      el.getAttribute('role') === 'button';
    const hasOwnText = Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 1
    );

    const bg = toHex(style.backgroundColor, 0.04, rootRgb);
    if (bg) {
      const weight = Math.max(1, Math.round((area / viewportArea) * 20));
      bump(bgColors, bg, weight);
      if (saturation(bg) > 0.35 && (interactive || area < viewportArea * 0.2)) {
        bump(accentColors, bg, interactive ? 4 : 1);
      }
    }

    // Capture real rendered border hairlines (including subtle rgba borders composited onto rootBg).
    const bw = parseFloat(style.borderTopWidth) || parseFloat(style.borderBottomWidth) || parseFloat(style.borderLeftWidth);
    const bs =
      parseFloat(style.borderTopWidth) > 0
        ? style.borderTopStyle
        : parseFloat(style.borderBottomWidth) > 0
          ? style.borderBottomStyle
          : style.borderLeftStyle;
    const bcRaw =
      parseFloat(style.borderTopWidth) > 0
        ? style.borderTopColor
        : parseFloat(style.borderBottomWidth) > 0
          ? style.borderBottomColor
          : style.borderLeftColor;
    if (bw > 0 && bw <= 4 && bs && bs !== 'none' && area > 200) {
      const bHex = toHex(bcRaw, 0.05, rootRgb);
      if (bHex && bHex !== rootBg) {
        bump(borders, `${Math.round(bw * 10) / 10}px ${bs} ${bHex}`, area > 8000 ? 2 : 1);
      }
    }

    if (hasOwnText) {
      const textLen = (el.textContent ?? '').trim().length;
      const color = toHex(style.color, 0.2, rootRgb);
      bump(textColors, color, Math.min(20, Math.ceil(textLen / 40)));
      if (color && saturation(color) > 0.45 && tag === 'a') bump(accentColors, color, 2);

      const fontSize = parseFloat(style.fontSize);
      const family = cleanFont(style.fontFamily);
      const spec = formatTypeSpec(style, fontSize);
      if (tag === 'h1' || fontSize >= 32) {
        bump(headingFonts, family, tag === 'h1' ? 6 : 3);
        bump(headingScale, spec, tag === 'h1' ? 6 : 2);
      } else if (tag === 'h2' || tag === 'h3' || fontSize >= 20) {
        bump(headingFonts, family, 3);
        bump(subheadingScale, spec, 3);
      } else if ((tag === 'p' || tag === 'li' || tag === 'span' || tag === 'div') && fontSize >= 12 && fontSize <= 20) {
        const w = Math.min(10, Math.ceil(textLen / 60));
        bump(bodyFonts, family, w);
        bump(bodyScale, spec, w);
      }
    }

    const radius = style.borderTopLeftRadius;
    if (radius && area > 400) {
      if (radius !== '0px') bump(radii, radius);
      const hasSurface = Boolean(bg && bg !== rootBg) || bw > 0;
      if (interactive && hasSurface && area < viewportArea * 0.12) {
        bump(controlRadii, radius, 2);
      } else if (!interactive && hasSurface && area >= 10_000) {
        bump(containerRadii, radius, 2);
      }
    }

    if (style.boxShadow && style.boxShadow !== 'none' && area > 400) {
      bump(shadows, style.boxShadow.replace(/\s+/g, ' ').slice(0, 160));
    }

    const maxW = style.maxWidth;
    if (maxW && maxW !== 'none' && maxW.endsWith('px') && parseFloat(maxW) >= 640 && rect.width > window.innerWidth * 0.4) {
      bump(containerWidths, maxW, 1);
    }
  }

  const bodyFallback = cleanFont(getComputedStyle(document.body).fontFamily);
  const bodyFontList = top(bodyFonts, 3);
  const passwordInput = document.querySelector('input[type="password"]');
  const loginPath = /(login|signin|sign-in|auth|account\/login|passport)/i.test(location.pathname + location.hostname);
  const textAmount = (document.body.innerText || '').trim().length;

  const topHeadingScale = top(headingScale, 1)[0];
  const topSubheadingScale = top(subheadingScale, 1)[0];
  const topBodyScale = top(bodyScale, 1)[0];
  const typeScale =
    topHeadingScale || topSubheadingScale || topBodyScale
      ? {
          ...(topHeadingScale ? { heading: topHeadingScale } : {}),
          ...(topSubheadingScale ? { subheading: topSubheadingScale } : {}),
          ...(topBodyScale ? { body: topBodyScale } : {}),
        }
      : undefined;
  const borderList = top(borders, 4);
  const containerRadiusList = top(containerRadii, 3);
  const controlRadiusList = top(controlRadii, 3);

  return {
    ok: true,
    title: document.title || location.hostname,
    finalUrl: location.href,
    looksLikeLogin: Boolean(passwordInput) && (loginPath || textAmount < 1500),
    scrollHeight: document.documentElement.scrollHeight,
    viewportHeight: window.innerHeight,
    tokens: {
      fonts: {
        heading: top(headingFonts, 3),
        body: bodyFontList.length > 0 ? bodyFontList : [bodyFallback],
      },
      ...(typeScale ? { typeScale } : {}),
      colors: {
        background: top(bgColors, 5),
        text: top(textColors, 4),
        accent: top(accentColors, 4),
      },
      ...(borderList.length > 0 ? { borders: borderList } : {}),
      radii: top(radii, 4),
      ...(containerRadiusList.length > 0 ? { containerRadii: containerRadiusList } : {}),
      ...(controlRadiusList.length > 0 ? { controlRadii: controlRadiusList } : {}),
      shadows: top(shadows, 3),
      maxWidth: top(containerWidths, 1)[0],
    },
  };
}

export interface PageContentState {
  /** Visible text characters, whitespace excluded. */
  textLength: number;
  /** Loaded images, videos, canvases or large SVGs inside the first viewport. */
  mediaCount: number;
  /** Visible images in or near the first viewport that are still downloading/decoding. */
  pendingImages: number;
  /** True when document.fonts has finished loading. */
  fontsLoaded: boolean;
  /** A visible spinner, progress bar, full-screen preloader or aria-busy region. */
  busy: boolean;
  /** Changes while the page is still rendering. */
  signature: string;
}

/** Injected helper: waits until a client-rendered or creative site finishes loading images, fonts & preloaders. */
export function readPageContentState(): PageContentState {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const isShown = (el: Element, minW: number, minH: number, maxTop = vh) => {
    const r = el.getBoundingClientRect();
    if (r.width < minW || r.height < minH || r.bottom <= 0 || r.top >= maxTop || r.right <= 0 || r.left >= vw) {
      return false;
    }
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && parseFloat(style.opacity || '1') > 0.05;
  };

  let mediaCount = 0;
  let pendingImages = 0;
  for (const el of Array.from(document.querySelectorAll('img, video, canvas, svg')).slice(0, 500)) {
    if (el instanceof HTMLImageElement) {
      const r = el.getBoundingClientRect();
      const nearViewport = r.bottom > -100 && r.top < vh * 1.4 && r.right > -100 && r.left < vw * 1.2;
      if (nearViewport && el.loading === 'lazy') {
        el.loading = 'eager';
      }
      const hasSrc = Boolean(el.currentSrc || el.getAttribute('src') || el.getAttribute('srcset'));
      if (nearViewport && hasSrc && (!el.complete || el.naturalWidth === 0)) {
        const style = getComputedStyle(el);
        if (style.display !== 'none' && style.visibility !== 'hidden') {
          pendingImages++;
        }
        continue;
      }
      if (!(el.complete && el.naturalWidth > 0)) continue;
    }
    const isSvg = el.tagName.toLowerCase() === 'svg';
    if (isShown(el, isSvg ? 120 : 60, isSvg ? 120 : 60)) mediaCount++;
  }

  const busy = Array.from(
    document.querySelectorAll(
      '[aria-busy="true"], [role="progressbar"], [class*="spinner" i], [class*="loader" i], [id*="preloader" i], [class*="preloader" i]'
    )
  )
    .slice(0, 60)
    .some((el) => isShown(el, 4, 4));

  const fontsLoaded = !document.fonts || document.fonts.status === 'loaded';
  const text = (document.body?.innerText ?? '').replace(/\s+/g, '');
  const elements = document.getElementsByTagName('*').length;
  return {
    textLength: text.length,
    mediaCount,
    pendingImages,
    fontsLoaded,
    busy,
    signature: `${elements}:${text.length}:${mediaCount}:${pendingImages}:${fontsLoaded ? 1 : 0}`,
  };
}

/** Injected before taking a viewport screenshot: promotes lazy images in view and waits for decode (up to 2.5s). */
export async function waitForViewportImages(): Promise<void> {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const decoders: Promise<unknown>[] = [];

  for (const img of Array.from(document.querySelectorAll<HTMLImageElement>('img')).slice(0, 300)) {
    const r = img.getBoundingClientRect();
    const inView = r.bottom > -80 && r.top < vh + 120 && r.right > -80 && r.left < vw + 80;
    if (!inView) continue;
    if (img.loading === 'lazy') img.loading = 'eager';
    if (!img.complete) {
      decoders.push(
        new Promise<void>((resolve) => {
          img.addEventListener('load', () => resolve(), { once: true });
          img.addEventListener('error', () => resolve(), { once: true });
        })
      );
    } else if (typeof img.decode === 'function' && img.naturalWidth > 0) {
      decoders.push(img.decode().catch(() => undefined));
    }
  }

  if (document.fonts && document.fonts.status !== 'loaded') {
    decoders.push(document.fonts.ready.catch(() => undefined));
  }
  if (decoders.length === 0) return;

  await Promise.race([
    Promise.all(decoders),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
}

/** Injected helper: scroll to an absolute offset and report where the page actually landed. */
export function scrollPageTo(y: number): number {
  window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior });
  return window.scrollY;
}
