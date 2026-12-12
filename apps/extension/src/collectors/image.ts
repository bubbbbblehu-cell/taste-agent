export const MAX_SHORT_EDGE = 768;
const WEBP_QUALITY = 0.8;

export interface CompressedImage {
  blob: Blob;
  width: number;
  height: number;
  blank: boolean;
}

const BLANK_SAMPLE_SIZE = 64;
const BLANK_CHANNEL_SPREAD = 2;

/**
 * Detects frames captured from an occluded/unpainted window, which come back
 * as one exact flat color. The threshold is deliberately strict: minimal sites
 * (white page, small text) must not be mistaken for blank frames, and a coarse
 * downscale would average their text away.
 */
function isMostlyBlank(bitmap: ImageBitmap): boolean {
  const size = BLANK_SAMPLE_SIZE;
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(bitmap, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  const min = [255, 255, 255];
  const max = [0, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const v = data[i + c];
      if (v < min[c]) min[c] = v;
      if (v > max[c]) max[c] = v;
    }
  }
  return [0, 1, 2].every((c) => max[c] - min[c] <= BLANK_CHANNEL_SPREAD);
}

/** Compresses a captured frame to WebP with the short edge capped at 768px. Works in the service worker. */
export async function compressToWebp(source: string | Blob): Promise<CompressedImage> {
  const input = typeof source === 'string' ? await (await fetch(source)).blob() : source;
  const bitmap = await createImageBitmap(input);
  try {
    const scale = Math.min(1, MAX_SHORT_EDGE / Math.min(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('OffscreenCanvas 2D context unavailable');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob({ type: 'image/webp', quality: WEBP_QUALITY });
    return { blob, width, height, blank: isMostlyBlank(bitmap) };
  } finally {
    bitmap.close();
  }
}
