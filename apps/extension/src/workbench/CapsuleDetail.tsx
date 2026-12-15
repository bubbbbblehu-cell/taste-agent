import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  PROMPT_TARGET_LABEL,
  renderHandoffBundle,
  type AssetItem,
  type ConstitutionRule,
  type PromptLanguage,
  type PromptTarget,
  type TasteCapsule,
  type TokenUsage,
} from '@taste-agent/core';
import { db } from '../storage/db';
import {
  addAssetsToCapsule,
  addRule,
  compileCapsuleTarget,
  deleteCapsule,
  deleteRule,
  distillCapsule,
  editRuleText,
  hasConstitution,
  removeAssetFromCapsule,
  restoreRuleText,
  rollbackPrompt,
  savePromptVersion,
  setPositioning,
  setTokenNotes,
  undistilledCount,
  updateCapsuleMeta,
  updateRule,
  type RuleKind,
} from './capsuleActions';
import { AssetDetail } from './AssetDetail';
import { AddToCapsuleDialog } from './AddToCapsuleDialog';
import { AnalyzeDialog } from './AnalyzeDialog';
import { CalibrationModal } from './CalibrationModal';
import { CapsuleStage } from './CapsuleStage';
import { MediaSelect } from './CapsulesView';
import { diffLines } from './diff';
import { Button, Modal, SectionLabel, Swatch, Thumb, formatUsage, hostOf, inputClass, textareaClass } from './ui';

const TARGETS: PromptTarget[] = ['ui_code', 'image_gen', 'general', 'video_gen'];
const DEFAULT_TARGET: Record<TasteCapsule['primaryMedia'], PromptTarget> = {
  website: 'ui_code',
  video: 'video_gen',
  mixed: 'general',
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Text field that keeps a local draft and writes on blur. */
function BlurField({
  value,
  onSave,
  multiline,
  className,
  placeholder,
}: {
  value: string;
  onSave: (v: string) => void;
  multiline?: boolean;
  className?: string;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => draft !== value && onSave(draft);
  return multiline ? (
    <textarea
      rows={3}
      className={className ?? textareaClass}
      placeholder={placeholder}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
    />
  ) : (
    <input
      className={className ?? inputClass}
      placeholder={placeholder}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  );
}

// ---------- asset pool ----------

function AssetPicker({ capsule, assets, onClose }: { capsule: TasteCapsule; assets: AssetItem[]; onClose: () => void }) {
  const candidates = assets.filter((a) => !capsule.assetIds.includes(a.id) && a.status !== 'noise' && a.status !== 'needs_manual');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Modal
      eyebrow={capsule.name}
      title="添加素材"
      width={760}
      onClose={onClose}
      footer={
        <>
          <span className="text-xs text-faint">未解析的素材也能加入，但要解析后才会参与提炼。</span>
          <div className="flex gap-1">
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button
              variant="primary"
              disabled={picked.size === 0}
              onClick={async () => {
                await addAssetsToCapsule(capsule.id, [...picked]);
                onClose();
              }}
            >
              添加 {picked.size} 条
            </Button>
          </div>
        </>
      }
    >
      {candidates.length === 0 ? (
        <p className="text-[13px] text-muted">没有可以添加的素材了。</p>
      ) : (
        <div className="grid grid-cols-4 gap-4">
          {candidates.map((a) => (
            <label key={a.id} className="cursor-pointer">
              <span className={['relative block rounded-none ring-offset-2', picked.has(a.id) ? 'ring-1 ring-strong' : ''].join(' ')}>
                <Thumb blobKey={a.localMedia.coverBlobKey} className="aspect-[16/10] w-full" />
                <input
                  type="checkbox"
                  className="absolute left-1.5 top-1.5 accent-[var(--color-ink)]"
                  checked={picked.has(a.id)}
                  onChange={() => toggle(a.id)}
                />
              </span>
              <span className="mt-1.5 block truncate text-xs">{a.title}</span>
              <span className="block truncate text-[11px] text-faint">
                {a.status === 'ready' ? hostOf(a.canonicalUrl) : '未解析'}
              </span>
            </label>
          ))}
        </div>
      )}
    </Modal>
  );
}

function AssetPool({ capsule, members, assets, onOpen }: {
  capsule: TasteCapsule;
  members: AssetItem[];
  assets: AssetItem[];
  onOpen: (id: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  return (
    <section>
      <div className="mb-3 flex items-center justify-between">
        <SectionLabel>素材 {members.length}</SectionLabel>
        <button type="button" className="-mt-3 text-xs font-medium text-muted hover:text-ink" onClick={() => setPicking(true)}>
          添加
        </button>
      </div>
      {members.length === 0 ? (
        <p className="text-xs leading-5 text-faint">还没有素材。</p>
      ) : (
        <ul className="space-y-3">
          {members.map((a) => (
            <li key={a.id} className="group flex items-center gap-3">
              <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left hover:underline" onClick={() => onOpen(a.id)}>
                <Thumb blobKey={a.localMedia.coverBlobKey} className="aspect-[16/10] w-16 shrink-0" />
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium">{a.title}</span>
                  <span className="block truncate text-[11px] text-faint">
                    {hostOf(a.sourceUrl ?? a.canonicalUrl) || '本地图片'}
                  </span>
                </span>
              </button>
              <button
                type="button"
                aria-label="移出胶囊"
                className="shrink-0 text-xs text-faint opacity-0 hover:text-ink group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => removeAssetFromCapsule(capsule.id, a.id)}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {picking && <AssetPicker capsule={capsule} assets={assets} onClose={() => setPicking(false)} />}
    </section>
  );
}

// ---------- constitution ----------

function RuleItem({ capsuleId, kind, rule }: { capsuleId: string; kind: RuleKind; rule: ConstitutionRule }) {
  const [editing, setEditing] = useState(false);
  return (
    <li
      className="group flex items-start gap-3 border-t border-line py-2.5 text-[13px]"
      data-rule-pinned={rule.pinned}
      data-rule-user={rule.userAuthored ? 'true' : undefined}
    >
      <div className="min-w-0 flex-1">
        {editing ? (
          <textarea
            autoFocus
            rows={2}
            className={textareaClass}
            defaultValue={rule.text}
            onBlur={(e) => {
              const text = e.target.value.trim();
              setEditing(false);
              if (!text) void deleteRule(capsuleId, kind, rule.id);
              else if (text !== rule.text) void editRuleText(capsuleId, kind, rule.id, text);
            }}
          />
        ) : (
          <button type="button" className="w-full text-left leading-6" onClick={() => setEditing(true)}>
            {rule.text}
            {rule.userAuthored && !rule.pinned && (
              <span className="ml-2 text-[11px] text-faint" title="你写过或改过这条，重新提炼时原样保留">
                手写
              </span>
            )}
          </button>
        )}
        {rule.revisedFrom && !editing && (
          <p className="mt-1 text-[11px] leading-5 text-faint" data-rule-revised>
            提炼时按新素材改写过。原文：{rule.revisedFrom}
            <button
              type="button"
              className="ml-2 text-muted underline-offset-2 hover:text-ink hover:underline"
              onClick={() => restoreRuleText(capsuleId, kind, rule)}
            >
              恢复原文
            </button>
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        <button
          type="button"
          className={[
            'text-[11px] transition-opacity',
            rule.pinned ? 'font-medium text-ink' : 'text-faint opacity-0 hover:text-ink group-hover:opacity-100',
          ].join(' ')}
          title={rule.pinned ? '重新提炼与编译时会原样保留' : '锁定后，重新提炼与编译都会原样保留'}
          onClick={() => updateRule(capsuleId, kind, rule.id, { pinned: !rule.pinned })}
        >
          {rule.pinned ? '已锁定' : '锁定'}
        </button>
        <button
          type="button"
          aria-label="删除"
          className="text-[11px] text-faint opacity-0 hover:text-ink group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() => deleteRule(capsuleId, kind, rule.id)}
        >
          ✕
        </button>
      </div>
    </li>
  );
}

function RuleList({ capsule, kind, label, placeholder }: { capsule: TasteCapsule; kind: RuleKind; label: string; placeholder: string }) {
  const [text, setText] = useState('');
  const rules = capsule.constitution[kind];
  const submit = () => {
    if (!text.trim()) return;
    void addRule(capsule.id, kind, text);
    setText('');
  };
  return (
    <div className="mt-8">
      <SectionLabel>
        {label} {rules.length}
      </SectionLabel>
      <ul data-rules={kind}>
        {rules.map((r) => (
          <RuleItem key={r.id} capsuleId={capsule.id} kind={kind} rule={r} />
        ))}
      </ul>
      <input
        className={`${inputClass} mt-2 border-dashed`}
        placeholder={placeholder}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
        onBlur={submit}
      />
    </div>
  );
}

function ConstitutionPanel({ capsule, members }: { capsule: TasteCapsule; members: AssetItem[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Awaited<ReturnType<typeof distillCapsule>> | null>(null);
  const c = capsule.constitution;
  const exists = hasConstitution(capsule);
  const ready = members.filter((m) => m.status === 'ready').length;
  const pending = undistilledCount(capsule, members);
  const pinned = [...c.principles, ...c.antiPatterns].filter((r) => r.pinned).length;
  const handWritten = [...c.principles, ...c.antiPatterns].filter((r) => r.userAuthored && !r.pinned).length;

  const distill = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await distillCapsule(capsule.id));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-4">
        <SectionLabel>审美宪法</SectionLabel>
        <Button variant={exists ? 'secondary' : 'primary'} className="-mt-3" disabled={busy || ready === 0} onClick={distill}>
          {busy ? '提炼中…' : exists ? '重新提炼' : '提炼宪法'}
        </Button>
      </div>
      <div className="space-y-1 text-xs leading-5 text-muted">
        {ready === 0 && <p>胶囊里还没有已解析的素材。</p>}
        {exists && pending > 0 && <p>有 {pending} 条新素材还没提炼进宪法。</p>}
        {(pinned > 0 || handWritten > 0) && (
          <p>
            {[pinned > 0 && `已锁定 ${pinned} 条`, handWritten > 0 && `手写 ${handWritten} 条`].filter(Boolean).join('、')}
            ，重新提炼时原样保留。
          </p>
        )}
        {result && result.adjustedRules > 0 && (
          <p>新条款里有 {result.adjustedRules} 条和锁定或手写条款矛盾、重复，已自动改写或删除。</p>
        )}
        {result && result.revisedUserRules > 0 && (
          <p>有 {result.revisedUserRules} 条手写条款和新素材冲突，已改写，可在条款下方恢复原文。</p>
        )}
        {result?.warnings.map((w) => (
          <p key={w} className="text-accent">
            {w}
          </p>
        ))}
        {result && <p className="text-faint">本次用量 {formatUsage(result.usage)}</p>}
        {error && <p className="text-accent">{error}</p>}
      </div>

      <div className="mt-6">
        <SectionLabel>定位</SectionLabel>
        <BlurField
          multiline
          value={c.positioning}
          placeholder="一句话说明这种审美适合什么、是什么样"
          onSave={(v) => setPositioning(capsule.id, v)}
        />
      </div>

      <RuleList capsule={capsule} kind="principles" label="原则" placeholder="+ 添加一条原则，回车保存" />
      <RuleList capsule={capsule} kind="antiPatterns" label="禁令" placeholder="+ 添加一条禁令，回车保存" />

      <div className="mt-8">
        <SectionLabel>具体 Token</SectionLabel>
        {c.tokenSummary.palette.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-x-4 gap-y-2">
            {c.tokenSummary.palette.map((hex) => (
              <span key={hex} className="inline-flex items-center gap-1.5 font-mono text-xs">
                <Swatch hex={hex} size={14} />
                {hex}
              </span>
            ))}
          </div>
        )}
        <div className="grid gap-2">
          <BlurField
            value={c.tokenSummary.typographyNotes ?? ''}
            placeholder="字体说明，例如：标题 Inter 600 / 正文 16px 行高 1.6"
            onSave={(v) => setTokenNotes(capsule.id, { typographyNotes: v.trim() || undefined })}
          />
          {capsule.primaryMedia !== 'website' && (
            <BlurField
              value={c.tokenSummary.pacingNotes ?? ''}
              placeholder="节奏说明，例如：2–3 秒一个镜头，卡点转场"
              onSave={(v) => setTokenNotes(capsule.id, { pacingNotes: v.trim() || undefined })}
            />
          )}
        </div>
      </div>
    </section>
  );
}

// ---------- prompts ----------

function DiffView({ before, after }: { before: string; after: string }) {
  return (
    <pre className="max-h-[420px] overflow-auto rounded-[3px] border border-line bg-sunken p-3 font-mono text-[11px] leading-5">
      {diffLines(before, after).map((line, i) => (
        <div
          key={i}
          className={line.kind === 'add' ? 'bg-ink/[0.06] text-ink' : line.kind === 'remove' ? 'text-faint line-through' : 'text-muted'}
        >
          {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '− ' : '  '}
          {line.text || ' '}
        </div>
      ))}
    </pre>
  );
}

function PromptPanel({ capsule, members }: { capsule: TasteCapsule; members: AssetItem[] }) {
  const [target, setTarget] = useState<PromptTarget>(DEFAULT_TARGET[capsule.primaryMedia]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<Partial<Record<PromptTarget, string[]>>>({});
  const [usage, setUsage] = useState<TokenUsage | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [copied, setCopied] = useState<'prompt' | 'bundle' | null>(null);
  const entry = capsule.compiledPrompts[target];
  const [draft, setDraft] = useState(entry?.content ?? '');

  useEffect(() => {
    setDraft(entry?.content ?? '');
    setViewing(null);
  }, [target, entry?.version]);

  const language = capsule.promptLanguage;
  const canCompile = hasConstitution(capsule);
  const stale = (t: PromptTarget) => {
    const e = capsule.compiledPrompts[t];
    if (!e) return false;
    return (!!capsule.constitutionUpdatedAt && e.updatedAt < capsule.constitutionUpdatedAt) || (!!e.language && e.language !== language);
  };
  const viewed = viewing === null ? null : entry?.history.find((h) => h.version === viewing);

  const run = async (targets: PromptTarget[]) => {
    setError(null);
    let total: TokenUsage = { inputTokens: 0, outputTokens: 0 };
    try {
      for (const [i, t] of targets.entries()) {
        setBusy(targets.length > 1 ? `编译中 ${i + 1}/${targets.length}…` : '编译中…');
        const res = await compileCapsuleTarget(capsule.id, t, language);
        total = { inputTokens: total.inputTokens + res.usage.inputTokens, outputTokens: total.outputTokens + res.usage.outputTokens };
        setWarnings((prev) => ({ ...prev, [t]: res.warnings }));
      }
      setUsage(total);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-4">
        <SectionLabel>编译提示词</SectionLabel>
        <div className="-mt-3 flex items-center gap-3">
          <div className="flex text-xs">
            {(['en', 'zh'] as PromptLanguage[]).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => updateCapsuleMeta(capsule.id, { promptLanguage: l })}
                className={['px-1.5 py-0.5', language === l ? 'font-medium text-ink' : 'text-faint hover:text-ink'].join(' ')}
              >
                {l === 'en' ? 'EN' : '中文'}
              </button>
            ))}
          </div>
          <Button variant="ghost" disabled={!!busy || !canCompile} onClick={() => run(TARGETS)}>
            全部编译
          </Button>
        </div>
      </div>

      <div className="flex gap-5 border-b border-line text-[13px]">
        {TARGETS.map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTarget(t)}
            className={[
              '-mb-px border-b-2 pb-2 transition-colors duration-150',
              target === t ? 'border-accent font-medium text-ink' : 'border-transparent text-faint hover:text-ink',
            ].join(' ')}
          >
            {PROMPT_TARGET_LABEL[t]}
            {capsule.compiledPrompts[t] && (
              <span className={['ml-1 inline-block h-1.5 w-1.5 rounded-full align-middle', stale(t) ? 'bg-accent' : 'bg-ink/30'].join(' ')} />
            )}
          </button>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant={entry ? 'secondary' : 'primary'} disabled={!!busy || !canCompile} onClick={() => run([target])}>
          {busy ?? (entry ? '重新编译' : '编译')}
        </Button>
        {entry && (
          <>
            <Button
              variant="ghost"
              onClick={async () => {
                await navigator.clipboard.writeText(entry.content);
                setCopied('prompt');
                setTimeout(() => setCopied(null), 1500);
              }}
            >
              {copied === 'prompt' ? '已复制' : '复制'}
            </Button>
            <Button
              variant="ghost"
              title="连同前 3 条标杆作品的审美支点、用户批注与实测 CSS Token 一起复制，贴给 Cursor / Claude Code 效果更稳"
              onClick={async () => {
                await navigator.clipboard.writeText(renderHandoffBundle(capsule, target, members));
                setCopied('bundle');
                setTimeout(() => setCopied(null), 1500);
              }}
            >
              {copied === 'bundle' ? '已复制交接包' : '复制完整交接包'}
            </Button>
            <select
              aria-label="版本"
              className="ml-auto h-8 rounded-[3px] border border-line-mid bg-paper px-2 font-mono text-xs outline-none focus:border-strong"
              value={viewing ?? entry.version}
              onChange={(e) => {
                const v = Number(e.target.value);
                setViewing(v === entry.version ? null : v);
              }}
            >
              {[entry, ...[...entry.history].reverse()].map((h) => (
                <option key={h.version} value={h.version}>
                  v{h.version}
                  {h.userEdited ? ' 手改' : ''}
                  {h.version === entry.version ? ' 当前' : ''}
                </option>
              ))}
            </select>
          </>
        )}
      </div>

      <div className="mt-3 space-y-1 text-xs leading-5">
        {!canCompile && <p className="text-muted">先提炼或手写审美宪法，再编译提示词。</p>}
        {stale(target) && !busy && (
          <p className="text-accent">
            {entry?.language && entry.language !== language ? '语言已切换' : '宪法在这版之后改过'}，建议重新编译。
          </p>
        )}
        {(warnings[target] ?? []).map((w) => (
          <p key={w} className="text-accent">{w}</p>
        ))}
        {usage && <p className="text-faint">本次用量 {formatUsage(usage)}</p>}
        {error && <p className="text-accent">{error}</p>}
      </div>

      {entry && viewed && (
        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between text-xs text-muted">
            <span>
              v{viewed.version} → v{entry.version} 的变化
            </span>
            <Button onClick={() => rollbackPrompt(capsule.id, target, viewed.version)}>回滚到 v{viewed.version}</Button>
          </div>
          <DiffView before={viewed.content} after={entry.content} />
        </div>
      )}

      {entry && !viewed && (
        <div className="mt-4">
          <textarea
            data-prompt-editor
            className={`${textareaClass} h-[440px] resize-y font-mono text-xs leading-5`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          {draft !== entry.content && (
            <div className="mt-2 flex justify-end gap-1">
              <Button variant="ghost" onClick={() => setDraft(entry.content)}>撤销修改</Button>
              <Button
                variant="primary"
                onClick={() => savePromptVersion(capsule.id, target, draft, { userEdited: true, language: entry.language })}
              >
                保存为 v{entry.version + 1}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ---------- page ----------

export function CapsuleDetail({
  capsuleId,
  assets,
  initialStage = true,
  backLabel = '审美胶囊',
  onBack,
  onOpenSettings,
  onScoutMore,
}: {
  capsuleId: string;
  assets: AssetItem[];
  initialStage?: boolean;
  backLabel?: string;
  onBack: () => void;
  onOpenSettings: () => void;
  onScoutMore?: (capsuleId: string) => void;
}) {
  const capsule = useLiveQuery(() => db.capsules.get(capsuleId), [capsuleId]);
  const [stage, setStage] = useState(initialStage);
  const stageTrigger = useRef<HTMLButtonElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState<AssetItem | null>(null);
  const [adding, setAdding] = useState<AssetItem | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  if (!capsule) return null;
  const byId = new Map(assets.map((a) => [a.id, a]));
  const members = capsule.assetIds.map((id) => byId.get(id)).filter((a): a is AssetItem => !!a);

  const opened = assets.find((asset) => asset.id === openId);

  return (
    <>
      <div className="mb-8 flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="text-xs text-muted hover:text-ink" onClick={onBack}>← {backLabel}</button>
        <div className="flex items-center gap-2.5">
          <Button
            className="h-8 px-3 text-xs"
            onClick={() => setCalibrating(true)}
            title="用 6 组 A/B 二选一快速校准当前胶囊的正向原则与 Anti-Patterns 禁令"
          >
            校准品味
          </Button>
          {onScoutMore && (
            <Button
              className="h-8 px-3 text-xs"
              onClick={() => onScoutMore(capsule.id)}
              title="带着当前胶囊的品味与避雷规则去 Taste Feed 发现更多同类参考"
            >
              Discover More
            </Button>
          )}
          <div role="group" aria-label="胶囊视图" className="flex gap-0.5 rounded-[3px] border border-line bg-paper p-0.5">
          <Button
            aria-pressed={stage}
            variant="ghost"
            className="h-7 rounded-[2px] border border-transparent px-3 text-xs text-muted hover:bg-transparent hover:text-ink aria-pressed:bg-stage aria-pressed:font-medium aria-pressed:text-ink"
            onClick={() => setStage(true)}
          >
            作品舞台
          </Button>
          <Button
            aria-pressed={!stage}
            variant="ghost"
            className="h-7 rounded-[2px] border border-transparent px-3 text-xs text-muted hover:bg-transparent hover:text-ink aria-pressed:bg-stage aria-pressed:font-medium aria-pressed:text-ink"
            onClick={() => setStage(false)}
          >
            工作台
          </Button>
          </div>
        </div>
      </div>
      {stage && (
        <CapsuleStage
          capsule={capsule}
          members={members}
          onOpen={(id, trigger) => {
            stageTrigger.current = trigger;
            setOpenId(id);
          }}
          onOpenWorkbench={() => setStage(false)}
        />
      )}
      <div hidden={stage} className="rounded-[3px] border border-line bg-paper p-8 lg:p-10">
        <header className="mb-10 flex items-start justify-between gap-8">
          <div className="min-w-0 flex-1 space-y-2">
            <BlurField
              value={capsule.name}
              className="w-full bg-transparent text-[26px] font-bold leading-[1.2] tracking-[-0.015em] text-ink outline-none"
              onSave={(name) => name.trim() && updateCapsuleMeta(capsule.id, { name: name.trim() })}
            />
            <BlurField
              value={capsule.description}
              placeholder="添加描述：适用场景与核心特征"
              className="w-full bg-transparent text-[13px] text-muted outline-none placeholder:text-faint"
              onSave={(description) => updateCapsuleMeta(capsule.id, { description: description.trim() })}
            />
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <MediaSelect value={capsule.primaryMedia} onChange={(primaryMedia) => updateCapsuleMeta(capsule.id, { primaryMedia })} />
            <Button variant="ghost" onClick={() => setConfirmDelete(true)}>删除胶囊</Button>
          </div>
        </header>

        <div className="grid grid-cols-[200px_minmax(0,1fr)_minmax(0,1.1fr)] gap-10">
          <AssetPool capsule={capsule} members={members} assets={assets} onOpen={setOpenId} />
          <ConstitutionPanel capsule={capsule} members={members} />
          <PromptPanel key={capsule.id} capsule={capsule} members={members} />
        </div>
      </div>

      {opened && (
        <AssetDetail
          asset={opened}
          previewFirst={stage}
          onClose={() => {
            setOpenId(null);
            if (stageTrigger.current?.isConnected) stageTrigger.current.focus();
            stageTrigger.current = null;
          }}
          onAnalyze={setAnalyzing}
          onAddToCapsule={setAdding}
        />
      )}
      {analyzing && <AnalyzeDialog assets={[analyzing]} onClose={() => setAnalyzing(null)} onOpenSettings={onOpenSettings} />}
      {adding && <AddToCapsuleDialog assets={[adding]} onClose={() => setAdding(null)} />}
      {confirmDelete && (
        <Modal
          eyebrow="删除胶囊"
          title={`删除「${capsule.name}」？`}
          width={440}
          onClose={() => setConfirmDelete(false)}
          footer={
            <>
              <span />
              <div className="flex gap-1">
                <Button variant="ghost" onClick={() => setConfirmDelete(false)}>取消</Button>
                <Button
                  variant="primary"
                  onClick={async () => {
                    await deleteCapsule(capsule.id);
                    onBack();
                  }}
                >
                  删除
                </Button>
              </div>
            </>
          }
        >
          <p className="text-[13px] leading-6 text-muted">宪法和编译好的提示词会一起删除；素材本身保留在收件箱里。</p>
        </Modal>
      )}
      {calibrating && <CalibrationModal initialCapsuleId={capsule.id} onClose={() => setCalibrating(false)} />}
    </>
  );
}
