import { useLiveQuery } from 'dexie-react-hooks';
import { ANALYSIS_PAUSED_KEY, ANALYSIS_RUN_KEY, db, setAnalysisPause, type AnalysisPause, type AnalysisRun } from '../storage/db';
import { kickAnalysisQueue } from '../messages';
import { cancelQueuedAnalysis, clearFinishedAnalysis } from '../analysis/jobs';
import { Button, formatUsage } from './ui';

export function AnalysisBar() {
  const jobs = useLiveQuery(() => db.analysis.toArray(), [], []);
  const pause = useLiveQuery(
    async () => ((await db.settings.get(ANALYSIS_PAUSED_KEY))?.value as AnalysisPause | undefined) ?? { paused: false },
    [],
    { paused: false } as AnalysisPause
  );
  const run = useLiveQuery(async () => (await db.settings.get(ANALYSIS_RUN_KEY))?.value as AnalysisRun | undefined, []);

  if (jobs.length === 0) return null;
  const active = jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  const done = jobs.filter((j) => j.status === 'done').length;
  const failed = jobs.filter((j) => j.status === 'failed').length;
  const total = jobs.length;
  const progress = total === 0 ? 0 : (done + failed) / total;

  const resume = async () => {
    await setAnalysisPause({ paused: false });
    await kickAnalysisQueue();
  };

  const title =
    active.length === 0
      ? `解析完成${failed ? ` · ${failed} 条失败` : ''}`
      : pause.paused
        ? '解析已暂停'
        : '正在解析';

  return (
    <div className="mb-6 rounded-[3px] border border-line bg-paper px-5 py-3.5">
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0 text-[13px]">
          <span className="font-medium">{title}</span>
          <span className="ml-2 font-mono text-xs tabular-nums text-muted">
            {done + failed} / {total}
          </span>
          {run && (run.inputTokens > 0 || run.outputTokens > 0) && (
            <span className="ml-3 text-xs text-muted">已用 {formatUsage(run)}</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {active.length > 0 &&
            (pause.paused ? (
              <Button variant="primary" onClick={resume}>继续</Button>
            ) : (
              <Button onClick={() => setAnalysisPause({ paused: true })}>暂停</Button>
            ))}
          {active.length > 0 && <Button variant="ghost" onClick={cancelQueuedAnalysis}>取消未开始的</Button>}
          {active.length === 0 && <Button variant="ghost" onClick={clearFinishedAnalysis}>收起</Button>}
        </div>
      </div>
      {pause.paused && pause.reason && <p className="mt-2 text-xs leading-5 text-accent">{pause.reason}</p>}
      <div className="mt-4 h-px w-full bg-line">
        <div
          className={['h-px transition-[width] duration-300', active.length ? 'bg-ink' : 'bg-ink/25'].join(' ')}
          style={{ width: `${Math.round(progress * 100)}%` }}
        />
      </div>
    </div>
  );
}
