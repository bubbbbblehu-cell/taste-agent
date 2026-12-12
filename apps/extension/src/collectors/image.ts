export const MAX_SHORT_EDGE = 768;
const WEBP_QUALITY = 0.8;

export interface CompressedImage {
  blob: Blob;
  width: number;
  height: number;
  blank: boolean;
}

/**
 * Detects frames captured from an occluded/unpainted window, which come back
 * as a single flat color. Samples a 24×24 downscale and checks luminance spread.
 */
function isMostlyBlank(bitmap: ImageBitmap): boolean {
  const size = 24;
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(bitmap, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  let min = 255;
  let max = 0;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    if (lum < min) min = lum;
    if (lum > max) max = lum;
  }
  return max - min < 4;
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
