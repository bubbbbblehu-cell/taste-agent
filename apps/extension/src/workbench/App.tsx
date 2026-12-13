import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../storage/db';
import { kickBookmarkQueue } from '../messages';
import { backfillBookmarkPaths } from '../collectors/bookmarkTree';
import { CapsuleDetail } from './CapsuleDetail';
import { CapsulesView } from './CapsulesView';
import { ExhibitionView } from './ExhibitionView';
import { useInboxSuggestionRunner } from './InboxSuggestions';
import { InboxView } from './InboxView';
import { useAutoLocalSync } from './LocalSyncSettings';
import { SettingsView } from './SettingsView';
import { ALL_SOURCES, SourceTree, type SourceFilter } from './SourceTree';

type View = 'inbox' | 'capsules' | 'exhibition' | 'settings';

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
      aria-current={active ? 'page' : undefined}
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
  useAutoLocalSync();
  useInboxSuggestionRunner();
  const [view, setView] = useState<View>('inbox');
  const [source, setSource] = useState<SourceFilter>(ALL_SOURCES);
  const [capsuleId, setCapsuleId] = useState<string | null>(null);
  const [capsuleBack, setCapsuleBack] = useState<'capsules' | 'exhibition'>('capsules');
  const assets = useLiveQuery(() => db.assets.orderBy('capturedAt').reverse().toArray(), [], []);
  const capsuleCount = useLiveQuery(() => db.capsules.count(), [], 0);

  useEffect(() => {
    void kickBookmarkQueue().catch(() => undefined);
    void backfillBookmarkPaths().catch(() => undefined);
  }, []);

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-line px-4 py-8">
        <div className="px-2.5">
          <div className="text-[15px] font-semibold tracking-tight">Taste Agent</div>
          <div className="mt-1 text-xs text-faint">本地审美大脑 · V1</div>
        </div>

        <nav className="mt-10 flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="mb-1.5 px-2.5 text-[11px] font-medium uppercase tracking-[0.08em] text-faint">素材收件箱</div>
          <SourceTree
            assets={assets}
            selected={source}
            active={view === 'inbox'}
            onSelect={(filter) => {
              setSource(filter);
              setView('inbox');
            }}
          />
          <div className="mt-6 flex flex-col gap-0.5 border-t border-line pt-4">
            <NavItem
              label="审美胶囊"
              active={view === 'capsules'}
              badge={capsuleCount || undefined}
              onClick={() => {
                setCapsuleId(null);
                setCapsuleBack('capsules');
                setView('capsules');
              }}
            />
            <NavItem label="审美展厅" active={view === 'exhibition'} onClick={() => setView('exhibition')} />
            <NavItem label="设置" active={view === 'settings'} onClick={() => setView('settings')} />
          </div>
        </nav>

        <p className="mt-6 shrink-0 px-2.5 text-xs leading-5 text-faint">
          素材保存在此浏览器和你授权的本地同步目录，密钥留在浏览器里。
        </p>
      </aside>

      <main className="min-w-0 flex-1 px-12 py-10">
        <div className="mx-auto max-w-[1180px]">
          {view === 'inbox' && <InboxView assets={assets} source={source} onOpenSettings={() => setView('settings')} />}
          {view === 'capsules' &&
            (capsuleId ? (
              <CapsuleDetail
                capsuleId={capsuleId}
                assets={assets}
                backLabel={capsuleBack === 'exhibition' ? '审美展厅' : '审美胶囊'}
                onBack={() => {
                  setCapsuleId(null);
                  setView(capsuleBack);
                  setCapsuleBack('capsules');
                }}
                onOpenSettings={() => setView('settings')}
              />
            ) : (
              <CapsulesView assets={assets} onOpenCapsule={setCapsuleId} />
            ))}
          {(view === 'exhibition' || (view === 'capsules' && capsuleId && capsuleBack === 'exhibition')) && (
            <div hidden={view !== 'exhibition'}>
              <ExhibitionView
                assets={assets}
                onOpenInbox={() => {
                  setSource(ALL_SOURCES);
                  setView('inbox');
                }}
                onOpenSettings={() => setView('settings')}
                onOpenCapsule={(id) => {
                  setCapsuleBack('exhibition');
                  setCapsuleId(id);
                  setView('capsules');
                }}
              />
            </div>
          )}
          {view === 'settings' && <SettingsView />}
        </div>
      </main>
    </div>
  );
}
