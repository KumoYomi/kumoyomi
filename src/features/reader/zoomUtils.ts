export const MIN_READER_ZOOM = 25;
export const MAX_READER_ZOOM = 800;
export const KEYBOARD_ZOOM_STEP = 15;

export function clampReaderZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 100;
  return Math.max(MIN_READER_ZOOM, Math.min(MAX_READER_ZOOM, Math.round(zoom)));
}

/**
 * Steps zoom up or down proportionally (~15% per step, rounded to clean 5% increments)
 * so zooming feels equally responsive at 100%, 300%, and 800%, snapping cleanly to 100%
 * when crossing the baseline.
 */
export function stepReaderZoom(currentZoom: number, direction: 1 | -1): number {
  const cur = clampReaderZoom(currentZoom);
  if (direction > 0) {
    const scaled = Math.round((cur * 1.15) / 5) * 5;
    const candidate = Math.max(cur + (cur < 100 ? 10 : KEYBOARD_ZOOM_STEP), scaled);
    if (cur < 100 && candidate > 100) return 100;
    return clampReaderZoom(candidate);
  }
  const scaled = Math.round((cur / 1.15) / 5) * 5;
  const candidate = Math.min(cur - (cur <= 100 ? 10 : KEYBOARD_ZOOM_STEP), scaled);
  if (cur > 100 && candidate < 100) return 100;
  return clampReaderZoom(candidate);
}

/**
 * Converts a DOM WheelEvent delta into a smooth percentage delta for reader zoom.
 * Scales proportionally with currentZoom (>100%) so deep zoom up to 800% stays crisp and fast.
 */
export function computeWheelZoomDelta(
  deltaY: number,
  deltaMode: number,
  isModifierZoom: boolean,
  currentZoom = 100,
): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;
  const px = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 600 : deltaY;
  const baseFactor = isModifierZoom && Math.abs(px) < 40 ? 0.8 : 0.15;
  const zoomScale = Math.max(1, clampReaderZoom(currentZoom) / 100);
  const raw = -px * baseFactor * zoomScale;
  const maxStep = Math.max(25, Math.round(25 * zoomScale));
  return Math.max(-maxStep, Math.min(maxStep, raw));
}

/**
 * Computes the rendered strip column width in pixels for Webtoon mode when zoomed.
 * When webtoonWidth === 0 (full bleed), uses viewportWidth as the 100% baseline.
 */
export function computeWebtoonScaledWidth(
  webtoonWidth: number,
  viewportWidth: number,
  zoomPercent: number,
): number {
  const safeViewport = Math.max(320, viewportWidth);
  const baseWidth = webtoonWidth === 0 ? safeViewport : Math.min(webtoonWidth, safeViewport);
  return Math.max(160, Math.round(baseWidth * (clampReaderZoom(zoomPercent) / 100)));
}
