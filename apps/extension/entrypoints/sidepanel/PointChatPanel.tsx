import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  askPointChat,
  ModelCallError,
  type PointChatTurn,
  type PointCommand,
  type PointContext,
  type TokenUsage,
} from '@taste-agent/core';
import { db, getModelSettings, recordTokenUsage } from '@/src/storage/db';
import type { CurrentPage } from '@/src/collectors/activeTab';
import { POINT_CHAT_STATE_KEY, type PointChatSessionState } from '@/src/collectors/pointChatBackground';
import { Button, Swatch, formatUsage, inputClass, textareaClass } from '@/src/workbench/ui';

async function sendPoint<T>(message: PointCommand): Promise<T> {
  const response = (await browser.runtime.sendMessage(message)) as
    | { ok: true; value: T }
    | { ok: false; error: string }
    | undefined;
  if (!response) throw new Error('后台未响应，请刷新后重试');
  if (!response.ok) throw new Error(response.error);
  return response.value;
}

const STARTER_PROMPTS = [
  '拆解这块的设计手法与层次感',
  '提取这块的色值、字体与留白参数',
  '把这块提炼成 1 条可执行审美原则',
];

function StyleChips({ context }: { context: PointContext }) {
  const s = context.styles;
  if (!s) return null;
  const textItems = [
    s.fontFamily && (s.fontSize ? `${s.fontFamily} ${s.fontSize}` : s.fontFamily),
    s.fontWeight && `字重 ${s.fontWeight}`,
    s.borderRadius && `圆角 ${s.borderRadius}`,
    s.size,
  ].filter((item): item is string => !!item);

  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
      {s.backgroundColor && (
        <span className="inline-flex items-center gap-1 rounded-[2px] border border-line bg-paper px-1.5 py-0.5 font-mono">
          <Swatch hex={s.backgroundColor} size={10} />
          {s.backgroundColor}
        </span>
      )}
      {s.color && (
        <span className="inline-flex items-center gap-1 rounded-[2px] border border-line bg-paper px-1.5 py-0.5 font-mono">
          <Swatch hex={s.color} size={10} />
          {s.color}
        </span>
      )}
      {textItems.map((item) => (
        <span key={item} className="rounded-[2px] border border-line bg-paper px-1.5 py-0.5 font-mono">
          {item}
        </span>
      ))}
    </div>
  );
}

function RuleSaver({
  initialText,
  onSaved,
  onCancel,
}: {
  initialText: string;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const capsules = useLiveQuery(() => db.capsules.orderBy('updatedAt').reverse().toArray(), [], []);
  const [capsuleId, setCapsuleId] = useState('');
  const [kind, setKind] = useState<'principles' | 'antiPatterns'>('principles');
  const [pinned, setPinned] = useState(false);
  const [text, setText] = useState(initialText.slice(0, 480));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const effectiveCapsuleId = capsules.some((c) => c.id === capsuleId) ? capsuleId : (capsules[0]?.id ?? '');

  if (capsules.length === 0) {
    return (
      <div className="mt-2 rounded-[3px] border border-line bg-sunken p-2.5 text-xs text-muted">
        还没有审美胶囊，请先在工作台创建胶囊。
        <button type="button" className="ml-2 underline" onClick={onCancel}>
          收起
        </button>
      </div>
    );
  }

  async function submit() {
    if (!effectiveCapsuleId || !text.trim()) return;
    setBusy(true);
    setError('');
    try {
      const res = await sendPoint<{ message?: string }>({
        type: 'point:save_rule',
        capsuleId: effectiveCapsuleId,
        kind,
        text: text.trim(),
        pinned,
      });
      onSaved(res?.message ?? '已加入胶囊');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 space-y-2 rounded-[3px] border border-line-mid bg-sunken p-2.5">
      <textarea
        rows={2}
        className={`${textareaClass} text-xs leading-5`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="精简为一条可执行规则"
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          aria-label="目标胶囊"
          className={`${inputClass} h-7 flex-1 px-2 text-xs`}
          value={effectiveCapsuleId}
          onChange={(e) => setCapsuleId(e.target.value)}
        >
          {capsules.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          aria-label="条款类型"
          className={`${inputClass} h-7 w-auto px-2 text-xs`}
          value={kind}
          onChange={(e) => setKind(e.target.value as 'principles' | 'antiPatterns')}
        >
          <option value="principles">原则</option>
          <option value="antiPatterns">禁令</option>
        </select>
      </div>
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-1.5 text-[11px] text-muted">
          <input
            type="checkbox"
            className="accent-[var(--color-ink)]"
            checked={pinned}
            onChange={(e) => setPinned(e.target.checked)}
          />
          锁定条款
        </label>
        <div className="flex gap-1">
          <Button variant="ghost" className="h-7 px-2 text-xs" onClick={onCancel}>
            取消
          </Button>
          <Button variant="primary" className="h-7 px-2.5 text-xs" disabled={busy || !text.trim()} onClick={() => void submit()}>
            {busy ? '保存中…' : '确认加入'}
          </Button>
        </div>
      </div>
      {error && <p className="text-[11px] text-accent">{error}</p>}
    </div>
  );
}

export function PointChatPanel({ page }: { page?: CurrentPage }) {
  const [session, setSession] = useState<PointChatSessionState>({ picking: false });
  const [modelRole, setModelRole] = useState<'parse' | 'compile'>('parse');
  const [turns, setTurns] = useState<Array<PointChatTurn & { usage?: TokenUsage }>>([]);
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [savingRuleIndex, setSavingRuleIndex] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let subscribed = true;
    const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area === 'session' && changes[POINT_CHAT_STATE_KEY]) {
        const next = (changes[POINT_CHAT_STATE_KEY].newValue as PointChatSessionState | undefined) ?? {
          picking: false,
        };
        setSession(next);
      }
    };
    browser.storage.onChanged.addListener(listener);
    void browser.storage.session
      .get(POINT_CHAT_STATE_KEY)
      .then((records) => {
        if (subscribed && records[POINT_CHAT_STATE_KEY]) {
          setSession(records[POINT_CHAT_STATE_KEY] as PointChatSessionState);
        }
      })
      .catch(() => undefined);
    return () => {
      subscribed = false;
      browser.storage.onChanged.removeListener(listener);
    };
  }, []);

  // Reset conversation thread whenever user picks a brand-new screen context.
  const contextKey = session.context?.imageDataUrl;
  useEffect(() => {
    setTurns([]);
    setSavingRuleIndex(null);
    setNotice('');
    setError('');
  }, [contextKey]);

  async function startPick() {
    if (!page) {
      setError('请先切到一个普通网页或社媒标签页');
      return;
    }
    setError('');
    setNotice('');
    try {
      await sendPoint({ type: 'point:start', tabId: page.tabId });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function cancelPick() {
    await sendPoint({ type: 'point:cancel', tabId: session.tabId ?? page?.tabId }).catch(() => undefined);
  }

  async function clearContext() {
    setTurns([]);
    setNotice('');
    setError('');
    await sendPoint({ type: 'point:clear' }).catch(() => undefined);
  }

  async function ask(promptText?: string) {
    const text = (promptText ?? question).trim();
    if (!text || !session.context || asking) return;
    setAsking(true);
    setError('');
    setNotice('');
    const history: PointChatTurn[] = turns.map(({ role, text: t }) => ({ role, text: t }));
    setTurns((prev) => [...prev, { role: 'user', text }]);
    if (!promptText) setQuestion('');
    let endpointHost = '';
    try {
      const settings = await getModelSettings();
      const config = settings[modelRole];
      if (!config.apiKey.trim() || !config.model.trim()) {
        throw new Error(
          config.provider === 'trial'
            ? '请先在工作台设置页检查试用码'
            : `请先在工作台设置页填写${modelRole === 'parse' ? '解析模型' : '编译模型'}的 API Key`
        );
      }
      try {
        endpointHost = new URL(config.baseUrl).host;
      } catch {
        endpointHost = config.baseUrl;
      }
      const res = await askPointChat(config, {
        context: session.context,
        history,
        question: text,
      });
      await recordTokenUsage({
        operation: 'point_chat',
        label: session.context.pageTitle,
        config,
        usage: res.usage,
      }).catch(() => undefined);
      setTurns((prev) => [...prev, { role: 'assistant', text: res.reply, usage: res.usage }]);
    } catch (err) {
      if (err instanceof ModelCallError && err.kind === 'network' && endpointHost) {
        setError(`无法连接 ${endpointHost}（${err.message}），请检查网络代理或设置页里的模型接口地址。`);
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setAsking(false);
    }
  }

  async function saveNote(kind: 'likes' | 'dislikes', text: string) {
    if (!session.context) return;
    setError('');
    setNotice('');
    try {
      const res = await sendPoint<{ message?: string }>({
        type: 'point:save_note',
        tabId: page?.tabId,
        url: session.context.url,
        pageTitle: session.context.pageTitle,
        kind,
        text,
        imageDataUrl: session.context.imageDataUrl,
      });
      setNotice(res?.message ?? '已保存批注');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const context = session.context;

  return (
    <section className="mt-5 border-t border-line pt-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">屏幕指向对话</h2>
        <div role="group" aria-label="对话模型" className="flex gap-0.5 rounded-[3px] border border-line bg-sunken p-0.5 text-[11px]">
          <button
            type="button"
            aria-pressed={modelRole === 'parse'}
            onClick={() => setModelRole('parse')}
            className="rounded-[2px] px-2 py-0.5 text-muted transition-colors duration-150 aria-pressed:bg-paper aria-pressed:text-ink"
          >
            解析模型
          </button>
          <button
            type="button"
            aria-pressed={modelRole === 'compile'}
            onClick={() => setModelRole('compile')}
            className="rounded-[2px] px-2 py-0.5 text-muted transition-colors duration-150 aria-pressed:bg-paper aria-pressed:text-ink"
          >
            编译模型
          </button>
        </div>
      </div>

      <p className="mt-2 text-xs leading-5 text-muted">
        在当前网页单击选元素或拖拽框选局部画面，直接针对这块细节提问，并把结论一键存为批注或胶囊原则。
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {session.picking ? (
          <>
            <Button variant="primary" disabled>
              请在页面选区…
            </Button>
            <Button onClick={() => void cancelPick()}>取消</Button>
          </>
        ) : (
          <>
            <Button variant="primary" disabled={!page} onClick={() => void startPick()}>
              {context ? '重新指向屏幕' : '指向屏幕选区'}
            </Button>
            {context && (
              <Button variant="ghost" onClick={() => void clearContext()}>
                清除
              </Button>
            )}
          </>
        )}
      </div>

      {!page && (
        <p className="mt-2 text-xs text-faint">请先切到一个普通网页或社媒页面再开启指向模式。</p>
      )}

      {context && (
        <div className="mt-4 rounded-[3px] border border-line bg-sunken p-3">
          <div className="flex items-center justify-between gap-2 text-[11px] text-faint">
            <span>{context.mode === 'element' ? `元素 · ${context.selector ?? context.tagName}` : '局部画面框选'}</span>
            <span className="truncate font-mono">{new URL(context.url).hostname.replace(/^www\./, '')}</span>
          </div>
          <div className="mt-2 overflow-hidden rounded-none border border-line bg-paper">
            <img src={context.imageDataUrl} alt="" className="max-h-44 w-full object-contain" />
          </div>
          <StyleChips context={context} />
        </div>
      )}

      {context && turns.length === 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {STARTER_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              disabled={asking}
              onClick={() => void ask(prompt)}
              className="rounded-[3px] border border-line-mid bg-paper px-2.5 py-1 text-left text-xs text-ink transition-colors duration-150 hover:border-strong hover:bg-sunken disabled:opacity-40"
            >
              {prompt}
            </button>
          ))}
        </div>
      )}

      {turns.length > 0 && (
        <div className="mt-4 space-y-3">
          {turns.map((turn, index) => (
            <div key={index}>
              <div
                className={
                  turn.role === 'user'
                    ? 'ml-6 rounded-[3px] bg-sunken px-3 py-2 text-xs leading-5 text-ink'
                    : 'rounded-[3px] border border-line bg-paper px-3 py-2.5 text-xs leading-6 text-ink'
                }
              >
                <p className="whitespace-pre-wrap break-words">{turn.text}</p>
                {turn.usage && (
                  <p className="mt-1.5 font-mono text-[10px] text-faint">{formatUsage(turn.usage)}</p>
                )}
              </div>
              {turn.role === 'assistant' && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => void saveNote('likes', turn.text)}
                    className="rounded-[3px] border border-line-mid bg-paper px-2 py-0.5 text-[11px] text-muted transition-colors duration-150 hover:border-strong hover:text-ink"
                  >
                    存为喜欢
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveNote('dislikes', turn.text)}
                    className="rounded-[3px] border border-line-mid bg-paper px-2 py-0.5 text-[11px] text-muted transition-colors duration-150 hover:border-strong hover:text-ink"
                  >
                    存为避开
                  </button>
                  <button
                    type="button"
                    onClick={() => setSavingRuleIndex(savingRuleIndex === index ? null : index)}
                    className="rounded-[3px] border border-line-mid bg-paper px-2 py-0.5 text-[11px] text-muted transition-colors duration-150 hover:border-strong hover:text-ink"
                  >
                    加入胶囊规则
                  </button>
                </div>
              )}
              {savingRuleIndex === index && (
                <RuleSaver
                  initialText={turn.text}
                  onSaved={(msg) => {
                    setSavingRuleIndex(null);
                    setNotice(msg);
                  }}
                  onCancel={() => setSavingRuleIndex(null)}
                />
              )}
            </div>
          ))}
        </div>
      )}

      {context && (
        <form
          className="mt-4 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void ask();
          }}
        >
          <textarea
            rows={2}
            className={textareaClass}
            placeholder="针对这块画面提问…（Enter 发送，Shift+Enter 换行）"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void ask();
              }
            }}
          />
          <Button type="submit" variant="primary" disabled={asking || !question.trim()}>
            {asking ? '分析中…' : '发送提问'}
          </Button>
        </form>
      )}

      {notice && (
        <p role="status" className="mt-3 text-xs leading-5 text-ok">
          {notice}
        </p>
      )}
      {(error || session.error) && (
        <p role="alert" className="mt-3 text-xs leading-5 text-accent">
          {error || session.error}
        </p>
      )}
    </section>
  );
}
