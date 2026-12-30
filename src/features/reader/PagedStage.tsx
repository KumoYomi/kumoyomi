import { BookOpen, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import {
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
  type RefObject,
  type TouchEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AntiHotlinkImage } from '@/src/components/AntiHotlinkImage';
import { useTranslation } from '@/src/core/i18n';
import type { ChapterEntity, PageFitMode, ReadingDirection } from '@/src/core/types/manga';
import type { ParsedPageItem } from '@/src/core/types/source';
import { clampReaderZoom, computeWheelZoomDelta } from '@/src/features/reader/zoomUtils';

export interface PageDimensions {
  width: number;
  height: number;
}

const WIDE_SPREAD_RATIO = 1.15;

export function resolvePagedClickZone(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
): 'left' | 'center' | 'right' {
  if (rectWidth <= 0) return 'center';
  const centerBandWidth = Math.max(88, Math.min(rectWidth * 0.18, 180));
  const halfCenter = centerBandWidth / 2;
  const offset = clientX - (rectLeft + rectWidth / 2);
  if (offset < -halfCenter) return 'left';
  if (offset > halfCenter) return 'right';
  return 'center';
}

export function buildSmartSpreads(
  pages: ParsedPageItem[],
  options: {
    doubleOffset: boolean;
    autoSplitWideSpreads: boolean;
    pageDimensions: Record<number, PageDimensions>;
    isNarrowViewport: boolean;
  },
): ParsedPageItem[][] {
  if (pages.length === 0) return [];
  if (options.isNarrowViewport) {
    return pages.map((p) => [p]);
  }

  const isWide = (page: ParsedPageItem): boolean => {
    if (!options.autoSplitWideSpreads) return false;
    const dims = options.pageDimensions[page.index];
    return Boolean(dims && dims.height > 0 && dims.width / dims.height >= WIDE_SPREAD_RATIO);
  };

  const groups: ParsedPageItem[][] = [];
  let i = 0;

  if (options.doubleOffset && pages.length > 0) {
    groups.push([pages[0]!]);
    i = 1;
  }

  while (i < pages.length) {
    const first = pages[i]!;
    if (isWide(first)) {
      groups.push([first]);
      i += 1;
      continue;
    }

    const second = pages[i + 1];
    if (!second) {
      groups.push([first]);
      i += 1;
      continue;
    }

    if (isWide(second)) {
      groups.push([first]);
      i += 1;
      continue;
    }

    groups.push([first, second]);
    i += 2;
  }

  return groups;
}

function computePageSize(
  dims: PageDimensions | undefined,
  viewport: { width: number; height: number },
  fitMode: PageFitMode,
  zoomPercent: number,
  isDoublePair: boolean,
  doublePageGap: number,
  peerDims?: PageDimensions,
): { width: number; height: number } | null {
  if (!dims || dims.width <= 0 || dims.height <= 0) return null;

  const scale = zoomPercent / 100;
  const availW = Math.max(200, viewport.width);
  const availH = Math.max(200, viewport.height);

  if (isDoublePair && peerDims && peerDims.width > 0 && peerDims.height > 0) {
    // Normalize both pages to equal rendered height so open-book spreads align flush
    const netW = Math.max(240, availW - doublePageGap);
    const ratioSelf = dims.width / dims.height;
    const ratioPeer = peerDims.width / peerDims.height;
    const combinedRatio = ratioSelf + ratioPeer;

    let baseHeight: number;
    if (fitMode === 'contain') {
      baseHeight = Math.min(availH, netW / combinedRatio);
    } else if (fitMode === 'width') {
      baseHeight = netW / combinedRatio;
    } else if (fitMode === 'height') {
      baseHeight = availH;
    } else {
      // original 1:1
      return {
        width: Math.max(1, Math.round(dims.width * scale)),
        height: Math.max(1, Math.round(dims.height * scale)),
      };
    }

    const h = Math.max(1, Math.round(baseHeight * scale));
    const w = Math.max(1, Math.round(baseHeight * ratioSelf * scale));
    return { width: w, height: h };
  }

  const slotW = isDoublePair ? Math.max(120, (availW - doublePageGap) / 2) : availW;
  let baseRatio: number;
  if (fitMode === 'contain') {
    baseRatio = Math.min(slotW / dims.width, availH / dims.height);
  } else if (fitMode === 'width') {
    baseRatio = slotW / dims.width;
  } else if (fitMode === 'height') {
    baseRatio = availH / dims.height;
  } else {
    baseRatio = 1;
  }

  return {
    width: Math.max(1, Math.round(dims.width * baseRatio * scale)),
    height: Math.max(1, Math.round(dims.height * baseRatio * scale)),
  };
}

export interface PagedStageProps {
  chapterId: string;
  chapterTitle?: string;
  mangaTitle?: string;
  readerMode: 'single' | 'double';
  direction: ReadingDirection;
  pageFitMode: PageFitMode;
  zoomPercent: number;
  doublePageGap: number;
  pages: ParsedPageItem[];
  spreads: ParsedPageItem[][];
  currentPage: number;
  currentSpreadIndex: number;
  pageDimensions: Record<number, PageDimensions>;
  sourceBaseUrl?: string;
  isOfflineCached: boolean;
  showHud: boolean;
  drawerOpen: boolean;
  showEndCard: boolean;
  canGoPrev: boolean;
  canGoNext: boolean;
  prevChapter?: ChapterEntity;
  nextChapter?: ChapterEntity;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  captureZoomAnchorRef?: MutableRefObject<(() => void) | null>;
  onStep: (delta: number) => void;
  onZoomChange: (nextZoom: number) => void;
  onPageLoaded: (index: number, dims?: PageDimensions) => void;
  onToggleHud: () => void;
  onCloseDrawer: () => void;
  onDismissEndCard: () => void;
  onGoToChapter: (chapterId: string) => void;
  onBackToManga: () => void;
}

export function PagedStage({
  chapterId,
  chapterTitle,
  mangaTitle,
  readerMode,
  direction,
  pageFitMode,
  zoomPercent,
  doublePageGap,
  pages,
  spreads,
  currentPage,
  currentSpreadIndex,
  pageDimensions,
  sourceBaseUrl,
  isOfflineCached,
  showHud,
  drawerOpen,
  showEndCard,
  canGoPrev,
  canGoNext,
  prevChapter,
  nextChapter,
  scrollContainerRef,
  captureZoomAnchorRef,
  onStep,
  onZoomChange,
  onPageLoaded,
  onToggleHud,
  onCloseDrawer,
  onDismissEndCard,
  onGoToChapter,
  onBackToManga,
}: PagedStageProps) {
  const { t } = useTranslation();
  const scopeId = `chapter_${chapterId}`;

  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  const [isPanning, setIsPanning] = useState(false);

  const panStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);
  const centerTapTimerRef = useRef<number | null>(null);
  const touchSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const spreadContentRef = useRef<HTMLDivElement | null>(null);
  const wheelZoomAccumRef = useRef<number>(0);
  const zoomPercentRef = useRef<number>(zoomPercent);
  zoomPercentRef.current = zoomPercent;
  const pendingZoomAnchorRef = useRef<{
    relX: number;
    relY: number;
    vpX: number;
    vpY: number;
  } | null>(null);

  const captureZoomAnchor = useCallback(
    (clientX: number, clientY: number) => {
      const container = scrollContainerRef.current;
      const content = spreadContentRef.current;
      if (!container || !content) return;
      const containerRect = container.getBoundingClientRect();
      const contentRect = content.getBoundingClientRect();
      if (contentRect.width <= 0 || contentRect.height <= 0) return;
      pendingZoomAnchorRef.current = {
        relX: (clientX - contentRect.left) / contentRect.width,
        relY: (clientY - contentRect.top) / contentRect.height,
        vpX: clientX - containerRect.left,
        vpY: clientY - containerRect.top,
      };
    },
    [scrollContainerRef],
  );

  useEffect(() => {
    if (!captureZoomAnchorRef) return;
    captureZoomAnchorRef.current = () => {
      const c = scrollContainerRef.current;
      if (!c) return;
      const r = c.getBoundingClientRect();
      captureZoomAnchor(r.left + r.width / 2, r.top + r.height / 2);
    };
    return () => {
      captureZoomAnchorRef.current = null;
    };
  }, [captureZoomAnchorRef, captureZoomAnchor, scrollContainerRef]);

  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    if (!anchor) return;
    pendingZoomAnchorRef.current = null;
    const container = scrollContainerRef.current;
    const content = spreadContentRef.current;
    if (!container || !content) return;
    const containerRect = container.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const newClientX = contentRect.left + anchor.relX * contentRect.width;
    const newClientY = contentRect.top + anchor.relY * contentRect.height;
    const dx = newClientX - (containerRect.left + anchor.vpX);
    const dy = newClientY - (containerRect.top + anchor.vpY);
    if (Math.abs(dx) > 0.5) container.scrollLeft += dx;
    if (Math.abs(dy) > 0.5) container.scrollTop += dy;
  }, [zoomPercent, scrollContainerRef]);

  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    return () => {
      if (centerTapTimerRef.current !== null) {
        window.clearTimeout(centerTapTimerRef.current);
      }
    };
  }, []);

  // Reset scroll to top + reading edge on page/spread/chapter turn
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = 0;
    const raf = requestAnimationFrame(() => {
      const node = scrollContainerRef.current;
      if (!node) return;
      node.scrollTop = 0;
      if (direction === 'rtl') {
        node.scrollLeft = Math.max(0, node.scrollWidth - node.clientWidth);
      } else {
        node.scrollLeft = 0;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [chapterId, currentPage, currentSpreadIndex, showEndCard, direction, scrollContainerRef]);

  // Direct mouse-wheel zoom (and Ctrl/Cmd + wheel / trackpad pinch) anchored to cursor
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (showEndCard || drawerOpen) return;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (targetEl?.closest('[data-no-stage-tap]')) return;

      const isModifierZoom = e.ctrlKey || e.metaKey;
      // Let horizontal two-finger trackpad panning work naturally when zoomed in
      if (!isModifierZoom && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        return;
      }

      // In width/original fit modes with vertical overflow, allow normal wheel scrolling unless Ctrl/Cmd is held
      if (
        !isModifierZoom &&
        (pageFitMode === 'width' || pageFitMode === 'original') &&
        el.scrollHeight > el.clientHeight + 2
      ) {
        return;
      }

      e.preventDefault();
      const current = zoomPercentRef.current;
      const rawDelta = computeWheelZoomDelta(e.deltaY, e.deltaMode, isModifierZoom, current);
      if (rawDelta === 0) return;

      wheelZoomAccumRef.current += rawDelta;
      const step = Math.trunc(wheelZoomAccumRef.current);
      if (step === 0) return;
      wheelZoomAccumRef.current -= step;

      const next = clampReaderZoom(current + step);
      if (next === current) {
        wheelZoomAccumRef.current = 0;
        return;
      }

      captureZoomAnchor(e.clientX, e.clientY);
      zoomPercentRef.current = next;
      onZoomChange(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [scrollContainerRef, showEndCard, drawerOpen, captureZoomAnchor, onZoomChange]);

  const activePages = useMemo<ParsedPageItem[]>(() => {
    if (readerMode === 'double') {
      return spreads[currentSpreadIndex] ?? [];
    }
    const p = pages[currentPage];
    return p ? [p] : [];
  }, [readerMode, spreads, currentSpreadIndex, pages, currentPage]);

  const isDoublePair = readerMode === 'double' && activePages.length === 2;
  const isRtl = direction === 'rtl';

  const isOverflowing = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return false;
    return el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2;
  }, [scrollContainerRef]);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (showEndCard || e.pointerType !== 'mouse' || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a, input, select, [data-no-stage-tap]')) {
      return;
    }
    if (!isOverflowing()) return;
    const el = scrollContainerRef.current;
    if (!el) return;

    e.preventDefault();
    panStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: el.scrollLeft,
      startTop: el.scrollTop,
      moved: false,
    };
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan || !pan.active || pan.pointerId !== e.pointerId) return;
    const dx = e.clientX - pan.startX;
    const dy = e.clientY - pan.startY;
    if (!pan.moved && Math.hypot(dx, dy) > 4) {
      pan.moved = true;
      setIsPanning(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic capture failures
      }
    }
    if (pan.moved && scrollContainerRef.current) {
      scrollContainerRef.current.scrollLeft = pan.startLeft - dx;
      scrollContainerRef.current.scrollTop = pan.startTop - dy;
    }
  };

  const endPan = (e: PointerEvent<HTMLDivElement>) => {
    const pan = panStateRef.current;
    if (!pan) return;
    if (pan.moved) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 80);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
    }
    panStateRef.current = null;
    setIsPanning(false);
  };

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (showEndCard || zoomPercent !== 100 || e.touches.length !== 1) {
      touchSwipeRef.current = null;
      return;
    }
    const el = scrollContainerRef.current;
    if (el && el.scrollWidth > el.clientWidth + 4) {
      touchSwipeRef.current = null;
      return;
    }
    const touch = e.touches[0]!;
    touchSwipeRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchSwipeRef.current;
    touchSwipeRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const touch = e.changedTouches[0]!;
    const dx = touch.clientX - start.x;
    const dy = touch.clientY - start.y;
    if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      suppressNextClickRef.current = true;
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 280);
      if (dx < 0) {
        onStep(isRtl ? -1 : 1);
      } else {
        onStep(isRtl ? 1 : -1);
      }
    }
  };

  const handleStageClick = (e: MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if ((e.target as HTMLElement).closest('button, a, input, select, [data-no-stage-tap]')) {
      return;
    }
    if (typeof window !== 'undefined' && window.getSelection()?.toString()) {
      return;
    }

    // If settings drawer is open, first tap ONLY closes the drawer
    if (drawerOpen) {
      onCloseDrawer();
      return;
    }

    if (showEndCard) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const zone = resolvePagedClickZone(e.clientX, rect.left, rect.width);

    if (zone === 'left') {
      onStep(isRtl ? 1 : -1);
    } else if (zone === 'right') {
      onStep(isRtl ? -1 : 1);
    } else {
      if (centerTapTimerRef.current !== null) {
        window.clearTimeout(centerTapTimerRef.current);
      }
      centerTapTimerRef.current = window.setTimeout(() => {
        centerTapTimerRef.current = null;
        onToggleHud();
      }, 210);
    }
  };

  const handleStageDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (showEndCard || drawerOpen) return;
    if ((e.target as HTMLElement).closest('button, a, input, select, [data-no-stage-tap]')) {
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const zone = resolvePagedClickZone(e.clientX, rect.left, rect.width);
    // Only toggle 100% <-> 175% zoom inside the center zone so fast side double-clicks turn 2 pages
    if (zone === 'center') {
      if (centerTapTimerRef.current !== null) {
        window.clearTimeout(centerTapTimerRef.current);
        centerTapTimerRef.current = null;
      }
      captureZoomAnchor(e.clientX, e.clientY);
      onZoomChange(zoomPercent === 100 ? 175 : 100);
    }
  };

  const fallbackFitClass = (doublePair: boolean): string => {
    if (pageFitMode === 'width') {
      return doublePair
        ? 'w-[50vw] h-auto max-w-none object-contain'
        : 'w-screen h-auto max-w-none object-contain';
    }
    if (pageFitMode === 'height') {
      return 'h-dvh w-auto max-w-none object-contain';
    }
    if (pageFitMode === 'original') {
      return 'max-w-none max-h-none w-auto h-auto';
    }
    return doublePair
      ? 'max-h-dvh max-w-[50vw] w-auto h-auto object-contain'
      : 'max-h-dvh max-w-[100vw] w-auto h-auto object-contain';
  };

  const leftDisabled = isRtl ? !canGoNext : !canGoPrev;
  const rightDisabled = isRtl ? !canGoPrev : !canGoNext;

  return (
    <div
      ref={scrollContainerRef}
      data-paged-stage="true"
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onClick={handleStageClick}
      onDoubleClick={handleStageDoubleClick}
      className={`relative flex h-dvh w-screen select-none overflow-auto bg-[var(--ky-reader-bg)] ${
        isPanning
          ? 'cursor-grabbing'
          : zoomPercent > 100 || pageFitMode === 'original'
            ? 'cursor-grab'
            : 'cursor-pointer'
      }`}
    >
      {/* Desktop Left Edge Chevron (hidden when !showHud, subtle edge hover on desktop) */}
      {!showEndCard && (
        <div
          className="group pointer-events-auto fixed left-0 top-1/2 z-20 hidden h-44 w-16 -translate-y-1/2 items-center justify-start pl-3 md:flex"
        >
          <button
            type="button"
            disabled={leftDisabled}
            onClick={(e) => {
              e.stopPropagation();
              onStep(isRtl ? 1 : -1);
            }}
            aria-label={isRtl ? t('reader.nextPageTooltip') : t('reader.prevPageTooltip')}
            title={`${isRtl ? t('reader.nextPageTooltip') : t('reader.prevPageTooltip')} (←)`}
            className={`inline-flex rounded-full border border-white/15 bg-slate-900/80 p-3 text-slate-100 shadow-lg backdrop-blur transition hover:border-[var(--ky-accent-ring)] hover:bg-[var(--ky-accent)] disabled:pointer-events-none disabled:opacity-0 ${
              showHud
                ? 'opacity-85 group-hover:opacity-100'
                : 'opacity-0 group-hover:opacity-90 focus-visible:opacity-100'
            }`}
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        </div>
      )}

      {/* Desktop Right Edge Chevron */}
      {!showEndCard && (
        <div
          className="group pointer-events-auto fixed right-0 top-1/2 z-20 hidden h-44 w-16 -translate-y-1/2 items-center justify-end pr-3 md:flex"
        >
          <button
            type="button"
            disabled={rightDisabled}
            onClick={(e) => {
              e.stopPropagation();
              onStep(isRtl ? -1 : 1);
            }}
            aria-label={isRtl ? t('reader.prevPageTooltip') : t('reader.nextPageTooltip')}
            title={`${isRtl ? t('reader.prevPageTooltip') : t('reader.nextPageTooltip')} (→)`}
            className={`inline-flex rounded-full border border-white/15 bg-slate-900/80 p-3 text-slate-100 shadow-lg backdrop-blur transition hover:border-[var(--ky-accent-ring)] hover:bg-[var(--ky-accent)] disabled:pointer-events-none disabled:opacity-0 ${
              showHud
                ? 'opacity-85 group-hover:opacity-100'
                : 'opacity-0 group-hover:opacity-90 focus-visible:opacity-100'
            }`}
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>
      )}

      {/* Safe m-auto wrapper: centers when fitting, never clips top/left when zoomed > 100% */}
      <div className="m-auto flex shrink-0 items-center justify-center">
        {showEndCard ? (
          <div
            data-no-stage-tap="true"
            className="mx-4 w-[min(92vw,460px)] rounded-2xl border border-white/12 bg-[#0c101d]/95 p-7 text-center shadow-2xl backdrop-blur-xl"
          >
            <p className="text-[11px] font-semibold uppercase tracking-widest text-[var(--ky-accent-text)]">
              {t('reader.endOfChapter')}
            </p>
            {chapterTitle && (
              <h2 className="mt-1.5 text-lg font-bold text-white">{chapterTitle}</h2>
            )}
            {mangaTitle && (
              <p className="mt-0.5 text-xs text-slate-400">{mangaTitle}</p>
            )}

            <div className="mt-6 flex flex-col gap-2.5">
              {nextChapter ? (
                <>
                  <button
                    type="button"
                    title={nextChapter.title}
                    onClick={() => onGoToChapter(nextChapter.id)}
                    className="ky-btn-primary inline-flex w-full items-center justify-center gap-2 rounded-full px-5 py-3 text-sm font-semibold"
                  >
                    <span className="truncate">
                      {t('reader.nextChapterCta', { title: nextChapter.title })}
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0" />
                  </button>
                  <p className="text-[11px] text-slate-400">{t('reader.pressNextHint')}</p>
                </>
              ) : (
                <p className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 text-xs text-slate-300">
                  {t('reader.noNextChapter')}
                </p>
              )}

              <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={onDismissEndCard}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] px-4 py-2 text-xs font-medium text-slate-100 transition hover:bg-white/[0.15] hover:text-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('reader.backToLastPage')}
                </button>

                {prevChapter && (
                  <button
                    type="button"
                    onClick={() => onGoToChapter(prevChapter.id)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] px-4 py-2 text-xs font-medium text-slate-100 transition hover:bg-white/[0.15] hover:text-white"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    {t('reader.prevChapterCta')}
                  </button>
                )}

                <button
                  type="button"
                  onClick={onBackToManga}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] px-4 py-2 text-xs font-medium text-slate-100 transition hover:bg-white/[0.15] hover:text-white"
                >
                  <BookOpen className="h-3.5 w-3.5" />
                  {t('reader.backToManga')}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div
            ref={spreadContentRef}
            style={isDoublePair ? { gap: `${doublePageGap}px` } : undefined}
            className={`flex flex-nowrap items-center justify-center ${
              isDoublePair && isRtl ? 'flex-row-reverse' : 'flex-row'
            }`}
          >
            {activePages.map((p, slotIdx) => {
              const dims = pageDimensions[p.index];
              const peerPage = isDoublePair ? activePages[slotIdx === 0 ? 1 : 0] : undefined;
              const peerDims = peerPage ? pageDimensions[peerPage.index] : undefined;

              const computed = computePageSize(
                dims,
                viewport,
                pageFitMode,
                zoomPercent,
                isDoublePair,
                doublePageGap,
                peerDims,
              );

              // Spine flush alignment when doublePageGap === 0
              const spineAlignClass =
                isDoublePair && doublePageGap === 0
                  ? isRtl
                    ? slotIdx === 0
                      ? 'object-left'
                      : 'object-right'
                    : slotIdx === 0
                      ? 'object-right'
                      : 'object-left'
                  : 'object-center';

              const imgClass = computed
                ? `block h-full w-full object-contain ${spineAlignClass}`
                : `${fallbackFitClass(isDoublePair)} ${spineAlignClass}`;

              return (
                <div
                  key={`${chapterId}:${p.index}`}
                  style={
                    computed
                      ? { width: `${computed.width}px`, height: `${computed.height}px` }
                      : undefined
                  }
                  className="flex shrink-0 items-center justify-center"
                >
                  <AntiHotlinkImage
                    src={p.imageUrl}
                    referer={p.headers?.Referer || sourceBaseUrl}
                    scopeId={scopeId}
                    chapterId={chapterId}
                    offlineChapterId={isOfflineCached ? chapterId : undefined}
                    pageIndex={p.index}
                    eager
                    alt={t('reader.pageAlt', { num: p.index + 1 })}
                    loadingLabel={t('reader.loadingPage', { num: p.index + 1 })}
                    priority="high"
                    showRetry
                    onImageLoad={(loadedDims) => onPageLoaded(p.index, loadedDims)}
                    placeholderClassName={
                      isDoublePair
                        ? 'h-[72dvh] w-[44vw] max-w-[540px] rounded-xl'
                        : 'h-[75dvh] w-[min(92vw,720px)] rounded-xl'
                    }
                    className={imgClass}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
