export interface ExtractedPage {
  ok: true;
  title: string;
  finalUrl: string;
  looksLikeLogin: boolean;
  scrollHeight: number;
  viewportHeight: number;
  tokens: {
    fonts: { heading: string[]; body: string[] };
    colors: { background: string[]; text: string[]; accent: string[] };
    radii: string[];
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

  const toHex = (value: string): string | null => {
    const m = value.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i);
    if (!m) return null;
    let alpha = 1;
    if (m[4] !== undefined) {
      alpha = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    }
    if (alpha < 0.5) return null;
    const hex = [m[1], m[2], m[3]]
      .map((n) => Math.max(0, Math.min(255, Math.round(parseFloat(n)))).toString(16).padStart(2, '0'))
      .join('');
    return `#${hex.toUpperCase()}`;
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

  const headingFonts = new Map<string, number>();
  const bodyFonts = new Map<string, number>();
  const bgColors = new Map<string, number>();
  const textColors = new Map<string, number>();
  const accentColors = new Map<string, number>();
  const radii = new Map<string, number>();
  const shadows = new Map<string, number>();
  const containerWidths = new Map<string, number>();

  const rootBg = toHex(getComputedStyle(document.body).backgroundColor) ??
    toHex(getComputedStyle(document.documentElement).backgroundColor) ?? '#FFFFFF';
  bump(bgColors, rootBg, 50);

  const viewportArea = window.innerWidth * window.innerHeight;
  const nodes = Array.from(document.body.querySelectorAll('*')).slice(0, MAX_NODES);

  for (const el of nodes) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (!isVisible(el, rect, style)) continue;

    const area = rect.width * rect.height;
    const tag = el.tagName.toLowerCase();
    const hasOwnText = Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 1
    );

    const bg = toHex(style.backgroundColor);
    if (bg) {
      const weight = Math.max(1, Math.round((area / viewportArea) * 20));
      bump(bgColors, bg, weight);
      const interactive = tag === 'button' || tag === 'a' || el.getAttribute('role') === 'button';
      if (saturation(bg) > 0.35 && (interactive || area < viewportArea * 0.2)) {
        bump(accentColors, bg, interactive ? 4 : 1);
      }
    }

    if (hasOwnText) {
      const textLen = (el.textContent ?? '').trim().length;
      const color = toHex(style.color);
      bump(textColors, color, Math.min(20, Math.ceil(textLen / 40)));
      if (color && saturation(color) > 0.45 && tag === 'a') bump(accentColors, color, 2);

      const fontSize = parseFloat(style.fontSize);
      const family = cleanFont(style.fontFamily);
      if (/^h[1-3]$/.test(tag) || fontSize >= 28) {
        bump(headingFonts, family, /^h[1-3]$/.test(tag) ? 5 : 2);
      } else if (tag === 'p' || tag === 'li' || tag === 'span' || tag === 'div') {
        bump(bodyFonts, family, Math.min(10, Math.ceil(textLen / 60)));
      }
    }

    const radius = style.borderTopLeftRadius;
    if (radius && radius !== '0px' && area > 400) bump(radii, radius);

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
      colors: {
        background: top(bgColors, 5),
        text: top(textColors, 4),
        accent: top(accentColors, 4),
      },
      radii: top(radii, 4),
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
  /** A visible spinner, progress bar or aria-busy region. */
  busy: boolean;
  /** Changes while the page is still rendering. */
  signature: string;
}

/** Injected helper: a cheap snapshot used to wait until a client-rendered page shows real content. */
export function readPageContentState(): PageContentState {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const visible = (el: Element, minW: number, minH: number) => {
    const r = el.getBoundingClientRect();
    return r.width >= minW && r.height >= minH && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
  };
  let mediaCount = 0;
  for (const el of Array.from(document.querySelectorAll('img, video, canvas, svg')).slice(0, 400)) {
    if (el instanceof HTMLImageElement && !(el.complete && el.naturalWidth > 0)) continue;
    const isSvg = el.tagName.toLowerCase() === 'svg';
    if (visible(el, isSvg ? 160 : 120, isSvg ? 160 : 80)) mediaCount++;
  }
  const busy = Array.from(
    document.querySelectorAll('[aria-busy="true"], [role="progressbar"], [class*="spinner" i], [class*="loader" i]')
  )
    .slice(0, 50)
    .some((el) => visible(el, 4, 4));
  const text = (document.body?.innerText ?? '').replace(/\s+/g, '');
  const elements = document.getElementsByTagName('*').length;
  return { textLength: text.length, mediaCount, busy, signature: `${elements}:${text.length}:${mediaCount}` };
}

/** Injected helper: scroll to an absolute offset and report where the page actually landed. */
export function scrollPageTo(y: number): number {
  window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior });
  return window.scrollY;
}
