import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  HarvestLimitSchema,
  SOCIAL_PLATFORM_LABEL,
  detectSocialPlatform,
  type HarvestCommand,
  type QuickCaptureRequest,
  type SocialPlatform,
} from '@taste-agent/core';
import '@/src/workbench/styles.css';
import { Button, inputClass, textareaClass, Thumb } from '@/src/workbench/ui';
import { db } from '@/src/storage/db';
import { getActivePage, type CurrentPage } from '@/src/collectors/activeTab';
import { collectionPlatform, PLATFORM_PAGES } from '@/src/harvest/platforms';
import { DEFAULT_HARVEST_LIMIT, HARVEST_LIMITS, HARVEST_STATE_KEY, type HarvestState } from '@/src/harvest/types';
import { openSocialHarvest } from '@/src/messages';
import { PointChatPanel } from './PointChatPanel';

async function send<T>(message: HarvestCommand | QuickCaptureRequest): Promise<T> {
  const response = (await browser.runtime.sendMessage(message)) as
    | { ok: true; value: T }
    | { ok: false; error: string }
    | undefined;
  if (!response) throw new Error('后台未响应，请刷新后重试');
  if (!response.ok) throw new Error(response.error);
  return response.value;
}

function useActivePage(): CurrentPage | undefined {
  const [page, setPage] = useState<CurrentPage>();
  useEffect(() => {
    let mounted = true;
    let query = 0;
    const refresh = () => {
      const id = ++query;
      void getActivePage()
        .then((next) => {
          if (mounted && id === query) setPage(next);
        })
        .catch(() => undefined);
    };
    const updated = (_id: number, change: { url?: string; status?: string }) => {
      if (change.url || change.status === 'complete') refresh();
    };
    browser.tabs.onActivated.addListener(refresh);
    browser.tabs.onUpdated.addListener(updated);
    browser.windows.onFocusChanged.addListener(refresh);
    refresh();
    return () => {
      mounted = false;
      browser.tabs.onActivated.removeListener(refresh);
      browser.tabs.onUpdated.removeListener(updated);
      browser.windows.onFocusChanged.removeListener(refresh);
    };
  }, []);
  return page;
}

const SOCIAL_SHORTCUTS: SocialPlatform[] = ['xiaohongshu', 'x', 'instagram'];

function HarvestControls({ page }: { page?: CurrentPage }) {
  const [state, setState] = useState<HarvestState>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(30);
  const sitePlatform = page ? detectSocialPlatform(page.url) : null;
  const platform = page ? collectionPlatform(page.url) : null;
  const working = state?.status === 'starting' || state?.status === 'running' || state?.status === 'paused';

  useEffect(() => {
    setNotice('');
    setError('');
  }, [page?.url]);

  useEffect(() => {
    let subscribed = true;
    let changed = false;
    const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && changes[HARVEST_STATE_KEY]) {
        changed = true;
        setState(changes[HARVEST_STATE_KEY].newValue as HarvestState | undefined);
      }
    };
    browser.storage.onChanged.addListener(listener);
    void browser.storage.session
      .get(HARVEST_STATE_KEY)
      .then((records) => {
        if (subscribed && !changed) setState(records[HARVEST_STATE_KEY] as HarvestState | undefined);
      })
      .catch(() => undefined);
    return () => {
      subscribed = false;
      browser.storage.onChanged.removeListener(listener);
    };
  }, []);

  const recent = useLiveQuery(async () => {
    if (!state?.recentAssetIds.length) return [];
    return (await db.assets.bulkGet(state.recentAssetIds)).filter((asset) => !!asset);
  }, [state?.recentAssetIds.join(',')], []);

  async function command(type: HarvestCommand['type']) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await send<{ message?: string } | void>(
        type === 'harvest:start' ? { type, limit: HarvestLimitSchema.parse(limit) } : { type }
      );
      if (result && typeof result === 'object' && result.message) setNotice(result.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 border-t border-line pt-5">
      <h2 className="text-sm font-medium">收割社媒收藏</h2>

      {!sitePlatform && !working && (
        <>
          <p className="mt-2 text-xs leading-5 text-muted">
            直接打开以下平台并登录后，即可自动前往收藏页批量收录，无需粘贴链接：
          </p>
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {SOCIAL_SHORTCUTS.map((entry) => (
              <Button
                key={entry}
                className="h-7 px-2.5 text-xs"
                onClick={() => void openSocialHarvest(entry, page?.windowId)}
              >
                打开 {SOCIAL_PLATFORM_LABEL[entry]}
              </Button>
            ))}
          </div>
        </>
      )}

      {sitePlatform && !platform && !working && (
        <>
          <p className="my-2 text-xs leading-5 text-muted">
            当前在 {SOCIAL_PLATFORM_LABEL[sitePlatform]}。登录后点下方按钮，插件会自动带你进入
            {PLATFORM_PAGES[sitePlatform].collectionLabel}。
          </p>
          <Button variant="primary" disabled={busy} onClick={() => void command('harvest:navigate')}>
            {busy ? '正在前往…' : `前往我的${PLATFORM_PAGES[sitePlatform].collectionLabel}`}
          </Button>
        </>
      )}

      {platform && !working && (
        <>
          <p className="my-2 text-xs leading-5 text-muted">
            {PLATFORM_PAGES[platform].hint}
            {platform === 'xiaohongshu' ? '（未在收藏标签时会自动切换）' : ''}。每次滚动间隔 1.5–3.5 秒。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-muted">
              条数上限
              <select
                className={`${inputClass} w-auto`}
                value={limit || DEFAULT_HARVEST_LIMIT}
                onChange={(event) => setLimit(Number(event.target.value))}
              >
                {HARVEST_LIMITS.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </label>
            <Button variant="primary" disabled={busy} onClick={() => void command('harvest:start')}>
              开始收割
            </Button>
          </div>
        </>
      )}

      {working && state && (
        <div className="mt-3 flex flex-wrap gap-2">
          {state.status !== 'starting' &&
            (state.status === 'paused' ? (
              <Button disabled={busy || page?.tabId !== state.tabId} onClick={() => void command('harvest:resume')}>
                继续
              </Button>
            ) : (
              <Button disabled={busy} onClick={() => void command('harvest:pause')}>
                暂停
              </Button>
            ))}
          <Button disabled={busy} onClick={() => void command('harvest:stop')}>
            终止
          </Button>
        </div>
      )}

      {notice && (
        <p role="status" className="mt-3 text-xs leading-5 text-muted">
          {notice}
        </p>
      )}

      {state && (
        <div className="mt-3 space-y-2 text-xs leading-5 text-muted" role="status">
          <label className="block">
            {SOCIAL_PLATFORM_LABEL[state.platform]} 已检查 {state.inspected} / {state.limit}
            <progress className="block w-full" max={state.limit} value={state.inspected} />
          </label>
          <p>
            新增 {state.saved} · 重复 {state.duplicates} · 跳过 {state.skipped} · 图片失败 {state.mediaFailed}
          </p>
          {state.linksQueued > 0 && <p>网站外链已入队 {state.linksQueued} 条</p>}
          {state.message && <p>{state.message}</p>}
          {recent.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {recent.map((asset) => (
                <Thumb key={asset.id} blobKey={asset.localMedia.coverBlobKey} className="aspect-square" />
              ))}
            </div>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 text-xs text-accent">
          {error}
        </p>
      )}
    </section>
  );
}

function QuickCapture({ page }: { page: CurrentPage }) {
  const [likes, setLikes] = useState('');
  const [dislikes, setDislikes] = useState('');
  const [capsuleId, setCapsule] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const capsules = useLiveQuery(() => db.capsules.orderBy('name').toArray(), [], []);

  async function save(): Promise<void> {
    setBusy(true);
    setMessage('');
    try {
      const result = await send<{ duplicate: boolean }>({
        type: 'capture:quick',
        tabId: page.tabId,
        url: page.url,
        likes,
        dislikes,
        capsuleId: capsuleId || undefined,
      });
      setMessage(result.duplicate ? '素材已在库中，已保存本次填写' : '已收录');
      setLikes('');
      setDislikes('');
      setCapsule('');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-6 border-t border-line pt-5">
      <h2 className="mb-2 text-sm font-medium">随手收录</h2>
      <p className="mb-3 truncate text-xs text-muted" title={page.url}>
        {new URL(page.url).hostname}
      </p>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void save();
        }}
      >
        <textarea
          className={textareaClass}
          rows={2}
          maxLength={2000}
          aria-label="喜欢什么"
          placeholder="喜欢什么（选填）"
          value={likes}
          onChange={(event) => setLikes(event.target.value)}
        />
        <textarea
          className={textareaClass}
          rows={2}
          maxLength={2000}
          aria-label="想避开什么"
          placeholder="想避开什么（选填）"
          value={dislikes}
          onChange={(event) => setDislikes(event.target.value)}
        />
        <select
          className={inputClass}
          aria-label="归入胶囊"
          value={capsuleId}
          onChange={(event) => setCapsule(event.target.value)}
        >
          <option value="">仅加入收件箱</option>
          {capsules.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? '收录中…' : '收录当前标签页'}
        </Button>
        {message && (
          <p role="status" className="text-xs leading-5 text-muted">
            {message}
          </p>
        )}
      </form>
      <p className="mt-3 text-[11px] leading-5 text-faint">
        提示：在任意网页或图片上右键，也可直接点「收录到 Taste Agent」。
      </p>
    </section>
  );
}

function SidePanelApp() {
  const page = useActivePage();
  const [tab, setTab] = useState<'capture' | 'point'>('capture');

  return (
    <main className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-[15px] font-semibold tracking-tight">Taste Agent</h1>
        <Button onClick={() => void browser.tabs.create({ url: browser.runtime.getURL('/workbench.html') })}>
          打开工作台
        </Button>
      </div>
      <div role="tablist" aria-label="侧边栏模式" className="mt-4 grid grid-cols-2 gap-px rounded-md bg-sunken p-0.5">
        <Button
          role="tab"
          variant="ghost"
          aria-selected={tab === 'capture'}
          aria-pressed={tab === 'capture'}
          className="h-7 text-xs aria-pressed:bg-paper aria-pressed:text-ink"
          onClick={() => setTab('capture')}
        >
          收录
        </Button>
        <Button
          role="tab"
          variant="ghost"
          aria-selected={tab === 'point'}
          aria-pressed={tab === 'point'}
          className="h-7 text-xs aria-pressed:bg-paper aria-pressed:text-ink"
          onClick={() => setTab('point')}
        >
          指向对话
        </Button>
      </div>
      {tab === 'capture' ? (
        <>
          {page && <QuickCapture key={`${page.tabId}:${page.url}`} page={page} />}
          <HarvestControls page={page} />
        </>
      ) : (
        <PointChatPanel page={page} />
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SidePanelApp />
  </StrictMode>
);
