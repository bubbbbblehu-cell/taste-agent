import { useLiveQuery } from 'dexie-react-hooks';
import { db, QUEUE_PAUSED_KEY, setQueuePaused } from '../storage/db';
import { kickBookmarkQueue } from '../messages';
import { Button, hostOf } from './ui';

export function QueueBar() {
  const queue = useLiveQuery(() => db.queue.toArray(), [], []);
  const paused = useLiveQuery(
    async () => (await db.settings.get(QUEUE_PAUSED_KEY))?.value === true,
    [],
    false
  );

  const pending = queue.filter((q) => q.status === 'queued' || q.status === 'running');
  if (pending.length === 0) return null;

  const finished = queue.filter((q) => !['queued', 'running'].includes(q.status)).length;
  const total = finished + pending.length;
  const current = queue.find((q) => q.status === 'running');
  const progress = total === 0 ? 0 : finished / total;

  const resume = async () => {
    await setQueuePaused(false);
    await kickBookmarkQueue();
  };

  const clearPending = async () => {
    await db.queue.where('status').equals('queued').delete();
  };

  const clearFinished = async () => {
    await db.queue.where('status').anyOf('done', 'skipped', 'needs_manual', 'failed').delete();
  };

  return (
    <div className="mb-6 rounded-[3px] border border-line bg-paper px-5 py-3.5">
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0 text-[13px]">
          <span className="font-medium">
            {paused ? '采集已暂停' : '正在后台采集网站'}
          </span>
          <span className="ml-2 font-mono text-xs tabular-nums text-muted">
            {finished} / {total}
          </span>
          {current && !paused && (
            <span className="ml-3 truncate text-muted">{hostOf(current.url)}</span>
          )}
          {paused && (
            <span className="ml-3 text-muted">关闭采集窗口或 Chrome 顶部的调试提示条都会暂停，继续后从下一个网站接着来。</span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {paused ? (
            <Button variant="primary" onClick={resume}>继续</Button>
          ) : (
            <Button onClick={() => setQueuePaused(true)}>暂停</Button>
          )}
          <Button variant="ghost" onClick={clearPending}>清空待处理</Button>
          {finished > 0 && (
            <Button variant="ghost" onClick={clearFinished}>收起记录</Button>
          )}
        </div>
      </div>
      <div className="mt-3 h-px w-full bg-line">
        <div
          className="h-px bg-accent transition-[width] duration-300"
          style={{ width: `${Math.round(progress * 100)}%` }}
        />
      </div>
    </div>
  );
}
