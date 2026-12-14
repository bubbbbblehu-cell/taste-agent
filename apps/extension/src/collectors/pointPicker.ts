import type { PointStyles } from '@taste-agent/core';

export interface PickedPayload {
  type: 'point:picked';
  cancelled?: boolean;
  mode?: 'element' | 'region';
  url: string;
  pageTitle: string;
  selector?: string;
  tagName?: string;
  textSnippet?: string;
  styles?: PointStyles;
  rect?: { x: number; y: number; width: number; height: number };
  viewport: { x: number; y: number; width: number; height: number };
}

/**
 * Self-contained on-demand picker injected via `chrome.scripting.executeScript`
 * ONLY when the user explicitly clicks "指向屏幕选区" in the Side Panel.
 * Uses Shadow DOM so page styles never leak in, and destroys itself immediately
 * on selection, Esc, tab switch, or cancellation.
 */
export function startPointPicker(): void {
  const HOST_ID = '__taste_agent_point_host__';
  const CLEANUP_KEY = '__tasteAgentStopPointPicker';
  const win = window as unknown as Record<string, (() => void) | undefined>;
  win[CLEANUP_KEY]?.();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;pointer-events:none;margin:0;padding:0;border:0;';
  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    .banner {
      position: fixed;
      top: 14px;
      left: 50%;
      transform: translateX(-50%);
      background: #1A1A1A;
      color: #FFFFFF;
      border: 1px solid #1A1A1A;
      font: 500 12px/1.4 ui-sans-serif, system-ui, "PingFang SC", "Microsoft YaHei", sans-serif;
      padding: 7px 14px;
      border-radius: 3px;
      box-shadow: none;
      pointer-events: none;
      white-space: nowrap;
      letter-spacing: 0.01em;
    }
    .box {
      position: fixed;
      border: 1px solid #E62516;
      background: rgba(230, 37, 22, 0.08);
      border-radius: 0px;
      box-shadow: none;
      pointer-events: none;
      box-sizing: border-box;
      display: none;
    }
    .tag {
      position: fixed;
      background: #1A1A1A;
      color: #FFFFFF;
      border: 1px solid #1A1A1A;
      font: 500 11px/1.3 ui-sans-serif, system-ui, "PingFang SC", sans-serif;
      padding: 2px 6px;
      border-radius: 2px;
      box-shadow: none;
      pointer-events: none;
      white-space: nowrap;
      display: none;
    }
  `;
  const banner = document.createElement('div');
  banner.className = 'banner';
  banner.textContent = 'Taste Agent 指向模式 · 单击选元素 / 拖拽框选区域 · Esc 取消';
  const box = document.createElement('div');
  box.className = 'box';
  const tag = document.createElement('div');
  tag.className = 'tag';
  shadow.append(style, banner, box, tag);
  document.documentElement.appendChild(host);

  const prevCursor = document.documentElement.style.cursor;
  document.documentElement.style.cursor = 'crosshair';

  let hovered: Element | null = null;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let moved = false;
  let finished = false;

  const toHex = (value: string): string | undefined => {
    const match = value.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i);
    if (!match) return undefined;
    const alpha = match[4] !== undefined ? Number(match[4]) : 1;
    if (alpha === 0) return undefined;
    const hex = [match[1], match[2], match[3]]
      .map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    return `#${hex}`;
  };

  const describeSelector = (el: Element): string => {
    const name = el.tagName.toLowerCase();
    const id = el.id ? `#${el.id.slice(0, 40)}` : '';
    const classes =
      typeof (el as HTMLElement).className === 'string'
        ? (el as HTMLElement).className
            .trim()
            .split(/\s+/)
            .filter((c) => c && c.length < 32 && !c.includes(':'))
            .slice(0, 2)
            .map((c) => `.${c}`)
            .join('')
        : '';
    return `${name}${id}${classes}`.slice(0, 120);
  };

  const readElementStyles = (el: Element): PointStyles => {
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const border =
      cs.borderTopWidth && cs.borderTopWidth !== '0px' && cs.borderTopStyle !== 'none'
        ? `${cs.borderTopWidth} ${cs.borderTopStyle} ${toHex(cs.borderTopColor) ?? cs.borderTopColor}`
        : undefined;
    const styles: PointStyles = {
      fontFamily: cs.fontFamily?.split(',')[0]?.replace(/['"]/g, '').trim() || undefined,
      fontSize: cs.fontSize || undefined,
      fontWeight: cs.fontWeight || undefined,
      lineHeight: cs.lineHeight && cs.lineHeight !== 'normal' ? cs.lineHeight : undefined,
      color: toHex(cs.color),
      backgroundColor: toHex(cs.backgroundColor),
      borderRadius: cs.borderRadius && cs.borderRadius !== '0px' ? cs.borderRadius : undefined,
      border,
      boxShadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.slice(0, 160) : undefined,
      padding: cs.padding && cs.padding !== '0px' ? cs.padding : undefined,
      size: `${Math.round(rect.width)}×${Math.round(rect.height)}px`,
    };
    return Object.fromEntries(Object.entries(styles).filter(([, v]) => v !== undefined)) as PointStyles;
  };

  const showRect = (x: number, y: number, w: number, h: number, label: string) => {
    box.style.display = 'block';
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    box.style.width = `${w}px`;
    box.style.height = `${h}px`;
    tag.style.display = 'block';
    tag.textContent = label;
    tag.style.left = `${Math.max(6, Math.min(innerWidth - 180, x))}px`;
    tag.style.top = `${y > 28 ? y - 24 : Math.min(innerHeight - 26, y + h + 6)}px`;
  };

  const cleanup = () => {
    if (finished) return;
    finished = true;
    delete win[CLEANUP_KEY];
    document.documentElement.style.cursor = prevCursor;
    host.remove();
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('mouseup', onUp, true);
    window.removeEventListener('click', suppressClick, true);
    window.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('visibilitychange', onHide, true);
  };
  win[CLEANUP_KEY] = cleanup;

  const sendPayload = (payload: PickedPayload) => {
    cleanup();
    // Wait two frames so Chrome repaints without our highlight box before screenshotting.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        try {
          (globalThis as { chrome?: { runtime?: { sendMessage(msg: unknown): void } } }).chrome?.runtime?.sendMessage(
            payload
          );
        } catch {
          // ignore disconnect
        }
      });
    });
  };

  const cancel = () => {
    sendPayload({
      type: 'point:picked',
      cancelled: true,
      url: location.href,
      pageTitle: document.title.slice(0, 200),
      viewport: { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight },
    });
  };

  const onMove = (event: MouseEvent) => {
    if (dragging) {
      const dx = Math.abs(event.clientX - startX);
      const dy = Math.abs(event.clientY - startY);
      if (dx >= 8 || dy >= 8) moved = true;
      if (moved) {
        const x = Math.min(startX, event.clientX);
        const y = Math.min(startY, event.clientY);
        const w = Math.abs(event.clientX - startX);
        const h = Math.abs(event.clientY - startY);
        showRect(x, y, w, h, `框选 ${Math.round(w)}×${Math.round(h)}`);
      }
      return;
    }
    const target = document.elementFromPoint(event.clientX, event.clientY);
    if (!target || target === host || target === document.documentElement || target === document.body) {
      hovered = null;
      box.style.display = 'none';
      tag.style.display = 'none';
      return;
    }
    hovered = target;
    const r = target.getBoundingClientRect();
    showRect(
      Math.max(0, r.left),
      Math.max(0, r.top),
      Math.min(innerWidth, r.right) - Math.max(0, r.left),
      Math.min(innerHeight, r.bottom) - Math.max(0, r.top),
      `${describeSelector(target)} · ${Math.round(r.width)}×${Math.round(r.height)}`
    );
  };

  const onDown = (event: MouseEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    moved = false;
    startX = event.clientX;
    startY = event.clientY;
  };

  const onUp = (event: MouseEvent) => {
    if (!dragging) return;
    event.preventDefault();
    event.stopPropagation();
    dragging = false;

    const viewport = { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight };
    if (moved) {
      const x = Math.max(0, Math.min(startX, event.clientX));
      const y = Math.max(0, Math.min(startY, event.clientY));
      const right = Math.min(innerWidth, Math.max(startX, event.clientX));
      const bottom = Math.min(innerHeight, Math.max(startY, event.clientY));
      const width = right - x;
      const height = bottom - y;
      if (width < 16 || height < 16) return cancel();
      return sendPayload({
        type: 'point:picked',
        mode: 'region',
        url: location.href,
        pageTitle: document.title.slice(0, 200),
        rect: { x, y, width, height },
        viewport,
      });
    }

    const target = hovered ?? document.elementFromPoint(event.clientX, event.clientY);
    if (!target || target === host) return cancel();
    const r = target.getBoundingClientRect();
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    const width = Math.min(innerWidth, r.right) - x;
    const height = Math.min(innerHeight, r.bottom) - y;
    if (width < 8 || height < 8) return cancel();

    const rawText = (target as HTMLElement).innerText?.replace(/\s+/g, ' ').trim();
    sendPayload({
      type: 'point:picked',
      mode: 'element',
      url: location.href,
      pageTitle: document.title.slice(0, 200),
      selector: describeSelector(target),
      tagName: target.tagName.toLowerCase(),
      textSnippet: rawText ? rawText.slice(0, 320) : undefined,
      styles: readElementStyles(target),
      rect: { x, y, width, height },
      viewport,
    });
  };

  const suppressClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  };

  const onHide = () => {
    if (document.hidden) cancel();
  };

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('mouseup', onUp, true);
  window.addEventListener('click', suppressClick, true);
  window.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('visibilitychange', onHide, true);
}

export function stopPointPicker(): void {
  const win = window as unknown as Record<string, (() => void) | undefined>;
  win['__tasteAgentStopPointPicker']?.();
}
