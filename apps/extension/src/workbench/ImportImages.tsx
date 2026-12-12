import { useRef, useState } from 'react';
import { compressToWebp } from '../collectors/image';
import { mediaRecord, saveCapture } from '../collectors/saveAsset';
import { Button, Modal } from './ui';

const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

export function ImportImages({ onClose }: { onClose: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function importFiles(files: File[]): Promise<void> {
    setBusy(true);
    let saved = 0;
    let duplicates = 0;
    let failed = 0;
    for (const file of files) {
      try {
        if (!file.type.startsWith('image/') || file.size > MAX_IMAGE_BYTES) throw new Error('Unsupported image');
        const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
        const key = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
        const id = crypto.randomUUID();
        const record = mediaRecord(id, await compressToWebp(file));
        const result = await saveCapture({
          id, sourcePlatform: 'local', sourceEntry: 'quick_capture', sourcePath: ['本地图片'],
          mediaType: 'image', canonicalUrl: `local:image:${key}`, title: file.name,
          capturedAt: record.createdAt, localMedia: {}, capsuleIds: [], status: 'pending',
        }, [record]);
        if (result.duplicate) duplicates++;
        else saved++;
      } catch {
        failed++;
      }
    }
    setMessage(`已收录 ${saved} 张，重复 ${duplicates} 张，无法导入 ${failed} 张`);
    setBusy(false);
  }

  return (
    <Modal title="导入本地图片" onClose={onClose}
      footer={<span role="status" className="text-xs text-muted">{busy ? '正在压缩并保存…' : message}</span>}>
      <div className="rounded-md border border-dashed border-line p-7 text-center"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          if (!busy) void importFiles([...event.dataTransfer.files]);
        }}>
        <p className="mb-4 text-[13px] text-muted">把图片拖到这里，单张最多 30 MB。</p>
        <Button disabled={busy} onClick={() => picker.current?.click()}>选择图片</Button>
        <input ref={picker} hidden type="file" accept="image/*" multiple
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            event.currentTarget.value = '';
            if (files.length) void importFiles(files);
          }} />
      </div>
    </Modal>
  );
}
