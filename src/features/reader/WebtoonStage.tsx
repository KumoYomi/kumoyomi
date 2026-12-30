import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Loader2,
  RotateCcw,
} from 'lucide-react';
import {
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { AntiHotlinkImage } from '@/src/components/AntiHotlinkImage';
import { CloudflareBanner } from '@/src/components/CloudflareBanner';
import { useTranslation } from '@/src/core/i18n';
import type { TranslationKey } from '@/src/core/i18n/types';
import type { ChapterEntity } from '@/src/core/types/manga';
import type { ParsedPageItem } from '@/src/core/types/source';
import {
  clampReaderZoom,
  computeWebtoonScaledWidth,
  computeWheelZoomDelta,
} from '@/src/features/reader/zoomUtils';

export interface WebtoonChapterSegment {
  chapterId: string;
  chapterTitle: string;
  sourceChapterUrl: string;
  pages: ParsedPageItem[];
  isOfflineCached: boolean;
  status: 'loading' | 'ready' | 'error' | 'cloudflare';
  errorMessage?: string;
  cfUrl?: string;
  cfProbeUrl?: string;
  /** True when prepended above an already-open chapter so trailing pages load eagerly first. */
  prepended?: boolean;
}

interface LazyWebtoonStripProps {
  chapterId: string;
  page: ParsedPageItem;
  index: number;
  referer?: string;
  scopeId: string;
  offlineChapterId?: string;
  eagerInitial: boolean;
  forceLoad: boolean;
  seamless: boolean;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
  registerRef: (el: HTMLDivElement | null) => void;
  onImageLoad: (chapterId: string, index: number, dims?: { width: number; height: number }) => void;
}

function LazyWebtoonStrip({
  chapterId,
  page,
  index,
  referer,
  scopeId,
  offlineChapterId,
  eagerInitial,
  forceLoad,
  seamless,
  t,
  registerRef,
  onImageLoad,
}: LazyWebtoonStripProps) {
  const [shouldLoad, setShouldLoad] = useState(eagerInitial || forceLoad);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (forceLoad && !shouldLoad) {
      setShouldLoad(true);
    }
  }, [forceLoad, shouldLoad]);

  useEffect(() => {
    if (shouldLoad) return;
    const node = containerRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: '1200px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [shouldLoad]);

  const placeholderStyle = seamless
    ? 'mx-auto min-h-[65dvh] w-full border-0 rounded-none'
    : 'mx-auto min-h-[65dvh] w-full rounded-lg';

  return (
    <div
      ref={(el) => {
        containerRef.current = el;
        registerRef(el);
      }}
      data-chapter-id={chapterId}
      data-page-index={index}
      className="webtoon-page-item w-full"
    >
      {shouldLoad ? (
        <AntiHotlinkImage
          src={page.imageUrl}
          referer={referer}
          scopeId={scopeId}
          chapterId={chapterId}
          offlineChapterId={offlineChapterId}
          pageIndex={page.index}
          eager={eagerInitial || forceLoad}
          alt={t('reader.pageAlt', { num: index + 1 })}
          loadingLabel={t('reader.loadingPage', { num: index + 1 })}
          priority="high"
          showRetry
          onImageLoad={(dims) => onImageLoad(chapterId, index, dims)}
          placeholderClassName={placeholderStyle}
          className="mx-auto block w-full object-contain"
        />
      ) : (
        <div
          className={`mx-auto flex min-h-[65dvh] w-full flex-col items-center justify-center gap-2 bg-slate-950/70 text-slate-500 ${
            seamless ? 'border-0 rounded-none' : 'rounded-lg border border-white/10'
          }`}
        >
          <Loader2 className="h-5 w-5 animate-spin opacity-60" />
          <span className="text-xs">{t('reader.pagePlaceholder', { num: index + 1 })}</span>
        </div>
      )}
    </div>
  );
}

export interface WebtoonStageProps {
  sessionKey: string;
  segments: WebtoonChapterSegment[];
  activeChapterId: string;
  mangaTitle?: string;
  sourceName?: string;
  sourceBaseUrl?: string;
  webtoonWidth: number;
  webtoonGap: number;
  zoomPercent: number;
  continuousWebtoon: boolean;
  currentPage: number;
  seekTargetRef: MutableRefObject<{ chapterId: string; index: number; expiresAt: number } | null>;
  scrollToPageRef: MutableRefObject<((chapterId: string, index: number) => void) | null>;
  capturePrependAnchorRef: MutableRefObject<(() => void) | null>;
  captureZoomAnchorRef: MutableRefObject<(() => void) | null>;
  drawerOpen: boolean;
  prevBeforeFirstChapter?: ChapterEntity;
  nextAfterLastChapter?: ChapterEntity;
  loadingPrev: boolean;
  loadingNext: boolean;
  onActivePositionChange: (chapterId: string, pageIndex: number) => void;
  onZoomChange: (nextZoom: number) => void;
  onPageLoaded: (
    chapterId: string,
    index: number,
    dims?: { width: number; height: number },
  ) => void;
  onChapterReachedEnd: (chapterId: string, totalPages: number) => void;
  onRequestPrevChapter: () => void;
  onRequestNextChapter: () => void;
  onRetrySegment: (chapterId: string) => void;
  onToggleHud: () => void;
  onCloseDrawer: () => void;
  onGoToChapter: (chapterId: string) => void;
  onBackToManga: () => void;
  onProgrammaticScroll?: () => void;
}

export function WebtoonStage({
  sessionKey,
  segments,
  activeChapterId,
  mangaTitle,
  sourceName,
  sourceBaseUrl,
  webtoonWidth,
  webtoonGap,
  zoomPercent,
  continuousWebtoon,
  currentPage,
  seekTargetRef,
  scrollToPageRef,
  capturePrependAnchorRef,
  captureZoomAnchorRef,
  drawerOpen,
  prevBeforeFirstChapter,
  nextAfterLastChapter,
  loadingPrev,
  loadingNext,
  onActivePositionChange,
  onZoomChange,
  onPageLoaded,
  onChapterReachedEnd,
  onRequestPrevChapter,
  onRequestNextChapter,
  onRetrySegment,
  onToggleHud,
  onCloseDrawer,
  onGoToChapter,
  onBackToManga,
  onProgrammaticScroll,
}: WebtoonStageProps) {
  const { t } = useTranslation();
  const stripRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const segmentRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const loadedStripKeysRef = useRef<Set<string>>(new Set());
  const reachedEndChaptersRef = useRef<Set<string>>(new Set());
  const lastReportedPosRef = useRef<{ chapterId: string; pageIndex: number } | null>(null);
  const maxScrollYRef = useRef<number>(0);
  const prependCooldownUntilRef = useRef<number>(0);
  const appendCooldownUntilRef = useRef<number>(0);
  const pendingPrependAnchorRef = useRef<{ chapterId: string; topBefore: number } | null>(null);
  const prependStabilizeRef = useRef<{
    anchorChapterId: string;
    targetTop: number;
    expiresAt: number;
  } | null>(null);
  const prependResizeObserverRef = useRef<ResizeObserver | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const rafIdRef = useRef<number>(0);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280,
  );
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const panStateRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    scrollX: number;
    scrollY: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);
  const wheelZoomAccumRef = useRef<number>(0);
  const zoomPercentRef = useRef<number>(zoomPercent);
  zoomPercentRef.current = zoomPercent;
  const drawerOpenRef = useRef<boolean>(drawerOpen);
  drawerOpenRef.current = drawerOpen;
  const pendingZoomAnchorRef = useRef<{
    stripKey: string;
    relX: number;
    relY: number;
    vpX: number;
    vpY: number;
  } | null>(null);

  const onProgrammaticScrollRef = useRef(onProgrammaticScroll);
  onProgrammaticScrollRef.current = onProgrammaticScroll;
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const continuousRef = useRef(continuousWebtoon);
  continuousRef.current = continuousWebtoon;
  const loadingPrevRef = useRef(loadingPrev);
  loadingPrevRef.current = loadingPrev;
  const loadingNextRef = useRef(loadingNext);
  loadingNextRef.current = loadingNext;
  const hasPrevRef = useRef(Boolean(prevBeforeFirstChapter));
  hasPrevRef.current = Boolean(prevBeforeFirstChapter);
  const hasNextRef = useRef(Boolean(nextAfterLastChapter));
  hasNextRef.current = Boolean(nextAfterLastChapter);

  const isFullBleed = webtoonWidth === 0;
  const seamless = webtoonGap === 0;
  const scaledWidth = computeWebtoonScaledWidth(webtoonWidth, viewportWidth, zoomPercent);
  const isZoomedHorizontally = zoomPercent > 100 && scaledWidth > viewportWidth + 2;
  const firstSegmentId = segments[0]?.chapterId ?? '';
  const lastSegment = segments[segments.length - 1];

  useEffect(() => {
    const onResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const captureZoomAnchorAt = useCallback((clientX: number, clientY: number) => {
    let bestKey: string | null = null;
    let bestRect: DOMRect | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const [key, el] of stripRefs.current.entries()) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (rect.top <= clientY && rect.bottom >= clientY) {
        bestKey = key;
        bestRect = rect;
        break;
      }
      const dist = rect.top > clientY ? rect.top - clientY : clientY - rect.bottom;
      if (dist < bestDist) {
        bestDist = dist;
        bestKey = key;
        bestRect = rect;
      }
    }

    if (!bestKey || !bestRect) return;
    pendingZoomAnchorRef.current = {
      stripKey: bestKey,
      relX: (clientX - bestRect.left) / bestRect.width,
      relY: (clientY - bestRect.top) / bestRect.height,
      vpX: clientX,
      vpY: clientY,
    };
  }, []);

  useEffect(() => {
    captureZoomAnchorRef.current = () => {
      captureZoomAnchorAt(window.innerWidth / 2, window.innerHeight * 0.42);
    };
    return () => {
      captureZoomAnchorRef.current = null;
    };
  }, [captureZoomAnchorRef, captureZoomAnchorAt]);

  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    if (!anchor) return;
    pendingZoomAnchorRef.current = null;
    const el = stripRefs.current.get(anchor.stripKey);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const newX = rect.left + anchor.relX * rect.width;
    const newY = rect.top + anchor.relY * rect.height;
    const dx = newX - anchor.vpX;
    const dy = newY - anchor.vpY;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      onProgrammaticScrollRef.current?.();
      window.scrollBy(dx, dy);
    }
  }, [zoomPercent]);

  const clearPrependStabilization = useCallback(() => {
    prependStabilizeRef.current = null;
    if (prependResizeObserverRef.current) {
      prependResizeObserverRef.current.disconnect();
      prependResizeObserverRef.current = null;
    }
  }, []);

  const applyPrependStabilization = useCallback(() => {
    const stab = prependStabilizeRef.current;
    if (!stab) return;
    if (Date.now() > stab.expiresAt) {
      clearPrependStabilization();
      return;
    }
    const anchorEl = segmentRefs.current.get(stab.anchorChapterId);
    if (!anchorEl) {
      clearPrependStabilization();
      return;
    }
    const curTop = anchorEl.getBoundingClientRect().top;
    const diff = curTop - stab.targetTop;
    if (Math.abs(diff) > 0.5) {
      onProgrammaticScrollRef.current?.();
      window.scrollBy(0, diff);
    }
  }, [clearPrependStabilization]);

  // Reset tracking cleanly when starting a brand-new reading session
  useEffect(() => {
    stripRefs.current.clear();
    segmentRefs.current.clear();
    loadedStripKeysRef.current.clear();
    reachedEndChaptersRef.current.clear();
    lastReportedPosRef.current = null;
    maxScrollYRef.current = 0;
    pendingPrependAnchorRef.current = null;
    clearPrependStabilization();
    prependCooldownUntilRef.current = 0;
    appendCooldownUntilRef.current = 0;
    return () => {
      clearPrependStabilization();
    };
  }, [sessionKey, clearPrependStabilization]);

  // Register scroll-to-page imperative hook
  useEffect(() => {
    scrollToPageRef.current = (targetChapterId: string, targetIdx: number) => {
      onProgrammaticScrollRef.current?.();
      const el = stripRefs.current.get(`${targetChapterId}:${targetIdx}`);
      if (el) {
        el.scrollIntoView({ behavior: 'auto', block: 'start' });
      } else {
        segmentRefs.current.get(targetChapterId)?.scrollIntoView({
          behavior: 'auto',
          block: 'start',
        });
      }
    };
    return () => {
      scrollToPageRef.current = null;
    };
  }, [scrollToPageRef]);

  // Register scroll-anchor capture callback invoked synchronously before prepending a previous chapter
  useEffect(() => {
    capturePrependAnchorRef.current = () => {
      const first = segmentsRef.current[0];
      if (!first) return;
      const el = segmentRefs.current.get(first.chapterId);
      if (!el) return;
      pendingPrependAnchorRef.current = {
        chapterId: first.chapterId,
        topBefore: el.getBoundingClientRect().top,
      };
    };
    return () => {
      capturePrependAnchorRef.current = null;
    };
  }, [capturePrependAnchorRef]);

  // Compensate scroll position immediately in useLayoutEffect right after a chapter is prepended above,
  // and keep the anchor rock-solid via ResizeObserver while the prepended chapter's images decode.
  useLayoutEffect(() => {
    const anchor = pendingPrependAnchorRef.current;
    if (!anchor) return;
    if (segments[0]?.chapterId === anchor.chapterId) return;
    pendingPrependAnchorRef.current = null;

    const el = segmentRefs.current.get(anchor.chapterId);
    if (!el) return;
    const topAfter = el.getBoundingClientRect().top;
    const delta = topAfter - anchor.topBefore;
    if (Math.abs(delta) > 0.5) {
      onProgrammaticScrollRef.current?.();
      window.scrollBy(0, delta);
    }
    prependCooldownUntilRef.current = Date.now() + 450;

    clearPrependStabilization();
    prependStabilizeRef.current = {
      anchorChapterId: anchor.chapterId,
      targetTop: anchor.topBefore,
      expiresAt: Date.now() + 2000,
    };
    const prependedEl = segments[0] ? segmentRefs.current.get(segments[0].chapterId) : null;
    if (prependedEl && typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        applyPrependStabilization();
      });
      ro.observe(prependedEl);
      prependResizeObserverRef.current = ro;
    }
  }, [firstSegmentId, segments.length, applyPrependStabilization, clearPrependStabilization]);

  const detectVisibleAndBoundaries = useCallback(() => {
    rafIdRef.current = 0;
    const currentSegments = segmentsRef.current;
    if (currentSegments.length === 0) return;

    const currentScrollY = window.scrollY;
    if (currentScrollY > maxScrollYRef.current) {
      maxScrollYRef.current = currentScrollY;
    }

    const seek = seekTargetRef.current;
    if (seek && Date.now() < seek.expiresAt) {
      return;
    }
    seekTargetRef.current = null;

    const probeY = window.innerHeight * 0.42;
    let bestChapterId = currentSegments[0]!.chapterId;
    let bestPageIdx = 0;
    let bestSegIdx = 0;
    let bestDist = Number.POSITIVE_INFINITY;

    for (let sIdx = 0; sIdx < currentSegments.length; sIdx += 1) {
      const seg = currentSegments[sIdx]!;
      if (seg.status !== 'ready' || seg.pages.length === 0) continue;

      const segEl = segmentRefs.current.get(seg.chapterId);
      if (segEl) {
        const segRect = segEl.getBoundingClientRect();
        // Fast skip if this segment is strictly farther than an already-found closer strip
        const segDist =
          segRect.top > probeY
            ? segRect.top - probeY
            : segRect.bottom < probeY
              ? probeY - segRect.bottom
              : 0;
        if (segDist > bestDist) continue;
      }

      for (let i = 0; i < seg.pages.length; i += 1) {
        const el = stripRefs.current.get(`${seg.chapterId}:${i}`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= probeY && rect.bottom >= probeY) {
          bestChapterId = seg.chapterId;
          bestPageIdx = i;
          bestSegIdx = sIdx;
          bestDist = 0;
          break;
        }
        const dist =
          rect.top > probeY
            ? rect.top - probeY
            : rect.bottom < probeY
              ? probeY - rect.bottom
              : 0;
        if (dist < bestDist) {
          bestDist = dist;
          bestChapterId = seg.chapterId;
          bestPageIdx = i;
          bestSegIdx = sIdx;
        }
      }
      if (bestDist === 0) break;
    }

    const prevReported = lastReportedPosRef.current;
    if (
      !prevReported ||
      prevReported.chapterId !== bestChapterId ||
      prevReported.pageIndex !== bestPageIdx
    ) {
      lastReportedPosRef.current = { chapterId: bestChapterId, pageIndex: bestPageIdx };
      onActivePositionChange(bestChapterId, bestPageIdx);
    }

    // Mark each loaded chapter read once the bottom of its last strip enters / passes the viewport
    for (let sIdx = 0; sIdx < currentSegments.length; sIdx += 1) {
      const seg = currentSegments[sIdx]!;
      if (
        seg.status !== 'ready' ||
        seg.pages.length === 0 ||
        reachedEndChaptersRef.current.has(seg.chapterId)
      ) {
        continue;
      }

      const lastEl = stripRefs.current.get(`${seg.chapterId}:${seg.pages.length - 1}`);
      if (!lastEl) continue;
      const lastRect = lastEl.getBoundingClientRect();
      const lastBottomPassed = lastRect.bottom <= window.innerHeight + 160;
      const passedIntoLaterChapter = bestSegIdx > sIdx;
      const hasEnoughEvidence =
        seg.pages.length === 1
          ? loadedStripKeysRef.current.has(`${seg.chapterId}:0`) || currentScrollY > 30
          : passedIntoLaterChapter ||
            (bestChapterId === seg.chapterId && bestPageIdx >= seg.pages.length - 1) ||
            (lastRect.top <= window.innerHeight && lastBottomPassed);

      if (lastBottomPassed && hasEnoughEvidence) {
        reachedEndChaptersRef.current.add(seg.chapterId);
        onChapterReachedEnd(seg.chapterId, seg.pages.length);
      }
    }

    // Auto-append NEXT chapter when approaching bottom of the last loaded chapter
    if (
      continuousRef.current &&
      hasNextRef.current &&
      !loadingNextRef.current &&
      Date.now() >= appendCooldownUntilRef.current
    ) {
      const tail = currentSegments[currentSegments.length - 1];
      if (tail && tail.status === 'ready' && tail.pages.length > 0) {
        const docHeight = document.documentElement.scrollHeight;
        const nearBottom = currentScrollY + window.innerHeight >= docHeight - 1800;
        const nearLastPages =
          bestChapterId === tail.chapterId &&
          bestPageIdx >= Math.max(0, tail.pages.length - 3) &&
          (currentScrollY > 20 || tail.pages.length <= 3);

        if (nearBottom || nearLastPages) {
          appendCooldownUntilRef.current = Date.now() + 350;
          onRequestNextChapter();
        }
      }
    }

    // Auto-prepend PREVIOUS chapter when scrolling back up near top (after scrolling down earlier)
    if (
      continuousRef.current &&
      hasPrevRef.current &&
      !loadingPrevRef.current &&
      Date.now() >= prependCooldownUntilRef.current &&
      maxScrollYRef.current > 320 &&
      currentScrollY <= 220
    ) {
      const head = currentSegments[0];
      if (head && head.status === 'ready') {
        prependCooldownUntilRef.current = Date.now() + 500;
        onRequestPrevChapter();
      }
    }
  }, [
    onActivePositionChange,
    onChapterReachedEnd,
    onRequestNextChapter,
    onRequestPrevChapter,
    seekTargetRef,
  ]);

  const scheduleDetect = useCallback(() => {
    if (!rafIdRef.current) {
      rafIdRef.current = requestAnimationFrame(detectVisibleAndBoundaries);
    }
  }, [detectVisibleAndBoundaries]);

  // Re-run boundary checks when segments change (e.g., short chapter appended or initial load complete)
  useEffect(() => {
    if (segments.length === 0) return;
    scheduleDetect();
  }, [segments, continuousWebtoon, scheduleDetect]);

  useEffect(() => {
    if (segments.length === 0) return;

    const cancelSeekOnUserScroll = () => {
      seekTargetRef.current = null;
      clearPrependStabilization();
      scheduleDetect();
    };

    const onWheel = (e: WheelEvent) => {
      // Cmd (macOS) or Ctrl (Windows/Linux + trackpad pinch) + wheel zooms Webtoon cleanly
      if (e.ctrlKey || e.metaKey) {
        if (drawerOpenRef.current) return;
        const targetEl = e.target instanceof Element ? e.target : null;
        if (targetEl?.closest('[data-no-stage-tap]')) return;
        e.preventDefault();
        const current = zoomPercentRef.current;
        const rawDelta = computeWheelZoomDelta(e.deltaY, e.deltaMode, true, current);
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
        captureZoomAnchorAt(e.clientX, e.clientY);
        zoomPercentRef.current = next;
        onZoomChange(next);
        return;
      }

      cancelSeekOnUserScroll();
      // Active upward scroll while already at/near the top triggers previous chapter load immediately
      if (
        e.deltaY < -6 &&
        window.scrollY <= 120 &&
        continuousRef.current &&
        hasPrevRef.current &&
        !loadingPrevRef.current &&
        Date.now() >= prependCooldownUntilRef.current
      ) {
        const head = segmentsRef.current[0];
        if (head && head.status === 'ready') {
          prependCooldownUntilRef.current = Date.now() + 500;
          onRequestPrevChapter();
        }
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      touchStartYRef.current = e.touches[0]?.clientY ?? null;
    };

    const onTouchMove = (e: TouchEvent) => {
      cancelSeekOnUserScroll();
      const startY = touchStartYRef.current;
      const curY = e.touches[0]?.clientY;
      if (
        startY !== null &&
        curY !== undefined &&
        curY - startY > 44 &&
        window.scrollY <= 120 &&
        continuousRef.current &&
        hasPrevRef.current &&
        !loadingPrevRef.current &&
        Date.now() >= prependCooldownUntilRef.current
      ) {
        const head = segmentsRef.current[0];
        if (head && head.status === 'ready') {
          touchStartYRef.current = null;
          prependCooldownUntilRef.current = Date.now() + 500;
          onRequestPrevChapter();
        }
      }
    };

    const onTouchEnd = () => {
      touchStartYRef.current = null;
    };

    const onKeyScroll = (e: KeyboardEvent) => {
      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'PageUp' ||
        e.key === 'PageDown' ||
        e.key === ' '
      ) {
        clearPrependStabilization();
      }
    };

    window.addEventListener('scroll', scheduleDetect, { passive: true });
    window.addEventListener('resize', scheduleDetect, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('keydown', onKeyScroll, { passive: true });

    scheduleDetect();

    return () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = 0;
      }
      window.removeEventListener('scroll', scheduleDetect);
      window.removeEventListener('resize', scheduleDetect);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('keydown', onKeyScroll);
    };
  }, [
    segments.length,
    scheduleDetect,
    seekTargetRef,
    onRequestPrevChapter,
    clearPrependStabilization,
    captureZoomAnchorAt,
    onZoomChange,
  ]);

  const handleImageLoaded = useCallback(
    (segChapterId: string, loadedIdx: number, dims?: { width: number; height: number }) => {
      loadedStripKeysRef.current.add(`${segChapterId}:${loadedIdx}`);
      onPageLoaded(segChapterId, loadedIdx, dims);

      const stab = prependStabilizeRef.current;
      if (stab && segChapterId !== stab.anchorChapterId) {
        applyPrependStabilization();
      }

      const seek = seekTargetRef.current;
      if (
        seek &&
        Date.now() < seek.expiresAt &&
        seek.chapterId === segChapterId &&
        loadedIdx <= seek.index
      ) {
        onProgrammaticScrollRef.current?.();
        stripRefs.current
          .get(`${seek.chapterId}:${seek.index}`)
          ?.scrollIntoView({ behavior: 'auto', block: 'start' });
        return;
      }
      scheduleDetect();
    },
    [onPageLoaded, seekTargetRef, scheduleDetect, applyPrependStabilization],
  );

  const canDragPan =
    zoomPercent > 100 || isZoomedHorizontally;

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !canDragPan) return;
    if ((e.target as HTMLElement).closest('button, a, input, select, [data-no-stage-tap]')) {
      return;
    }
    e.preventDefault();
    panStateRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      scrollX: window.scrollX,
      scrollY: window.scrollY,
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
        // Ignore capture failure
      }
    }
    if (pan.moved) {
      window.scrollTo(pan.scrollX - dx, pan.scrollY - dy);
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
        // Ignore release error
      }
    }
    panStateRef.current = null;
    setIsPanning(false);
  };

  const handleCanvasClick = (e: MouseEvent<HTMLDivElement>) => {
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
    if (drawerOpen) {
      onCloseDrawer();
      return;
    }
    onToggleHud();
  };

  const showEndCardAtBottom = !continuousWebtoon || !nextAfterLastChapter;

  return (
    <div
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onClick={handleCanvasClick}
      className={`w-full select-none ${isPanning ? 'cursor-grabbing' : canDragPan ? 'cursor-grab' : ''}`}
    >
      {/* Subtle top previous-chapter trigger / loader when continuous scrolling is active */}
      {continuousWebtoon && prevBeforeFirstChapter && (
        <div
          data-no-stage-tap="true"
          style={{ overflowAnchor: 'none' }}
          className="mx-auto flex max-w-xl justify-center px-4 pb-3 pt-16"
        >
          {loadingPrev ? (
            <div className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/5 px-4 py-1.5 text-xs font-medium text-slate-300 backdrop-blur-sm">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ky-accent-text)]" />
              <span>{t('reader.loadingPrevChapter', { title: prevBeforeFirstChapter.title })}</span>
            </div>
          ) : (
            <button
              type="button"
              title={prevBeforeFirstChapter.title}
              onClick={onRequestPrevChapter}
              className="inline-flex max-w-[min(92vw,360px)] items-center gap-1.5 rounded-full border border-white/12 bg-white/5 px-4 py-1.5 text-xs font-medium text-slate-300 transition hover:border-white/25 hover:bg-white/10 hover:text-white"
            >
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--ky-accent-text)]" />
              <span className="truncate">
                {t('reader.loadPrevChapterBtn', { title: prevBeforeFirstChapter.title })}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Continuous vertical chapter segments */}
      <div className="w-full">
        {segments.map((seg, segIdx) => {
          const scopeId = `chapter_${seg.chapterId}`;
          const prevSeg = segIdx > 0 ? segments[segIdx - 1] : undefined;

          return (
            <div key={seg.chapterId} className="w-full">
              {/* Sleek Chapter Transition Divider between chained chapters */}
              {prevSeg && (
                <div
                  data-no-stage-tap="true"
                  data-chapter-divider={seg.chapterId}
                  className="mx-auto my-6 flex max-w-xl items-center gap-3 px-4"
                >
                  <div className="h-px flex-1 bg-gradient-to-r from-transparent via-white/15 to-white/20" />
                  <div className="rounded-full border border-white/12 bg-white/[0.04] px-3.5 py-1.5 text-center backdrop-blur-sm">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      {t('reader.endOfChapter')} · {prevSeg.chapterTitle}
                    </p>
                    <p className="text-xs font-semibold text-white">
                      {t('reader.chapterTransitionStart', { title: seg.chapterTitle })}
                    </p>
                  </div>
                  <div className="h-px flex-1 bg-gradient-to-l from-transparent via-white/15 to-white/20" />
                </div>
              )}

              <section
                ref={(el) => {
                  if (el) {
                    segmentRefs.current.set(seg.chapterId, el as HTMLDivElement);
                  } else {
                    segmentRefs.current.delete(seg.chapterId);
                  }
                }}
                data-chapter-segment={seg.chapterId}
                className="w-full"
              >
                {seg.status === 'loading' ? (
                  <div
                    data-no-stage-tap="true"
                    className="mx-auto flex min-h-[28dvh] max-w-xl flex-col items-center justify-center gap-2.5 px-4 py-8 text-xs text-slate-400"
                  >
                    <Loader2 className="h-6 w-6 animate-spin text-[var(--ky-accent)]" />
                    <span>{t('reader.loadingNextChapter', { title: seg.chapterTitle })}</span>
                  </div>
                ) : seg.status === 'cloudflare' && seg.cfUrl ? (
                  <div data-no-stage-tap="true" className="mx-auto max-w-xl px-4 py-8">
                    <CloudflareBanner
                      sourceName={sourceName ?? 'Source'}
                      url={seg.cfUrl}
                      probeUrl={seg.cfProbeUrl}
                      onRetry={() => onRetrySegment(seg.chapterId)}
                    />
                  </div>
                ) : seg.status === 'error' ? (
                  <div
                    data-no-stage-tap="true"
                    className="mx-auto flex max-w-lg flex-col items-center justify-center gap-3 px-4 py-8 text-center"
                  >
                    <div className="w-full rounded-2xl border border-rose-500/35 bg-rose-500/12 p-4 text-xs text-rose-200">
                      <p className="font-semibold text-white">{seg.chapterTitle}</p>
                      <p className="mt-1">{seg.errorMessage ?? t('reader.loadError')}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRetrySegment(seg.chapterId)}
                      className="ky-btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      {t('common.retry')}
                    </button>
                  </div>
                ) : (
                  <div
                    data-webtoon-column="true"
                    className={`mx-auto flex flex-col items-center ${
                      zoomPercent === 100 ? 'w-full' : ''
                    } ${isFullBleed || seamless ? 'px-0' : 'px-1.5 sm:px-3'}`}
                    style={
                      zoomPercent === 100
                        ? {
                            maxWidth: isFullBleed ? '100%' : `${webtoonWidth}px`,
                            gap: `${webtoonGap}px`,
                          }
                        : {
                            width: `${scaledWidth}px`,
                            maxWidth: 'none',
                            gap: `${webtoonGap}px`,
                          }
                    }
                  >
                    {seg.pages.map((p, idx) => {
                      const eagerInitial = seg.prepended
                        ? idx >= Math.max(0, seg.pages.length - 3)
                        : idx <= 2;
                      const forceLoad =
                        seg.chapterId === activeChapterId && Math.abs(idx - currentPage) <= 1;
                      const stripKey = `${seg.chapterId}:${idx}`;

                      return (
                        <LazyWebtoonStrip
                          key={stripKey}
                          chapterId={seg.chapterId}
                          page={p}
                          index={idx}
                          referer={p.headers?.Referer || sourceBaseUrl}
                          scopeId={scopeId}
                          offlineChapterId={seg.isOfflineCached ? seg.chapterId : undefined}
                          eagerInitial={eagerInitial}
                          forceLoad={forceLoad}
                          seamless={seamless}
                          t={t}
                          onImageLoad={handleImageLoaded}
                          registerRef={(el) => {
                            if (el) {
                              stripRefs.current.set(stripKey, el);
                            } else {
                              stripRefs.current.delete(stripKey);
                            }
                          }}
                        />
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          );
        })}
      </div>

      {/* Bottom continuous next-chapter loader / fallback trigger */}
      {continuousWebtoon && nextAfterLastChapter && lastSegment?.status === 'ready' && (
        <div
          data-no-stage-tap="true"
          className="mx-auto flex max-w-xl justify-center px-4 pb-20 pt-8"
        >
          {loadingNext ? (
            <div className="inline-flex items-center gap-2 rounded-full border border-white/12 bg-white/5 px-4 py-2 text-xs font-medium text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--ky-accent-text)]" />
              <span>{t('reader.loadingNextChapter', { title: nextAfterLastChapter.title })}</span>
            </div>
          ) : (
            <button
              type="button"
              title={nextAfterLastChapter.title}
              onClick={onRequestNextChapter}
              className="inline-flex max-w-[min(92vw,360px)] items-center gap-1.5 rounded-full border border-white/12 bg-white/5 px-4 py-2 text-xs font-medium text-slate-300 transition hover:border-white/25 hover:bg-white/10 hover:text-white"
            >
              <span className="truncate">
                {t('reader.nextChapterCta', { title: nextAfterLastChapter.title })}
              </span>
              <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            </button>
          )}
        </div>
      )}

      {/* Rich End-of-Series / End-of-Chapter card ONLY when continuous mode is off or at the genuine latest chapter */}
      {showEndCardAtBottom && lastSegment?.status === 'ready' && (
        <div data-no-stage-tap="true" className="mx-auto mt-10 max-w-xl px-4 pb-24">
          <div className="ky-reader-bar space-y-4 rounded-2xl border border-white/12 p-6 text-center shadow-2xl">
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-widest text-[var(--ky-accent-text)]">
                {t('reader.endOfChapter')}
              </p>
              {lastSegment.chapterTitle && (
                <h2 className="text-base font-bold text-white">{lastSegment.chapterTitle}</h2>
              )}
              {mangaTitle && <p className="text-xs text-slate-400">{mangaTitle}</p>}
            </div>

            {!nextAfterLastChapter && (
              <p className="text-xs text-slate-400">{t('reader.noNextChapter')}</p>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              {!continuousWebtoon && prevBeforeFirstChapter && (
                <button
                  type="button"
                  onClick={() => onGoToChapter(prevBeforeFirstChapter.id)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-slate-200 transition hover:border-white/25 hover:bg-white/10 hover:text-white"
                >
                  <ChevronLeft className="h-4 w-4" />
                  {t('reader.prevChapterCta')}
                </button>
              )}

              <button
                type="button"
                onClick={onBackToManga}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-slate-200 transition hover:border-white/25 hover:bg-white/10 hover:text-white"
              >
                <BookOpen className="h-4 w-4" />
                {t('reader.backToManga')}
              </button>

              {!continuousWebtoon && nextAfterLastChapter && (
                <button
                  type="button"
                  title={nextAfterLastChapter.title}
                  onClick={() => onGoToChapter(nextAfterLastChapter.id)}
                  className="ky-btn-primary inline-flex max-w-full items-center gap-1.5 rounded-xl px-5 py-2.5 text-xs font-semibold sm:max-w-[320px]"
                >
                  <span className="truncate">
                    {t('reader.nextChapterCta', { title: nextAfterLastChapter.title })}
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
