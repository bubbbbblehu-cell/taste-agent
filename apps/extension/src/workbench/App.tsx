import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../storage/db';
import { kickBookmarkQueue } from '../messages';
import { InboxView } from './InboxView';
import { SettingsView } from './SettingsView';

type View = 'inbox' | 'settings';

function NavItem({
  label,
  active,
  disabled,
  badge,
  onClick,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  badge?: string | number;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={[
        'flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors',
        active ? 'bg-sunken font-medium text-ink' : 'text-muted hover:text-ink',
        disabled ? 'cursor-default text-faint hover:text-faint' : '',
      ].join(' ')}
    >
      <span>{label}</span>
      {badge !== undefined && (
        <span className="font-mono text-[11px] tabular-nums text-faint">{badge}</span>
      )}
    </button>
  );
}

export function App() {
  const [view, setView] = useState<View>('inbox');
  const assetCount = useLiveQuery(() => db.assets.count(), [], 0);

  useEffect(() => {
    void kickBookmarkQueue().catch(() => undefined);
  }, []);

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col border-r border-line px-4 py-8">
        <div className="px-2.5">
          <div className="text-[15px] font-semibold tracking-tight">Taste Agent</div>
          <div className="mt-1 text-xs text-faint">本地审美大脑 · V1</div>
        </div>

        <nav className="mt-10 flex flex-col gap-0.5">
          <NavItem
            label="素材收件箱"
            active={view === 'inbox'}
            badge={assetCount}
            onClick={() => setView('inbox')}
          />
          <NavItem label="审美胶囊" disabled badge="即将开放" />
          <NavItem label="设置" active={view === 'settings'} onClick={() => setView('settings')} />
        </nav>

        <p className="mt-auto px-2.5 text-xs leading-5 text-faint">
          所有素材与密钥只保存在这台电脑的浏览器里。
        </p>
      </aside>

      <main className="min-w-0 flex-1 px-12 py-10">
        <div className="mx-auto max-w-[1180px]">
          {view === 'inbox' ? <InboxView /> : <SettingsView />}
        </div>
      </main>
    </div>
  );
}
