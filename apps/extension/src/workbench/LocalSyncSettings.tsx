import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { liveQuery } from 'dexie';
import { db } from '../storage/db';
import {
  AUTO_SYNC_KEY,
  SYNC_STATUS_KEY,
  codexSkillMarkdown,
  pickSyncDirectory,
  readSyncDirectory,
  readSyncSnapshot,
  reportSync,
  requestSyncPermission,
  skillMarkdown,
  tasteMarkdown,
} from '../storage/localSync';
import { Button, inputClass } from './ui';

const MCP_PATH_KEY = 'mcpPaths';
type McpPaths = { server?: string; directory?: string; node?: string };

function absolutePath(value: string): boolean {
  return /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(value) && !/[\r\n\0]/.test(value);
}

function shellQuote(value: string): string {
  if (/Win/i.test(navigator.platform) && !/Darwin/i.test(navigator.platform)) {
    return "'" + value.replaceAll("'", "''") + "'";
  }
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

function download(name: string, markdown: string): void {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function useAutoLocalSync(): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const subscription = liveQuery(async () => {
      if ((await db.settings.get(AUTO_SYNC_KEY))?.value !== true || !await readSyncDirectory()) return false;
      await readSyncSnapshot();
      return true;
    }).subscribe({
      next(enabled) {
        clearTimeout(timer);
        if (enabled) timer = setTimeout(() => void reportSync(), 650);
      },
      error(error: unknown) {
        console.error('[taste-agent] Local sync observation failed', error);
      },
    });
    return () => {
      clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, []);
}

export function LocalSyncSettings() {
  const directory = useLiveQuery(readSyncDirectory);
  const autoSync = useLiveQuery(async () => (await db.settings.get(AUTO_SYNC_KEY))?.value === true, [], false);
  const status = useLiveQuery(async () => (await db.settings.get(SYNC_STATUS_KEY))?.value as
    { message: string; error?: boolean } | undefined);
  const capsules = useLiveQuery(() => db.capsules.orderBy('name').toArray(), [], []);
  const assets = useLiveQuery(() => db.assets.toArray(), [], []);
  const [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [paths, setPaths] = useState<McpPaths>({});
  const capsule = capsules.find(({ id }) => id === selected) ?? capsules[0];
  const capsuleMembers = capsule
    ? capsule.assetIds
        .map((id) => assets.find((a) => a.id === id))
        .filter((a): a is NonNullable<typeof a> => !!a)
    : [];

  useEffect(() => {
    void db.settings.get(MCP_PATH_KEY).then((record) => {
      if (record) setPaths(record.value as McpPaths);
    });
  }, []);

  async function sync(pick: boolean): Promise<void> {
    setBusy(true);
    setMessage('');
    try {
      if (pick) await pickSyncDirectory();
      if (!pick && directory) await requestSyncPermission(directory);
      await reportSync(pick ? undefined : directory);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setBusy(false);
    }
  }

  function tomlString(value: string): string {
    return JSON.stringify(value);
  }

  async function copy(client: 'cursor' | 'claude' | 'codex-toml' | 'codex-cli'): Promise<void> {
    const server = paths.server?.trim() ?? '';
    const localDir = paths.directory?.trim() ?? '';
    const node = paths.node?.trim() || 'node';
    if (!absolutePath(server) || (localDir && !absolutePath(localDir)) || (node !== 'node' && !absolutePath(node))) {
      setMessage('请填写 MCP 入口的绝对路径。自定义同步目录和 Node 路径也需使用绝对路径。');
      return;
    }
    const env = localDir ? { TASTE_AGENT_DIR: localDir } : undefined;
    let config: string;
    let label: string;
    if (client === 'cursor') {
      config = JSON.stringify({ mcpServers: { 'taste-agent': { command: node, args: [server], env } } }, null, 2);
      label = '已复制 Cursor mcp.json';
    } else if (client === 'claude') {
      config = `claude mcp add${localDir ? ` --env ${shellQuote(`TASTE_AGENT_DIR=${localDir}`)}` : ''} --transport stdio taste-agent -- ${shellQuote(node)} ${shellQuote(server)}`;
      label = '已复制 Claude Code 命令';
    } else if (client === 'codex-toml') {
      const lines = [
        '[mcp_servers.taste-agent]',
        `command = ${tomlString(node)}`,
        `args = [${tomlString(server)}]`,
      ];
      if (localDir) lines.push(`env = { TASTE_AGENT_DIR = ${tomlString(localDir)} }`);
      config = lines.join('\n');
      label = '已复制 Codex config.toml 片段（粘贴到 ~/.codex/config.toml）';
    } else {
      config = `codex mcp add taste-agent${localDir ? ` --env ${shellQuote(`TASTE_AGENT_DIR=${localDir}`)}` : ''} -- ${shellQuote(node)} ${shellQuote(server)}`;
      label = '已复制 Codex CLI 命令';
    }
    try {
      await navigator.clipboard.writeText(config);
      setMessage(label);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <section className="border-t border-line py-8">
      <h2 className="text-[15px] font-medium">本地同步与 MCP</h2>
      <p className="mt-2 max-w-[640px] text-[13px] leading-6 text-muted">
        先在本机创建并选择 <code>~/.taste-agent/</code>，也可以授权自定义目录。
        工作台会把胶囊、参考详情、Taste Feed 与本地缩略图写入该目录，并自动吸收 Codex 丢进 <code>inbox/</code> 的图片、链接与反馈。
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={() => void sync(true)}>{directory ? '更换目录' : '选择目录并同步'}</Button>
        {directory && <Button variant="primary" disabled={busy} onClick={() => void sync(false)}>同步到本地 MCP</Button>}
        {directory && <span className="text-xs text-muted">已绑定 {directory.name}</span>}
      </div>
      {directory && (
        <label className="mt-4 flex items-center gap-2 text-xs text-muted">
          <input type="checkbox" checked={autoSync}
            onChange={(event) => void db.settings.put({ key: AUTO_SYNC_KEY, value: event.target.checked })} />
          工作台打开时自动同步变更
        </label>
      )}
      <p className={`mt-3 text-xs ${!busy && status?.error ? 'text-accent' : 'text-muted'}`} role="status">{busy ? '正在同步…' : message || status?.message}</p>

      <div className="mt-6 max-w-[640px] space-y-3">
        <p className="text-[13px] text-muted">在仓库根目录运行 <code>pnpm build</code> 后填写 MCP 入口。</p>
        {([
          ['server', 'MCP 入口', '/…/taste-agent/packages/mcp-server/dist/index.js'],
          ['directory', '同步目录路径', '自定义目录时填写绝对路径'],
          ['node', 'Node 路径', '默认从 PATH 查找 node'],
        ] as const).map(([key, label, placeholder]) => (
          <label key={key} className="grid grid-cols-[112px_1fr] items-center gap-4 text-[13px] text-muted">
            {label}
            <input className={inputClass} placeholder={placeholder} value={paths[key] ?? ''}
              onChange={(event) => setPaths({ ...paths, [key]: event.target.value })}
              onBlur={() => void db.settings.put({ key: MCP_PATH_KEY, value: paths })} />
          </label>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => void copy('codex-toml')}>复制 Codex config.toml</Button>
          <Button onClick={() => void copy('codex-cli')}>复制 Codex CLI 命令</Button>
          <Button onClick={() => void copy('cursor')}>复制 Cursor mcp.json</Button>
          <Button onClick={() => void copy('claude')}>复制 Claude Code 配置</Button>
          <Button
            onClick={() =>
              download('SKILL.md', codexSkillMarkdown(paths.directory?.trim() || '~/.taste-agent'))
            }
          >
            下载 Codex SKILL.md
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-3">
          <select aria-label="选择导出胶囊" className={`${inputClass} max-w-64`} value={capsule?.id ?? ''}
            onChange={(event) => setSelected(event.target.value)}>
            {!capsule && <option value="">暂无胶囊</option>}
            {capsules.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
          <Button disabled={!capsule} onClick={() => capsule && download('TASTE.md', tasteMarkdown(capsule, capsuleMembers))}>下载 TASTE.md</Button>
          <Button disabled={!capsule} onClick={() => capsule && download('SKILL.md', skillMarkdown(capsule, capsuleMembers))}>下载 SKILL.md</Button>
        </div>
      </div>
    </section>
  );
}
