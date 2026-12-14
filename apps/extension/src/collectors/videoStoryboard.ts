import { compressToWebp, type CompressedImage } from './image';

const GAP = 4;
const TARGET_CELL_LONG = 420;

/**
 * Stitches 2–8 chronological video frames into a single numbered Storyboard WebP
 * (short edge <= 768px) so multimodal analysis reads motion & pacing for ~1 image's tokens.
 */
export async function composeStoryboard(frameBlobs: Blob[], cols = 3): Promise<CompressedImage> {
  if (frameBlobs.length === 0) throw new Error('没有可用的视频帧');
  const bitmaps = await Promise.all(frameBlobs.slice(0, 8).map((blob) => createImageBitmap(blob)));
  try {
    const sample = bitmaps[0];
    const ratio = sample.width / Math.max(1, sample.height);
    const cellW = ratio >= 1 ? TARGET_CELL_LONG : Math.max(180, Math.round(TARGET_CELL_LONG * ratio));
    const cellH = ratio >= 1 ? Math.max(180, Math.round(TARGET_CELL_LONG / ratio)) : TARGET_CELL_LONG;

    const actualCols = Math.min(cols, bitmaps.length);
    const rows = Math.ceil(bitmaps.length / actualCols);
    const width = actualCols * cellW + (actualCols + 1) * GAP;
    const height = rows * cellH + (rows + 1) * GAP;

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法合成视频拼图');

    ctx.fillStyle = '#141312';
    ctx.fillRect(0, 0, width, height);

    bitmaps.forEach((bitmap, index) => {
      const col = index % actualCols;
      const row = Math.floor(index / actualCols);
      const x = GAP + col * (cellW + GAP);
      const y = GAP + row * (cellH + GAP);

      // Fit frame into cell without stretching (letterbox on dark background if aspect differs).
      const scale = Math.min(cellW / bitmap.width, cellH / bitmap.height);
      const drawW = Math.round(bitmap.width * scale);
      const drawH = Math.round(bitmap.height * scale);
      const dx = x + Math.floor((cellW - drawW) / 2);
      const dy = y + Math.floor((cellH - drawH) / 2);
      ctx.drawImage(bitmap, dx, dy, drawW, drawH);

      // Subtle chronological frame index badge (1..N).
      const label = String(index + 1);
      ctx.fillStyle = 'rgba(20, 19, 18, 0.72)';
      ctx.fillRect(x + 6, y + 6, 22, 20);
      ctx.fillStyle = '#fbfaf8';
      ctx.font = '600 12px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x + 17, y + 16);
    });

    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
    return await compressToWebp(blob);
  } finally {
    for (const bitmap of bitmaps) bitmap.close();
  }
}

function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('视频解码失败'));
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve();
    }, 4_000);
    const cleanup = () => {
      window.clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    video.currentTime = Math.max(0, timeSec);
  });
}

/**
 * Samples evenly spaced frames from a local video File directly in the browser,
 * returning a cover WebP plus a single numbered 6-frame Storyboard WebP.
 * Never persists or uploads the raw video file.
 */
export async function extractLocalVideoStoryboard(
  file: File,
  frameCount = 6
): Promise<{ cover: CompressedImage; storyboard: CompressedImage }> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('读取视频超时')), 12_000);
      video.addEventListener(
        'loadeddata',
        () => {
          window.clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
      video.addEventListener(
        'error',
        () => {
          window.clearTimeout(timer);
          reject(new Error('浏览器无法解码此视频格式'));
        },
        { once: true }
      );
      video.load();
    });

    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) throw new Error('视频没有可用画面');

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const count = duration < 1.5 ? Math.min(3, frameCount) : frameCount;
    const timestamps = Array.from({ length: count }, (_, i) => {
      if (count === 1) return Math.min(duration * 0.2, duration);
      const frac = 0.08 + (0.84 * i) / (count - 1);
      return Math.min(duration - 0.05, Math.max(0, duration * frac));
    });

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法截取视频帧');

    const frames: Blob[] = [];
    for (const t of timestamps) {
      await seekVideo(video, t);
      ctx.drawImage(video, 0, 0, width, height);
      frames.push(await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 }));
    }

    const cover = await compressToWebp(frames[0]);
    const storyboard = await composeStoryboard(frames, 3);
    return { cover, storyboard };
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
