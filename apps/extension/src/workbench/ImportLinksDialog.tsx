import { useState } from 'react';
import { extractUrls, HttpUrlSchema, parseSocialPostUrl } from '@taste-agent/core';
import { enqueueLinks } from '../collectors/queueEntries';
import { kickBookmarkQueue } from '../messages';
import { Button, Modal, textareaClass } from './ui';

export function ImportLinksDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const links = extractUrls(text).filter((url) => HttpUrlSchema.safeParse(url).success);
  const supported = links.filter((url) => !parseSocialPostUrl(url));

  async function start(): Promise<void> {
    setBusy(true);
    try {
      const { queued, skipped } = await enqueueLinks(supported.map((url) => ({ url, sourceEntry: 'paste' })));
      if (queued) await kickBookmarkQueue();
      setMessage(`已入队 ${queued} 条，跳过重复 ${skipped} 条`);
      setText('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="粘贴链接" onClose={onClose} footer={
      <>
        <span className="text-xs text-muted" role="status">{message}</span>
        <Button variant="primary" disabled={busy || supported.length === 0} onClick={() => void start()}>
          加入队列
        </Button>
      </>
    }>
      <textarea aria-label="包含链接的文本" className={textareaClass} rows={6} value={text}
        onChange={(event) => { setText(event.target.value); setMessage(''); }}
        placeholder="粘贴包含网站或图片链接的文本" />
      <p className="mt-2 text-xs leading-5 text-muted">
        找到 {supported.length} 条可入队链接。
        {links.length > supported.length && ` ${links.length - supported.length} 条社媒帖子请在已登录的标签页收录。`}
      </p>
    </Modal>
  );
}
