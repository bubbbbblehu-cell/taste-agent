import { detectSocialPlatform, extractUrls, HttpUrlSchema } from '@taste-agent/core';
import type { ViewportRect } from './types';

const MIN_SIZE = 40;

/** The part of the element's box that is on screen, or null when it is not visible enough. */
export function visibleRect(el: Element): ViewportRect | null {
  const r = el.getBoundingClientRect();
  if (r.width < MIN_SIZE || r.height < MIN_SIZE) return null;
  const x = Math.max(0, r.left);
  const y = Math.max(0, r.top);
  const right = Math.min(window.innerWidth, r.right);
  const bottom = Math.min(window.innerHeight, r.bottom);
  if (right - x < MIN_SIZE || bottom - y < MIN_SIZE) return null;
  return { x, y, width: right - x, height: bottom - y };
}

export function isOnScreen(el: Element): boolean {
  return visibleRect(el) !== null;
}

export function isShown(el: Element | null): boolean {
  if (!el) return false;
  const style = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return style.display !== 'none' && style.visibility !== 'hidden' && r.width > 0 && r.height > 0;
}

export function cleanText(value: string | null | undefined, max = 2000): string | undefined {
  const text = value?.replace(/\s+\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  return text ? text.slice(0, max) : undefined;
}

export function titleFrom(text: string | undefined, fallback: string): string {
  const firstLine = text?.split('\n').find((line) => line.trim())?.trim();
  if (!firstLine) return fallback;
  return firstLine.length > 80 ? `${firstLine.slice(0, 80)}…` : firstLine;
}

export function imageSrc(img: HTMLImageElement | null | undefined): string | undefined {
  const src = img?.currentSrc || img?.src;
  return src && !src.startsWith('data:image/gif') ? src : undefined;
}


export function renderedExternalUrls(text?: string, links?: Iterable<HTMLAnchorElement>): string[] {
  const urls = [...(links ? [...links].map((link) => link.href) : []), ...extractUrls(text ?? '')];
  return [...new Set(urls.filter((url) => HttpUrlSchema.safeParse(url).success && !detectSocialPlatform(url)))].slice(0, 15);
}
