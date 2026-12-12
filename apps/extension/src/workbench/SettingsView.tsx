import { useEffect, useState } from 'react';
import {
  PROVIDER_META,
  ProviderIdSchema,
  testProviderConnection,
  type ConnectionTestResult,
  type ModelRole,
  type ModelSettings,
  type ProviderConfig,
  type ProviderId,
} from '@taste-agent/core';
import { useLiveQuery } from 'dexie-react-hooks';
import { AUTO_ANALYZE_KEY, db, getModelSettings, saveModelSettings, setAutoAnalyze } from '../storage/db';
import { Button } from './ui';
import { LocalSyncSettings } from './LocalSyncSettings';
import { DebugPanel } from './DebugPanel';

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

const inputClass =
  'h-9 w-full rounded-md border border-line bg-paper px-3 text-[13px] outline-none transition-colors placeholder:text-faint focus:border-ink/40';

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
          <div className="flex rounded-md border border-line p-0.5">
            {ProviderIdSchema.options.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => switchProvider(id)}
                className={[
                  'h-7 flex-1 rounded text-[12px] transition-colors',
                  value.provider === id ? 'bg-ink text-paper' : 'text-muted hover:text-ink',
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

export function SettingsView() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getModelSettings().then(setSettings);
  }, []);

  if (!settings) return null;

  const update = (role: ModelRole) => (next: ProviderConfig) => {
    setSettings({ ...settings, [role]: next });
    setSavedAt(null);
  };

  const save = async () => {
    try {
      await saveModelSettings(settings);
      setError(null);
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? 'Base URL 格式不正确' : String(err));
    }
  };

  return (
    <>
      <header className="mb-10">
        <h1 className="text-2xl font-semibold tracking-tight">设置</h1>
        <p className="mt-2 max-w-[560px] text-[13px] leading-6 text-muted">
          Taste Agent 使用你自己的模型 Key（BYOK）。Key 以明文保存在本机浏览器的插件数据中，不会同步到任何云端；调用时由浏览器直接发往服务商，不经过任何第三方服务器。
        </p>
      </header>

      <ProviderSection role="parse" value={settings.parse} onChange={update('parse')} />
      <ProviderSection role="compile" value={settings.compile} onChange={update('compile')} />

      <div className="flex items-center gap-4 border-t border-line py-6">
        <Button variant="primary" onClick={save}>保存模型设置</Button>
        {savedAt && <span className="text-xs text-ok">已保存</span>}
        {error && <span className="text-xs text-accent">{error}</span>}
      </div>

      <AutoAnalyzeSection />
      <LocalSyncSettings />

      <div className="mt-12">
        <DebugPanel />
      </div>
    </>
  );
}
