const BASE_COVER_WIDTH = 280;
const BASE_COVER_HEIGHT = 420;
const RESAMPLE_THRESHOLD_RATIO = 1.25;
const WEBP_QUALITY = 0.94;

export interface CoverTargetSize {
  width: number;
  height: number;
  shouldResample: boolean;
}

/**
 * Computes an aspect-preserving target resolution for manga cover cards and hero slots.
 * At DPR 1x -> max 280x420; at DPR 2x Retina -> max 560x840.
 * Leaves covers that are already close to display size untouched.
 */
export function computeCoverTargetSize(
  srcW: number,
  srcH: number,
  dpr = 1,
): CoverTargetSize {
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
    return { width: 0, height: 0, shouldResample: false };
  }

  const safeDpr = Number.isFinite(dpr) ? Math.min(Math.max(dpr, 1), 2) : 1;
  const maxW = Math.round(BASE_COVER_WIDTH * safeDpr);
  const maxH = Math.round(BASE_COVER_HEIGHT * safeDpr);

  const shouldResample =
    srcW > Math.round(maxW * RESAMPLE_THRESHOLD_RATIO) ||
    srcH > Math.round(maxH * RESAMPLE_THRESHOLD_RATIO);

  if (!shouldResample) {
    return { width: Math.round(srcW), height: Math.round(srcH), shouldResample: false };
  }

  const scale = Math.min(maxW / srcW, maxH / srcH);
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
    shouldResample: true,
  };
}

type DrawableCanvas = OffscreenCanvas | HTMLCanvasElement;
type DrawableCtx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

function createSurface(width: number, height: number): {
  canvas: DrawableCanvas;
  ctx: DrawableCtx;
} | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      return { canvas, ctx };
    }
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      return { canvas, ctx };
    }
  }
  return null;
}

function releaseCanvas(canvas: DrawableCanvas | null): void {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore cleanup errors
  }
}

async function canvasToBlob(canvas: DrawableCanvas, mimeType: string, quality?: number): Promise<Blob | null> {
  if ('convertToBlob' in canvas && typeof canvas.convertToBlob === 'function') {
    return await canvas.convertToBlob({ type: mimeType, quality });
  }
  return new Promise<Blob | null>((resolve) => {
    (canvas as HTMLCanvasElement).toBlob((b) => resolve(b), mimeType, quality);
  });
}

/**
 * Downscales oversized manga covers via progressive 50%-step mipmap averaging
 * to eliminate aliasing and broken thin black ink lines produced by single-pass browser downscaling.
 * Never mutates the original cached Blob; returns the original on unsupported formats or errors.
 */
export async function resampleCoverBlobForDisplay(
  blob: Blob,
  options?: { dpr?: number },
): Promise<Blob> {
  if (!blob || blob.size === 0) return blob;
  const type = (blob.type || '').toLowerCase();
  if (type === 'image/gif' || type === 'image/svg+xml') {
    return blob;
  }
  if (typeof createImageBitmap !== 'function') {
    return blob;
  }

  let bitmap: ImageBitmap | null = null;
  let currentCanvas: DrawableCanvas | null = null;
  let finalCanvas: DrawableCanvas | null = null;

  try {
    bitmap = await createImageBitmap(blob);
    const dpr =
      options?.dpr ??
      (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const target = computeCoverTargetSize(bitmap.width, bitmap.height, dpr);
    if (!target.shouldResample) {
      return blob;
    }

    let source: CanvasImageSource = bitmap;
    let curW = bitmap.width;
    let curH = bitmap.height;

    // Step down by at most 2x per pass (progressive mipmap pyramid)
    while (curW > target.width * 2 || curH > target.height * 2) {
      const nextW = Math.max(target.width, Math.round(curW / 2));
      const nextH = Math.max(target.height, Math.round(curH / 2));
      const stepSurface = createSurface(nextW, nextH);
      if (!stepSurface) {
        return blob;
      }
      stepSurface.ctx.drawImage(source, 0, 0, nextW, nextH);
      if (currentCanvas) {
        releaseCanvas(currentCanvas);
      }
      currentCanvas = stepSurface.canvas;
      source = stepSurface.canvas;
      curW = nextW;
      curH = nextH;
    }

    const targetSurface = createSurface(target.width, target.height);
    if (!targetSurface) {
      return blob;
    }
    finalCanvas = targetSurface.canvas;
    targetSurface.ctx.drawImage(source, 0, 0, target.width, target.height);

    let out = await canvasToBlob(finalCanvas, 'image/webp', WEBP_QUALITY).catch(() => null);
    // Firefox's canvas convertToBlob silently emits lossless PNG when image/webp is unsupported
    if (!out || out.size === 0 || out.type !== 'image/webp') {
      out = await canvasToBlob(finalCanvas, 'image/jpeg', 0.92).catch(() => null);
    }
    if (!out || out.size === 0) {
      out = await canvasToBlob(finalCanvas, 'image/png').catch(() => null);
    }
    return out && out.size > 0 ? out : blob;
  } catch {
    return blob;
  } finally {
    if (bitmap) {
      try {
        bitmap.close();
      } catch {
        // Ignore close errors
      }
    }
    releaseCanvas(currentCanvas);
    releaseCanvas(finalCanvas);
  }
}
