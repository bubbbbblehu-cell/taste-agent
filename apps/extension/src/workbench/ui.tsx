import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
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

export function Swatch({ hex, size = 10 }: { hex: string; size?: number }) {
  return (
    <span
      title={hex}
      className="inline-block shrink-0 rounded-full ring-1 ring-inset ring-ink/10"
      style={{ backgroundColor: hex, width: size, height: size }}
    />
  );
}
