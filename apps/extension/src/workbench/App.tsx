import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../storage/db';
import { kickBookmarkQueue } from '../messages';
import { backfillBookmarkPaths } from '../collectors/bookmarkTree';
import { CapsuleDetail } from './CapsuleDetail';
import { CapsulesView } from './CapsulesView';
import { CuratorView } from './CuratorView';
import { ExhibitionView } from './ExhibitionView';
import { useInboxSuggestionRunner } from './InboxSuggestions';
import { InboxView } from './InboxView';
import { useAutoLocalSync } from './LocalSyncSettings';
import { SettingsView } from './SettingsView';
import { ALL_SOURCES, type SourceFilter } from './SourceTree';

type View = 'inbox' | 'capsules' | 'exhibition' | 'curator' | 'settings';

function StudioNavItem({
  label,
  active,
  badge,
  onClick,
}: {
  label: string;
  active?: boolean;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={[
        'relative flex h-16 items-center gap-1.5 text-[13px] tracking-[0.01em] transition-colors duration-150',
        active ? 'font-semibold text-ink' : 'text-faint hover:text-ink',
      ].join(' ')}
    >
      <span>{label}</span>
      {badge !== undefined && badge > 0 && (
        <span className="font-mono text-[11px] tabular-nums text-faint">{badge}</span>
      )}
      {active && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[2px] bg-accent" />}
    </button>
  );
}

export function App() {
  useAutoLocalSync();
  useInboxSuggestionRunner();
  const [view, setView] = useState<View>('inbox');
  const [source, setSource] = useState<SourceFilter>(ALL_SOURCES);
  const [capsuleId, setCapsuleId] = useState<string | null>(null);
  const [capsuleInitialStage, setCapsuleInitialStage] = useState(true);
  const [capsuleBack, setCapsuleBack] = useState<'capsules' | 'exhibition'>('capsules');
  const [scoutCapsuleId, setScoutCapsuleId] = useState<string | undefined>(undefined);
  const [scoutTriggerKey, setScoutTriggerKey] = useState(0);
  const assets = useLiveQuery(() => db.assets.orderBy('capturedAt').reverse().toArray(), [], []);
  const capsuleCount = useLiveQuery(() => db.capsules.count(), [], 0);
  const curatorPendingCount = useLiveQuery(
    () => db.curatorCandidates.where('status').equals('pending').count(),
    [],
    0
  );
  const visibleAssetCount = assets.filter((a) => a.status !== 'noise').length;

  useEffect(() => {
    void kickBookmarkQueue().catch(() => undefined);
    void backfillBookmarkPaths().catch(() => undefined);
  }, []);

  const openCapsule = (id: string, opts?: { from?: 'capsules' | 'exhibition'; stage?: boolean }) => {
    setCapsuleBack(opts?.from ?? 'capsules');
    setCapsuleInitialStage(opts?.stage ?? true);
    setCapsuleId(id);
    setView('capsules');
  };

  return (
    <div className="flex min-h-screen flex-col bg-stage text-ink">
      <header
        data-studio-nav
        className="sticky top-0 z-30 border-b border-line bg-stage/95 backdrop-blur-sm"
      >
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-8 lg:px-14">
          <button
            type="button"
            onClick={() => {
              setSource(ALL_SOURCES);
              setView('inbox');
            }}
            className="flex items-baseline gap-2.5 text-left"
          >
            <span className="text-[15px] font-bold tracking-[-0.02em] text-ink">Taste Agent</span>
            <span className="hidden text-[11px] uppercase tracking-[0.08em] text-faint sm:inline">
              LOCAL STUDIO
            </span>
          </button>

          <nav aria-label="主导航" className="flex items-center gap-8 sm:gap-10">
            <StudioNavItem
              label="作品库"
              active={view === 'inbox'}
              badge={visibleAssetCount}
              onClick={() => setView('inbox')}
            />
            <StudioNavItem
              label="审美胶囊"
              active={view === 'capsules'}
              badge={capsuleCount}
              onClick={() => {
                setCapsuleId(null);
                setCapsuleBack('capsules');
                setView('capsules');
              }}
            />
            <StudioNavItem
              label="审美展厅"
              active={view === 'exhibition'}
              onClick={() => setView('exhibition')}
            />
            <StudioNavItem
              label="Taste Feed"
              active={view === 'curator'}
              badge={curatorPendingCount}
              onClick={() => setView('curator')}
            />
          </nav>

          <div className="flex items-center gap-5">
            <StudioNavItem label="设置" active={view === 'settings'} onClick={() => setView('settings')} />
          </div>
        </div>
      </header>

      <main className="min-w-0 flex-1 px-8 py-10 lg:px-14 lg:py-12">
        <div className="mx-auto max-w-[1440px]">
          {view === 'inbox' && (
            <InboxView
              assets={assets}
              source={source}
              onChangeSource={setSource}
              onOpenSettings={() => setView('settings')}
            />
          )}
          {view === 'capsules' &&
            (capsuleId ? (
              <CapsuleDetail
                key={capsuleId}
                capsuleId={capsuleId}
                assets={assets}
                initialStage={capsuleInitialStage}
                backLabel={capsuleBack === 'exhibition' ? '审美展厅' : '审美胶囊'}
                onBack={() => {
                  setCapsuleId(null);
                  setView(capsuleBack);
                  setCapsuleBack('capsules');
                }}
                onOpenSettings={() => setView('settings')}
                onScoutMore={(id) => {
                  setScoutCapsuleId(id);
                  setScoutTriggerKey((k) => k + 1);
                  setView('curator');
                }}
              />
            ) : (
              <CapsulesView
                assets={assets}
                onOpenCapsule={(id, stage = true) => openCapsule(id, { from: 'capsules', stage })}
              />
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
                onOpenCapsule={(id) => openCapsule(id, { from: 'exhibition', stage: false })}
              />
            </div>
          )}
          {view === 'curator' && (
            <CuratorView
              initialCapsuleId={scoutCapsuleId}
              autoTriggerKey={scoutTriggerKey}
              onOpenSettings={() => setView('settings')}
            />
          )}
          {view === 'settings' && <SettingsView />}
        </div>
      </main>
    </div>
  );
}
