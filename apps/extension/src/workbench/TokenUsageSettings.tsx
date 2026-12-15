import { useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  MAX_USAGE_LOG_ENTRIES,
  PROVIDER_META,
  type ProviderId,
  type UsageLogEntry,
  type UsageOperation,
} from '@taste-agent/core';
import { clearTokenUsage, db, getUsageTotals, ZERO_USAGE_TOTALS } from '../storage/db';
import { Button, Modal, formatTokens } from './ui';

type FilterKind = 'all' | 'analyze' | 'grouping' | 'distill' | 'compile' | 'point_chat' | 'curate' | 'calibrate';

const OPERATION_LABEL: Record<UsageOperation, string> = {
  analyze: '素材解析',
  assign: '归档建议',
  group: '智能分组',
  distill: '宪法提炼',
  compile: 'Prompt 编译',
  point_chat: '指向对话',
  curate: 'Taste Feed',
  calibrate: 'A/B 校准',
};

const FILTERS: Array<{ id: FilterKind; label: string; test: (op: UsageOperation) => boolean }> = [
  { id: 'all', label: '全部', test: () => true },
  { id: 'analyze', label: '素材解析', test: (op) => op === 'analyze' },
  { id: 'grouping', label: '分组与归档', test: (op) => op === 'group' || op === 'assign' },
  { id: 'distill', label: '宪法提炼', test: (op) => op === 'distill' },
  { id: 'compile', label: 'Prompt 编译', test: (op) => op === 'compile' },
  { id: 'point_chat', label: '指向对话', test: (op) => op === 'point_chat' },
  { id: 'curate', label: 'Taste Feed', test: (op) => op === 'curate' },
  { id: 'calibrate', label: 'A/B 校准', test: (op) => op === 'calibrate' },
];

const PAGE_SIZE = 20;

function formatUsd(usd: number | undefined): string {
  if (usd === undefined || usd <= 0) return '—';
  return `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function csvCell(value: string | number | undefined): string {
  const text = value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function exportCsv(entries: UsageLogEntry[]) {
  const header = ['时间', '类型', '对象', '服务商', '模型', '输入Token', '输出Token', '合计Token', '估算费用USD'];
  const rows = entries.map((e) =>
    [
      e.at,
      OPERATION_LABEL[e.operation],
      e.label,
      PROVIDER_META[e.provider as ProviderId]?.label ?? e.provider,
      e.model,
      e.inputTokens,
      e.outputTokens,
      e.inputTokens + e.outputTokens,
      e.estimatedCostUsd !== undefined ? e.estimatedCostUsd.toFixed(6) : '',
    ]
      .map(csvCell)
      .join(',')
  );
  const csv = `\uFEFF${[header.join(','), ...rows].join('\n')}`;
  downloadBlob(`taste-agent-token-usage-${new Date().toISOString().slice(0, 10)}.csv`, csv, 'text/csv;charset=utf-8');
}

function exportJson(totals: typeof ZERO_USAGE_TOTALS, entries: UsageLogEntry[]) {
  const payload = JSON.stringify({ exportedAt: new Date().toISOString(), totals, entries }, null, 2);
  downloadBlob(`taste-agent-token-usage-${new Date().toISOString().slice(0, 10)}.json`, payload, 'application/json');
}

export function TokenUsageSettings() {
  const totals = useLiveQuery(getUsageTotals, [], ZERO_USAGE_TOTALS);
  const entries = useLiveQuery(() => db.usageLog.orderBy('at').reverse().toArray(), [], []);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [confirmClear, setConfirmClear] = useState(false);

  const filtered = useMemo(() => {
    const matcher = FILTERS.find((f) => f.id === filter)!.test;
    return entries.filter((entry) => matcher(entry.operation));
  }, [entries, filter]);

  const totalTokens = totals.inputTokens + totals.outputTokens;
  const filteredSummary = useMemo(() => {
    let input = 0;
    let output = 0;
    let usd = 0;
    for (const item of filtered) {
      input += item.inputTokens;
      output += item.outputTokens;
      usd += item.estimatedCostUsd ?? 0;
    }
    return { input, output, usd };
  }, [filtered]);

  return (
    <section className="border-t border-line py-8" aria-labelledby="token-usage-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-[560px]">
          <h2 id="token-usage-title" className="text-[15px] font-medium tracking-tight">
            Token 用量记录
          </h2>
          <p className="mt-1.5 text-[13px] leading-6 text-muted">
            自动记录每次解析、分组、宪法提炼、Prompt 编译与屏幕指向对话的实际 Token 消耗。明细最多保留最近 {MAX_USAGE_LOG_ENTRIES} 条，累计汇总长期保留在本机。
          </p>
        </div>
        {entries.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => exportCsv(filtered)}>导出 CSV</Button>
            <Button onClick={() => exportJson(totals, entries)}>导出 JSON</Button>
            <Button variant="ghost" className="text-accent hover:text-accent" onClick={() => setConfirmClear(true)}>
              清空记录
            </Button>
          </div>
        )}
      </div>

      <div className="mt-5 grid max-w-[780px] grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-[3px] border border-line bg-sunken px-3.5 py-3">
          <div className="text-[11px] text-faint">累计调用</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums">{totals.calls} 次</div>
        </div>
        <div className="rounded-[3px] border border-line bg-sunken px-3.5 py-3">
          <div className="text-[11px] text-faint">累计输入 Token</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums" title={String(totals.inputTokens)}>
            {formatTokens(totals.inputTokens)}
          </div>
        </div>
        <div className="rounded-[3px] border border-line bg-sunken px-3.5 py-3">
          <div className="text-[11px] text-faint">累计输出 Token</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums" title={String(totals.outputTokens)}>
            {formatTokens(totals.outputTokens)}
          </div>
        </div>
        <div className="rounded-[3px] border border-line bg-sunken px-3.5 py-3">
          <div className="text-[11px] text-faint">累计总计 / 估算费用</div>
          <div className="mt-1 font-mono text-lg font-semibold tabular-nums" title={String(totalTokens)}>
            {formatTokens(totalTokens)}
          </div>
          {totals.estimatedCostUsd > 0 && (
            <div className="mt-0.5 font-mono text-[11px] text-muted">≈ {formatUsd(totals.estimatedCostUsd)}</div>
          )}
        </div>
      </div>

      {entries.length === 0 ? (
        <p className="mt-5 text-[13px] text-muted">
          还没有用量记录。完成一次素材解析、胶囊提炼、Prompt 编译或指向对话后，这里会自动记录每次消耗。
        </p>
      ) : (
        <div className="mt-6 max-w-[920px]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-2.5">
            <div className="flex flex-wrap gap-1">
              {FILTERS.map((tab) => {
                const count = entries.filter((e) => tab.test(e.operation)).length;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setFilter(tab.id);
                      setLimit(PAGE_SIZE);
                    }}
                    className={[
                      'rounded-[3px] px-2.5 py-1 text-xs transition-colors duration-150',
                      filter === tab.id ? 'bg-sunken font-medium text-ink' : 'text-faint hover:text-ink',
                    ].join(' ')}
                  >
                    {tab.label}
                    <span className="ml-1 font-mono text-[10px] text-faint">{count}</span>
                  </button>
                );
              })}
            </div>
            <span className="font-mono text-[11px] tabular-nums text-muted">
              当前筛选：{formatTokens(filteredSummary.input)} 输入 / {formatTokens(filteredSummary.output)} 输出
              {filteredSummary.usd > 0 ? ` · ≈ ${formatUsd(filteredSummary.usd)}` : ''}
            </span>
          </div>

          {filtered.length === 0 ? (
            <p className="py-6 text-xs text-muted">该类型暂无记录。</p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-line text-[11px] font-medium text-muted">
                      <th className="py-2.5 pr-4 font-medium">时间</th>
                      <th className="py-2.5 pr-4 font-medium">类型</th>
                      <th className="py-2.5 pr-4 font-medium">对象</th>
                      <th className="py-2.5 pr-4 font-medium">模型</th>
                      <th className="py-2.5 pr-4 text-right font-medium">输入 / 输出</th>
                      <th className="py-2.5 text-right font-medium">估算费用</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.slice(0, limit).map((entry) => (
                      <tr key={entry.id} className="border-b border-line/70">
                        <td className="whitespace-nowrap py-2.5 pr-4 font-mono text-[11px] tabular-nums text-muted">
                          {formatTime(entry.at)}
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-4">
                          <span className="rounded-[2px] border border-line bg-sunken px-1.5 py-0.5 text-[11px] text-ink">
                            {OPERATION_LABEL[entry.operation]}
                          </span>
                        </td>
                        <td className="max-w-[240px] truncate py-2.5 pr-4 text-ink" title={entry.label}>
                          {entry.label}
                        </td>
                        <td className="max-w-[180px] truncate py-2.5 pr-4 font-mono text-[11px] text-muted" title={entry.model}>
                          {entry.model}
                        </td>
                        <td className="whitespace-nowrap py-2.5 pr-4 text-right font-mono text-[11px] tabular-nums">
                          {entry.inputTokens.toLocaleString()} / {entry.outputTokens.toLocaleString()}
                        </td>
                        <td className="whitespace-nowrap py-2.5 text-right font-mono text-[11px] tabular-nums text-muted">
                          {formatUsd(entry.estimatedCostUsd)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filtered.length > limit && (
                <Button className="mt-3" onClick={() => setLimit((n) => n + PAGE_SIZE)}>
                  显示更多（还有 {filtered.length - limit} 条）
                </Button>
              )}
            </>
          )}
        </div>
      )}

      {confirmClear && (
        <Modal
          eyebrow="清空用量记录"
          title="清空全部 Token 用量记录与累计统计？"
          width={440}
          onClose={() => setConfirmClear(false)}
          footer={
            <>
              <span />
              <div className="flex gap-1">
                <Button variant="ghost" onClick={() => setConfirmClear(false)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  onClick={async () => {
                    await clearTokenUsage();
                    setConfirmClear(false);
                  }}
                >
                  确认清空
                </Button>
              </div>
            </>
          }
        >
          <p className="text-[13px] leading-6 text-muted">
            只会清空本地用量账本与累计数字，不会影响你的素材、胶囊和模型配置。
          </p>
        </Modal>
      )}
    </section>
  );
}
