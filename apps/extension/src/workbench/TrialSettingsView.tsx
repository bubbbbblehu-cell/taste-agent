import { useState } from 'react';
import {
  decodeTrialCode,
  encodeTrialCode,
  fetchTrialCatalog,
  testProviderConnection,
  trialModelSettings,
  type ModelRole,
  type TrialCatalog,
  type TrialSettings,
} from '@taste-agent/core';
import { Button, inputClass } from './ui';

const labels: Record<ModelRole, string> = { parse: '解析模型', compile: '编译模型' };

export function TrialSettingsView({ saved, onSave }: {
  saved?: TrialSettings;
  onSave: (settings: TrialSettings) => Promise<void>;
}) {
  const [code, setCode] = useState(() => saved ? encodeTrialCode(saved) : '');
  const [catalog, setCatalog] = useState<TrialCatalog>();
  const [parseModel, setParseModel] = useState(saved?.parseModel ?? '');
  const [compileModel, setCompileModel] = useState(saved?.compileModel ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [dirty, setDirty] = useState(false);

  const modelOptions = (role: ModelRole) => catalog?.models.filter((model) => model.roles.includes(role)) ?? [];
  const canSave = modelOptions('parse').some((model) => model.id === parseModel) &&
    modelOptions('compile').some((model) => model.id === compileModel);

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setMessage('');
    setFailed(false);
    try {
      setMessage(await action());
    } catch (err) {
      setFailed(true);
      setMessage(err instanceof Error ? err.message : '试用连接失败。');
    } finally {
      setBusy(false);
    }
  }

  const connect = () => run(async () => {
    setCatalog(undefined);
    const credentials = decodeTrialCode(code);
    const result = await fetchTrialCatalog(credentials, AbortSignal.timeout(12_000));
    const choose = (role: ModelRole, previous: string) => {
      const options = result.models.filter((model) => model.roles.includes(role));
      return options.find((model) => model.id === previous)?.id ?? options[0]?.id ?? '';
    };
    const parse = choose('parse', parseModel);
    const compile = choose('compile', compileModel);
    if (!parse || !compile) throw new Error('试用服务需要同时开放解析和编译模型。');
    setParseModel(parse);
    setCompileModel(compile);
    setCatalog(result);
    return '试用码有效，可选择模型。';
  });

  const getSelection = (): TrialSettings => ({ ...decodeTrialCode(code), parseModel, compileModel, active: true });

  return (
    <section aria-labelledby="trial-title" className="max-w-[640px] border-t border-line py-8">
      <h2 id="trial-title" className="text-[15px] font-medium">好友试用</h2>
      <p className="mt-2 text-[13px] leading-6 text-muted">
        使用试用码从发起者开放的模型中选择。模型请求中的文字和截图会经过发起者的转发服务。
      </p>
      <form className="mt-5" onSubmit={(event) => { event.preventDefault(); void connect(); }}>
        <label htmlFor="trial-code" className="text-[13px] font-medium">试用码</label>
        <div className="mt-2 flex flex-wrap gap-2">
          <input
            id="trial-code"
            type="password"
            autoComplete="off"
            className={`${inputClass} min-w-[10rem] flex-1 font-mono`}
            value={code}
            disabled={busy}
            onChange={(event) => {
              setCode(event.target.value);
              setCatalog(undefined);
              setMessage('');
              setDirty(true);
            }}
          />
          <Button type="submit" disabled={!code.trim() || busy}>连接并加载模型</Button>
        </div>
      </form>
      {catalog && (
        <div className="mt-5 grid gap-4">
          {(['parse', 'compile'] as const).map((role) => {
            const value = role === 'parse' ? parseModel : compileModel;
            const setValue = role === 'parse' ? setParseModel : setCompileModel;
            return (
              <label className="grid grid-cols-[100px_1fr] items-center gap-3 text-[13px]" key={role}>
                {labels[role]}
                <select
                  className={inputClass}
                  value={value}
                  disabled={busy}
                  onChange={(event) => {
                    setValue(event.target.value);
                    setDirty(true);
                  }}
                >
                  {modelOptions(role).map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                </select>
              </label>
            );
          })}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={!canSave || busy} onClick={() => run(async () => {
              await onSave(getSelection());
              setDirty(false);
              return '已启用试用模型。';
            })}>保存并启用试用</Button>
            <Button disabled={!canSave || busy} onClick={() => run(async () => {
              const settings = trialModelSettings(getSelection());
              for (const role of ['parse', 'compile'] as const) {
                const result = await testProviderConnection(settings[role], 120_000);
                if (!result.ok) throw new Error(`${labels[role]} · ${result.message}`);
              }
              return '两个模型均已通过文本连接测试。';
            })}>测试所选模型</Button>
          </div>
        </div>
      )}
      {saved?.active && !catalog && !dirty && (
        <p className="mt-3 text-xs text-muted">正在使用试用模型 · {saved.parseModel} / {saved.compileModel}</p>
      )}
      {message && <p role="status" className={`mt-3 text-xs leading-5 ${failed ? 'text-accent' : 'text-ok'}`}>{message}</p>}
    </section>
  );
}
