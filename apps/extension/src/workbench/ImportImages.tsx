import { useRef, useState } from 'react';
import { compressToWebp } from '../collectors/image';
import { mediaRecord, saveCapture } from '../collectors/saveAsset';
import { extractLocalVideoStoryboard } from '../collectors/videoStoryboard';
import { Button, Modal } from './ui';

const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(file.name);
}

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
        const video = isVideoFile(file);
        if (!video && !file.type.startsWith('image/')) throw new Error('Unsupported file');
        if (file.size > (video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) throw new Error('File too large');

        const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
        const key = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
        const id = crypto.randomUUID();

        if (video) {
          const { cover, storyboard } = await extractLocalVideoStoryboard(file, 6);
          const coverRec = mediaRecord(id, cover, 0);
          const boardRec = mediaRecord(id, storyboard, 1);
          const result = await saveCapture(
            {
              id,
              sourcePlatform: 'local',
              sourceEntry: 'quick_capture',
              sourcePath: ['本地视频'],
              mediaType: 'video',
              canonicalUrl: `local:video:${key}`,
              title: file.name,
              capturedAt: coverRec.createdAt,
              localMedia: {},
              capsuleIds: [],
              status: 'pending',
            },
            [coverRec, boardRec]
          );
          if (result.duplicate) duplicates++;
          else saved++;
        } else {
          const record = mediaRecord(id, await compressToWebp(file));
          const result = await saveCapture(
            {
              id,
              sourcePlatform: 'local',
              sourceEntry: 'quick_capture',
              sourcePath: ['本地图片'],
              mediaType: 'image',
              canonicalUrl: `local:image:${key}`,
              title: file.name,
              capturedAt: record.createdAt,
              localMedia: {},
              capsuleIds: [],
              status: 'pending',
            },
            [record]
          );
          if (result.duplicate) duplicates++;
          else saved++;
        }
      } catch {
        failed++;
      }
    }
    setMessage(`已收录 ${saved} 条，重复 ${duplicates} 条，无法导入 ${failed} 条`);
    setBusy(false);
  }

  return (
    <Modal
      title="导入本地图片或视频"
      onClose={onClose}
      footer={<span role="status" className="text-xs text-muted">{busy ? '正在压缩/抽帧拼图并保存…' : message}</span>}
    >
      <div
        className="rounded-[3px] border border-dashed border-line-mid bg-sunken p-7 text-center"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          if (!busy) void importFiles([...event.dataTransfer.files]);
        }}
      >
        <p className="mb-4 text-[13px] leading-6 text-muted">
          拖入本地图片（≤ 30 MB）或视频片段（.mp4 / .mov / .webm，≤ 200 MB）。
          <br />
          视频会在本机自动均匀抽 6 帧拼成 1 张 Storyboard 图，不保存也不上传原视频。
        </p>
        <Button disabled={busy} onClick={() => picker.current?.click()}>
          选择图片或视频
        </Button>
        <input
          ref={picker}
          hidden
          type="file"
          accept="image/*,video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
          multiple
          onChange={(event) => {
            const files = [...(event.currentTarget.files ?? [])];
            event.currentTarget.value = '';
            if (files.length) void importFiles(files);
          }}
        />
      </div>
    </Modal>
  );
}
