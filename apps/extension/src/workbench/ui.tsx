import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { estimateCostUsd, type ProviderConfig, type TokenUsage } from '@taste-agent/core';
import { db } from '../storage/db';

type ButtonVariant = 'primary' | 'secondary' | 'ghost';

export function Button({
  variant = 'secondary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  const styles: Record<ButtonVariant, string> = {
    primary: 'bg-ink text-paper hover:bg-ink/85',
    secondary: 'border border-line bg-paper text-ink hover:border-ink/30',
    ghost: 'text-muted hover:text-ink',
  };
  return (
    <button
      type="button"
      {...props}
      className={[
        'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
        styles[variant],
        className,
      ].join(' ')}
    />
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="mb-3 text-[11px] font-medium uppercase tracking-[0.08em] text-faint">
      {children}
    </div>
  );
}

export function useBlobUrl(key?: string): string | undefined {
  const record = useLiveQuery(() => (key ? db.blobs.get(key) : undefined), [key]);
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    if (!record) {
      setUrl(undefined);
      return;
    }
    const objectUrl = URL.createObjectURL(record.blob);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [record]);

  return url;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export const inputClass =
  'h-9 w-full rounded-md border border-line bg-paper px-3 text-[13px] outline-none transition-colors placeholder:text-faint focus:border-ink/40';

export const textareaClass =
  'w-full resize-none rounded-md border border-line bg-paper px-3 py-2 text-[13px] leading-6 outline-none transition-colors placeholder:text-faint focus:border-ink/40';

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
}

export function formatUsage(usage: TokenUsage, config?: ProviderConfig): string {
  const tokens = `${formatTokens(usage.inputTokens)} 输入 / ${formatTokens(usage.outputTokens)} 输出 token`;
  const usd = config ? estimateCostUsd(config, usage) : null;
  return usd === null ? tokens : `${tokens} · ≈ $${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

export function Modal({
  eyebrow,
  title,
  width = 640,
  children,
  footer,
  onClose,
}: {
  eyebrow?: string;
  title: string;
  width?: number;
  children: ReactNode;
  footer: ReactNode;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/20 p-6">
      <div className="flex max-h-[84vh] w-full flex-col rounded-lg border border-line bg-paper" style={{ maxWidth: width }}>
        <div className="border-b border-line px-7 py-5">
          {eyebrow && <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-faint">{eyebrow}</div>}
          <h2 className="mt-1 text-lg font-semibold tracking-tight">{title}</h2>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-7 py-5">{children}</div>
        <div className="flex items-center justify-between gap-4 border-t border-line px-7 py-4">{footer}</div>
      </div>
    </div>
  );
}

export function Thumb({ blobKey, className = '' }: { blobKey?: string; className?: string }) {
  const url = useBlobUrl(blobKey);
  return (
    <span className={`block overflow-hidden rounded border border-line bg-sunken ${className}`}>
      {url && <img src={url} alt="" className="h-full w-full object-cover object-top" />}
    </span>
  );
}

export function Swatch({ hex, size = 10 }: { hex: string; size?: number }) {
  return (
    <span
      title={hex}
      className="inline-block shrink-0 rounded-full ring-1 ring-inset ring-ink/10"
      style={{ backgroundColor: hex, width: size, height: size }}
    />
  );
}
