import { useEffect, useState } from 'react';
import {
  DEFAULT_HARVEST_FILTER_SETTINGS,
  DEFAULT_HARVEST_SKIP_KEYWORDS,
  PROVIDER_META,
  DirectProviderIdSchema,
  parseKeywordInput,
  testProviderConnection,
  type ConnectionTestResult,
  type ModelRole,
  type ModelSettings,
  type ProviderConfig,
  type ProviderId,
  type TrialSettings,
} from '@taste-agent/core';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AUTO_ANALYZE_KEY,
  db,
  getHarvestFilterSettings,
  getOwnModelSettings,
  getTrialSettings,
  saveHarvestFilterSettings,
  saveModelSettings,
  saveTrialSettings,
  setAutoAnalyze,
} from '../storage/db';
import { Button, inputClass, textareaClass } from './ui';
import { LocalSyncSettings } from './LocalSyncSettings';
import { DebugPanel } from './DebugPanel';
import { TokenUsageSettings } from './TokenUsageSettings';
import { TrialSettingsView } from './TrialSettingsView';

const ROLE_COPY: Record<ModelRole, { title: string; hint: string }> = {
  parse: {
    title: '解析模型',
    hint: '逐条看网站截图与图片，跑量最大。建议用便宜的多模态模型，例如 Gemini Flash。',
  },
  compile: {
    title: '编译模型',
    hint: '把审美胶囊蒸馏成 Prompt，调用次数少但决定质量。建议用旗舰推理模型。',
  },
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid grid-cols-[112px_1fr] items-center gap-4">
      <span className="text-[13px] text-muted">{label}</span>
      {children}
    </label>
  );
}

function ProviderSection({
  role,
  value,
  onChange,
}: {
  role: ModelRole;
  value: ProviderConfig;
  onChange: (next: ProviderConfig) => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectionTestResult | null>(null);

  const switchProvider = (provider: ProviderId) => {
    const keepBase = value.baseUrl !== PROVIDER_META[value.provider].defaultBaseUrl;
    onChange({
      ...value,
      provider,
      baseUrl: keepBase ? value.baseUrl : PROVIDER_META[provider].defaultBaseUrl,
    });
    setResult(null);
  };

  const runTest = async () => {
    setTesting(true);
    setResult(null);
    setResult(await testProviderConnection(value));
    setTesting(false);
  };

  return (
    <section className="border-t border-line py-8">
      <div className="mb-6 max-w-[520px]">
        <h2 className="text-[15px] font-medium tracking-tight">{ROLE_COPY[role].title}</h2>
        <p className="mt-1.5 text-[13px] leading-6 text-muted">{ROLE_COPY[role].hint}</p>
      </div>

      <div className="max-w-[640px] space-y-4">
        <Field label="服务商">
          <div className="flex gap-0.5 rounded-[3px] border border-line bg-sunken p-0.5">
            {DirectProviderIdSchema.options.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => switchProvider(id)}
                className={[
                  'h-7 flex-1 rounded-[2px] text-[12px] transition-colors duration-150',
                  value.provider === id ? 'border border-line-mid bg-paper font-medium text-ink' : 'text-muted hover:text-ink',
                ].join(' ')}
              >
                {PROVIDER_META[id].label}
              </button>
            ))}
          </div>
        </Field>

        <Field label="Base URL">
          <input
            className={`${inputClass} font-mono text-xs`}
            value={value.baseUrl}
            onChange={(e) => onChange({ ...value, baseUrl: e.target.value })}
          />
        </Field>

        <Field label="API Key">
          <div className="relative">
            <input
              className={`${inputClass} pr-14 font-mono text-xs`}
              type={showKey ? 'text' : 'password'}
              autoComplete="off"
              placeholder="只保存在本机"
              value={value.apiKey}
              onChange={(e) => onChange({ ...value, apiKey: e.target.value })}
            />
            <button
              type="button"
              onClick={() => setShowKey((s) => !s)}
              className="absolute inset-y-0 right-3 text-xs text-faint hover:text-ink"
            >
              {showKey ? '隐藏' : '显示'}
            </button>
          </div>
        </Field>

        <Field label="模型名">
          <input
            className={`${inputClass} font-mono text-xs`}
            placeholder={`例如 ${PROVIDER_META[value.provider].modelHint}`}
            value={value.model}
            onChange={(e) => onChange({ ...value, model: e.target.value })}
          />
        </Field>

        <Field label="单价（可选）">
          <div className="flex items-center gap-2 text-xs text-muted">
            <span>输入 $</span>
            <PriceInput value={value.inputPricePerMTok} onChange={(v) => onChange({ ...value, inputPricePerMTok: v })} />
            <span className="ml-2">输出 $</span>
            <PriceInput value={value.outputPricePerMTok} onChange={(v) => onChange({ ...value, outputPricePerMTok: v })} />
            <span className="ml-1 text-faint">每百万 token，只用来估算费用</span>
          </div>
        </Field>

        <div className="grid grid-cols-[112px_1fr] items-center gap-4 pt-1">
          <span />
          <div className="flex items-center gap-4">
            <Button onClick={runTest} disabled={testing}>
              {testing ? '测试中…' : '测试连接'}
            </Button>
            {result && (
              <span
                className={[
                  'min-w-0 break-words text-xs leading-5',
                  result.ok ? 'text-ok' : 'text-accent',
                ].join(' ')}
              >
                {result.message}
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function PriceInput({ value, onChange }: { value?: number; onChange: (value: number | undefined) => void }) {
  return (
    <input
      className={`${inputClass} h-8 w-20 px-2 font-mono text-xs`}
      inputMode="decimal"
      placeholder="—"
      value={value ?? ''}
      onChange={(e) => {
        const n = Number(e.target.value);
        onChange(e.target.value.trim() === '' || !Number.isFinite(n) || n < 0 ? undefined : n);
      }}
    />
  );
}

function AutoAnalyzeSection() {
  const enabled = useLiveQuery(async () => (await db.settings.get(AUTO_ANALYZE_KEY))?.value === true, [], false);
  return (
    <section className="border-t border-line py-8">
      <label className="flex max-w-[640px] cursor-pointer items-start justify-between gap-8">
        <span>
          <span className="block text-[15px] font-medium tracking-tight">采集完自动解析</span>
          <span className="mt-1.5 block text-[13px] leading-6 text-muted">
            打开后，每采集成功一条就自动交给解析模型。关闭时需要在收件箱手动点「解析」，点之前能看到条数和预估用量。
          </span>
        </span>
        <input
          type="checkbox"
          className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-ink)]"
          checked={enabled}
          onChange={(e) => void setAutoAnalyze(e.target.checked)}
        />
      </label>
    </section>
  );
}

function HarvestFilterSection() {
  const filter = useLiveQuery(getHarvestFilterSettings, [], DEFAULT_HARVEST_FILTER_SETTINGS);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  useEffect(() => {
    if (!dirty) setDraft(filter.keywords.join('、'));
  }, [filter.keywords.join(','), dirty]);

  const save = async () => {
    const keywords = parseKeywordInput(draft);
    await saveHarvestFilterSettings({ enabled: filter.enabled, keywords });
    setDirty(false);
    setSavedAt(Date.now());
  };

  const reset = async () => {
    const keywords = [...DEFAULT_HARVEST_SKIP_KEYWORDS];
    await saveHarvestFilterSettings({ enabled: filter.enabled, keywords });
    setDraft(keywords.join('、'));
    setDirty(false);
    setSavedAt(Date.now());
  };

  return (
    <section className="border-t border-line py-8">
      <label className="flex max-w-[640px] cursor-pointer items-start justify-between gap-8">
        <span>
          <span className="block text-[15px] font-medium tracking-tight">社媒收割跳过非审美关键词</span>
          <span className="mt-1.5 block text-[13px] leading-6 text-muted">
            批量收割小红书 / X / Instagram 时，标题或正文命中以下关键词的帖子会直接跳过不入库（0 模型费用），避开招聘、求职、教程和干货帖。
          </span>
        </span>
        <input
          type="checkbox"
          className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-ink)]"
          checked={filter.enabled}
          onChange={(e) => void saveHarvestFilterSettings({ ...filter, enabled: e.target.checked })}
        />
      </label>
      <div className="mt-4 max-w-[640px] space-y-2.5">
        <textarea
          rows={3}
          aria-label="收割跳过关键词"
          className={textareaClass}
          placeholder="用顿号、逗号或换行分隔，例如：招聘、招募、求职、教程、干货"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setDirty(true);
            setSavedAt(null);
          }}
        />
        <div className="flex items-center gap-3">
          <Button variant="primary" disabled={!dirty} onClick={() => void save()}>
            保存关键词
          </Button>
          <Button variant="ghost" onClick={() => void reset()}>
            恢复默认词库
          </Button>
          {savedAt && <span className="text-xs text-ok">已保存（共 {filter.keywords.length} 个词）</span>}
        </div>
      </div>
    </section>
  );
}

export function SettingsView() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [trial, setTrial] = useState<TrialSettings>();
  const [mode, setMode] = useState<'own' | 'trial'>('own');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void Promise.all([getOwnModelSettings(), getTrialSettings()]).then(([own, currentTrial]) => {
      setSettings(own);
      setTrial(currentTrial);
      if (currentTrial?.active) setMode('trial');
    });
  }, []);

  if (!settings) return null;

  const update = (role: ModelRole) => (next: ProviderConfig) => {
    setSettings({ ...settings, [role]: next });
    setSavedAt(null);
  };

  const save = async () => {
    try {
      await saveModelSettings(settings);
      setTrial((current) => current ? { ...current, active: false } : undefined);
      setError(null);
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? 'Base URL 格式不正确' : String(err));
    }
  };

  return (
    <div className="mx-auto max-w-[820px] rounded-[3px] border border-line bg-paper px-8 py-9 lg:px-12 lg:py-10">
      <header className="mb-10">
        <h1 className="text-[26px] font-bold leading-[1.2] tracking-[-0.015em] text-ink">设置</h1>
        <p className="mt-2 max-w-[560px] text-[13px] leading-6 text-muted">
          选择自己的 API Key 或好友试用。保存后，解析与编译将使用所选方式。
        </p>
        <div role="group" aria-label="模型接入方式" className="mt-5 inline-flex gap-0.5 rounded-[3px] border border-line bg-sunken p-0.5">
          <Button
            variant="ghost"
            aria-pressed={mode === 'own'}
            className="h-7 rounded-[2px] border border-transparent px-3 text-xs text-muted hover:bg-transparent hover:text-ink aria-pressed:border-line-mid aria-pressed:bg-paper aria-pressed:text-ink"
            onClick={() => setMode('own')}
          >
            自己的 API Key
          </Button>
          <Button
            variant="ghost"
            aria-pressed={mode === 'trial'}
            className="h-7 rounded-[2px] border border-transparent px-3 text-xs text-muted hover:bg-transparent hover:text-ink aria-pressed:border-line-mid aria-pressed:bg-paper aria-pressed:text-ink"
            onClick={() => setMode('trial')}
          >
            使用试用码
          </Button>
        </div>
      </header>

      {mode === 'own' ? (
        <>
          <p className="mb-5 text-xs leading-5 text-muted">自己的 Key 以明文保存在本机浏览器的扩展数据中。模型请求由浏览器直接发往服务商。</p>
          <ProviderSection role="parse" value={settings.parse} onChange={update('parse')} />
          <ProviderSection role="compile" value={settings.compile} onChange={update('compile')} />
          <div className="flex items-center gap-4 border-t border-line py-6">
            <Button variant="primary" onClick={save}>保存模型设置</Button>
            {savedAt && <span className="text-xs text-ok">已保存</span>}
            {error && <span className="text-xs text-accent">{error}</span>}
          </div>
        </>
      ) : (
        <TrialSettingsView saved={trial} onSave={async (value) => {
          await saveTrialSettings(value);
          setTrial(value);
          setSavedAt(null);
        }} />
      )}

      <AutoAnalyzeSection />
      <HarvestFilterSection />
      <TokenUsageSettings />
      <LocalSyncSettings />

      <div className="mt-12">
        <DebugPanel />
      </div>
    </div>
  );
}
