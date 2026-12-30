import { useLiveQuery } from 'dexie-react-hooks';
import { CircleHelp, Loader2, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { navigate, replaceHashSilently } from '@/src/app/router';
import { CloudflareBanner } from '@/src/components/CloudflareBanner';
import { DEFAULT_APP_SETTINGS, db, getOrCreateSettings } from '@/src/core/db/db';
import {
  clearMangaReadingPreferences,
  recordChapterProgress,
  resolveEffectiveReadingPrefs,
  setMangaReadingPreferences,
} from '@/src/core/db/mangaRepository';
import { runWithAutoCloudflarePopup } from '@/src/core/extension/cfAutoVerify';
import { useTranslation } from '@/src/core/i18n';
import { revokeScopeBlobUrls } from '@/src/core/image-loader/blobImageLoader';
import {
  countCachedPagesForList,
  getCachedChapterPageList,
  putCachedChapterPageList,
} from '@/src/core/image-loader/pageCache';
import { getOfflineChapterPages, removeOfflineChapter } from '@/src/core/offline/offlineCache';
import { sortChaptersAsc } from '@/src/core/parser/chapterOrder';
import { parserEngine } from '@/src/core/parser/engine';
import { CloudflareChallengeError } from '@/src/core/parser/httpClient';
import { applyThemeToDocument } from '@/src/core/theme/theme';
import type {
  AppSettings,
  ChapterEntity,
  PageFitMode,
  ReaderMode,
  ReadingDirection,
} from '@/src/core/types/manga';
import type { ParsedPageItem } from '@/src/core/types/source';
import {
  buildSmartSpreads,
  type PageDimensions,
  PagedStage,
} from '@/src/features/reader/PagedStage';
import { ReaderFooter } from '@/src/features/reader/ReaderFooter';
import { ReaderHeader } from '@/src/features/reader/ReaderHeader';
import { ReaderSettingsDrawer } from '@/src/features/reader/ReaderSettingsDrawer';
import { useChapterPreloader } from '@/src/features/reader/useChapterPreloader';
import {
  type WebtoonChapterSegment,
  WebtoonStage,
} from '@/src/features/reader/WebtoonStage';
import { clampReaderZoom, stepReaderZoom } from '@/src/features/reader/zoomUtils';

interface ReaderPageProps {
  mangaId: string;
  chapterId: string;
}

const FIT_ORDER: PageFitMode[] = ['contain', 'width', 'height', 'original'];
const MODE_ORDER: ReaderMode[] = ['webtoon', 'single', 'double'];

export function ReaderPage({ mangaId, chapterId }: ReaderPageProps) {
  const { t } = useTranslation();
  const mangaQuery = useLiveQuery(
    async () => ({
      requestedMangaId: mangaId,
      entity: await db.mangas.get(mangaId),
    }),
    [mangaId],
    null,
  );
  const mangaLoaded = mangaQuery?.requestedMangaId === mangaId;
  const manga = mangaLoaded ? mangaQuery.entity : undefined;
  const chapterQuery = useLiveQuery(
    async () => ({
      requestedId: chapterId,
      entity: (await db.chapters.get(chapterId)) ?? null,
    }),
    [chapterId],
    null,
  );
  const chapterLoaded = chapterQuery?.requestedId === chapterId;
  const chapter = chapterLoaded ? (chapterQuery.entity ?? undefined) : undefined;
  const source = useLiveQuery(
    async () => (chapter ? db.sources.get(chapter.sourceId) : undefined),
    [chapter?.sourceId],
  );
  const allChapters =
    useLiveQuery(
      async () =>
        chapter
          ? db.chapters
              .where('[mangaId+sourceId]')
              .equals([mangaId, chapter.sourceId])
              .toArray()
          : [],
      [mangaId, chapter?.sourceId],
      [],
    ) ?? [];
  const savedSettings = useLiveQuery(
    async () => {
      const row = await db.settings.get('default');
      return row ? { ...DEFAULT_APP_SETTINGS, ...row } : DEFAULT_APP_SETTINGS;
    },
    [],
    null,
  );
  const offlineMetas =
    useLiveQuery(
      () => db.offlineChapters.where('mangaId').equals(mangaId).toArray(),
      [mangaId],
      [],
    ) ?? [];
  const offlineChapterIds = useMemo(
    () => new Set(offlineMetas.map((m) => m.chapterId)),
    [offlineMetas],
  );

  useEffect(() => {
    if (!savedSettings) return;
    applyThemeToDocument(
      savedSettings.themeMode ?? 'midnight',
      savedSettings.accentColor ?? 'aurora',
      savedSettings.customAccentHex,
    );
  }, [savedSettings?.themeMode, savedSettings?.accentColor, savedSettings?.customAccentHex]);

  const [readerMode, setReaderMode] = useState<ReaderMode>(DEFAULT_APP_SETTINGS.readerMode);
  const [direction, setDirection] = useState<ReadingDirection>(
    DEFAULT_APP_SETTINGS.readingDirection,
  );
  const [pageFitMode, setPageFitMode] = useState<PageFitMode>(
    DEFAULT_APP_SETTINGS.pageFitMode ?? 'contain',
  );
  const [zoomPercent, setZoomPercent] = useState<number>(100);
  const [webtoonWidth, setWebtoonWidth] = useState<number>(DEFAULT_APP_SETTINGS.webtoonWidth);
  const [webtoonGap, setWebtoonGap] = useState<number>(DEFAULT_APP_SETTINGS.webtoonGap ?? 0);
  const [continuousWebtoon, setContinuousWebtoon] = useState<boolean>(
    DEFAULT_APP_SETTINGS.continuousWebtoon ?? true,
  );
  const [doubleOffset, setDoubleOffset] = useState<boolean>(
    DEFAULT_APP_SETTINGS.doublePageOffset,
  );
  const [doublePageGap, setDoublePageGap] = useState<number>(
    DEFAULT_APP_SETTINGS.doublePageGap ?? 0,
  );
  const [autoSplitWideSpreads, setAutoSplitWideSpreads] = useState<boolean>(
    DEFAULT_APP_SETTINGS.autoSplitWideSpreads ?? true,
  );
  const [preloadCount, setPreloadCount] = useState<number>(DEFAULT_APP_SETTINGS.preloadPagesCount);
  const [autoHideHud, setAutoHideHud] = useState<boolean>(
    DEFAULT_APP_SETTINGS.autoHideHud ?? true,
  );
  const [showFloatingPagePill, setShowFloatingPagePill] = useState<boolean>(
    DEFAULT_APP_SETTINGS.showFloatingPagePill ?? true,
  );
  const settingsInitializedRef = useRef(false);
  const modeInitializedMangaIdRef = useRef<string | null>(null);

  const [navEpoch, setNavEpoch] = useState<number>(0);
  const [activeChapterId, setActiveChapterId] = useState<string>(chapterId);
  const [webtoonSegments, setWebtoonSegments] = useState<WebtoonChapterSegment[]>([]);
  const [webtoonSessionKey, setWebtoonSessionKey] = useState<string>('');
  const [loadingPrevChapter, setLoadingPrevChapter] = useState<boolean>(false);
  const [loadingNextChapter, setLoadingNextChapter] = useState<boolean>(false);

  const [pages, setPages] = useState<ParsedPageItem[]>([]);
  const [pageDimensions, setPageDimensions] = useState<Record<number, PageDimensions>>({});
  const [isOfflineCached, setIsOfflineCached] = useState<boolean>(false);
  const [loadingPages, setLoadingPages] = useState<boolean>(true);
  const [pageError, setPageError] = useState<
    | { kind: 'cloudflare'; url: string; probeUrl?: string }
    | { kind: 'error'; message: string }
    | null
  >(null);

  const [currentPage, setCurrentPage] = useState<number>(0);
  const [showHud, setShowHud] = useState<boolean>(true);
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [chapterMenuOpen, setChapterMenuOpen] = useState<boolean>(false);
  const [showHelp, setShowHelp] = useState<boolean>(false);
  const [showEndCard, setShowEndCard] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false,
  );

  const pagedScrollRef = useRef<HTMLDivElement | null>(null);
  const seekTargetRef = useRef<{ chapterId: string; index: number; expiresAt: number } | null>(
    null,
  );
  const scrollToPageRef = useRef<((chapterId: string, index: number) => void) | null>(null);
  const capturePrependAnchorRef = useRef<(() => void) | null>(null);
  const captureWebtoonZoomAnchorRef = useRef<(() => void) | null>(null);
  const capturePagedZoomAnchorRef = useRef<(() => void) | null>(null);
  const headerHoveredRef = useRef<boolean>(false);
  const footerHoveredRef = useRef<boolean>(false);
  const suppressAutoHideUntilRef = useRef<number>(0);
  const zoomToastTimerRef = useRef<number | null>(null);
  const [zoomToastVisible, setZoomToastVisible] = useState<boolean>(false);
  const restoredSessionRef = useRef<string>('');
  const loadedKeyRef = useRef<string>('');
  const startAtLastPageRef = useRef<boolean>(false);
  const sessionEpochRef = useRef<number>(0);
  const loadedScopeIdsRef = useRef<Set<string>>(new Set());
  const sessionReadChapterIdsRef = useRef<Set<string>>(new Set());

  const activeChapterIdRef = useRef<string>(activeChapterId);
  activeChapterIdRef.current = activeChapterId;
  const webtoonSegmentsRef = useRef<WebtoonChapterSegment[]>(webtoonSegments);
  webtoonSegmentsRef.current = webtoonSegments;
  const loadingPrevRef = useRef<boolean>(false);
  const loadingNextRef = useRef<boolean>(false);

  const pendingProgressRef = useRef<{
    mangaId: string;
    chapterId: string;
    sourceId: string;
    pageIndex: number;
    totalPages: number;
    markRead: boolean;
  } | null>(null);
  const progressTimerRef = useRef<number | null>(null);
  const lastRecordedByChapterRef = useRef<Map<string, string>>(new Map());
  const persistChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const webtoonLastScrollYRef = useRef<number>(0);
  const webtoonScrollDeltaRef = useRef<number>(0);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const sourceRef = useRef(source);
  sourceRef.current = source;
  const chapterRef = useRef(chapter);
  chapterRef.current = chapter;
  const allChaptersRef = useRef(allChapters);
  allChaptersRef.current = allChapters;

  const sourceId = source?.id;
  const sourceChapterUrl = chapter?.sourceChapterUrl;
  const sessionKey = `${chapterId}:${navEpoch}`;

  const persistReaderPref = useCallback(async (patch: Partial<AppSettings>) => {
    try {
      const current = await getOrCreateSettings();
      await db.settings.put({ ...current, ...patch });
    } catch {
      // Ignore settings write failure
    }
  }, []);

  const recordProgressDirect = useCallback(
    (payload: {
      mangaId: string;
      chapterId: string;
      sourceId: string;
      pageIndex: number;
      totalPages: number;
      markRead: boolean;
    }) => {
      const dedupKey = `${payload.pageIndex}:${payload.totalPages}:${payload.markRead ? 1 : 0}`;
      if (lastRecordedByChapterRef.current.get(payload.chapterId) === dedupKey) return;
      lastRecordedByChapterRef.current.set(payload.chapterId, dedupKey);
      if (payload.markRead) {
        sessionReadChapterIdsRef.current.add(payload.chapterId);
      }

      persistChainRef.current = persistChainRef.current
        .then(() => recordChapterProgress(payload))
        .catch(() => {});
    },
    [],
  );

  const flushProgressNow = useCallback(() => {
    if (progressTimerRef.current !== null) {
      window.clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    const payload = pendingProgressRef.current;
    if (!payload) return;
    pendingProgressRef.current = null;
    recordProgressDirect(payload);
  }, [recordProgressDirect]);

  const scheduleProgressSave = useCallback(
    (
      targetChapterId: string,
      pageIndex: number,
      totalPages: number,
      markRead: boolean,
      immediate = false,
    ) => {
      const targetChapter = allChaptersRef.current.find((c) => c.id === targetChapterId);
      const activeSourceId = targetChapter?.sourceId ?? chapterRef.current?.sourceId;
      if (totalPages <= 0 || !activeSourceId) return;

      const payload = {
        mangaId,
        chapterId: targetChapterId,
        sourceId: activeSourceId,
        pageIndex,
        totalPages,
        markRead,
      };

      if (immediate) {
        if (pendingProgressRef.current?.chapterId === targetChapterId) {
          if (progressTimerRef.current !== null) {
            window.clearTimeout(progressTimerRef.current);
            progressTimerRef.current = null;
          }
          pendingProgressRef.current = null;
        }
        recordProgressDirect(payload);
        return;
      }

      if (
        pendingProgressRef.current &&
        pendingProgressRef.current.chapterId !== targetChapterId
      ) {
        flushProgressNow();
      }
      pendingProgressRef.current = payload;

      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
      progressTimerRef.current = window.setTimeout(() => {
        progressTimerRef.current = null;
        flushProgressNow();
      }, 400);
    },
    [flushProgressNow, mangaId, recordProgressDirect],
  );

  useEffect(() => {
    const onResize = () => {
      setIsNarrowViewport(window.innerWidth < 768);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (settingsInitializedRef.current || !savedSettings) return;
    settingsInitializedRef.current = true;
    setPageFitMode(savedSettings.pageFitMode ?? 'contain');
    setWebtoonWidth(savedSettings.webtoonWidth);
    setWebtoonGap(savedSettings.webtoonGap ?? 0);
    setContinuousWebtoon(savedSettings.continuousWebtoon ?? true);
    setDoubleOffset(savedSettings.doublePageOffset);
    setDoublePageGap(savedSettings.doublePageGap ?? 0);
    setAutoSplitWideSpreads(savedSettings.autoSplitWideSpreads ?? true);
    setPreloadCount(savedSettings.preloadPagesCount ?? DEFAULT_APP_SETTINGS.preloadPagesCount);
    setAutoHideHud(savedSettings.autoHideHud ?? true);
    setShowFloatingPagePill(savedSettings.showFloatingPagePill ?? true);
  }, [savedSettings]);

  // Apply per-manga reading mode/direction when available, falling back to global default settings
  useEffect(() => {
    if (!savedSettings || !mangaLoaded) return;
    if (modeInitializedMangaIdRef.current === mangaId) return;
    modeInitializedMangaIdRef.current = mangaId;
    const effective = resolveEffectiveReadingPrefs(manga, savedSettings);
    setReaderMode(effective.readerMode);
    setDirection(effective.readingDirection);
  }, [mangaId, manga, mangaLoaded, savedSettings]);

  // Reset transient state & scroll to top immediately when switching chapters explicitly
  useEffect(() => {
    sessionEpochRef.current += 1;
    setActiveChapterId(chapterId);
    activeChapterIdRef.current = chapterId;
    setWebtoonSegments([]);
    webtoonSegmentsRef.current = [];
    setWebtoonSessionKey('');
    setLoadingPrevChapter(false);
    setLoadingNextChapter(false);
    loadingPrevRef.current = false;
    loadingNextRef.current = false;
    setPages([]);
    setPageDimensions({});
    setIsOfflineCached(false);
    setPageError(null);
    setLoadingPages(true);
    setCurrentPage(0);
    setShowEndCard(false);
    setZoomPercent(100);
    loadedKeyRef.current = '';
    lastRecordedByChapterRef.current.clear();
    seekTargetRef.current = null;
    webtoonLastScrollYRef.current = 0;
    webtoonScrollDeltaRef.current = 0;
    loadedScopeIdsRef.current = new Set([`chapter_${chapterId}`]);
    sessionReadChapterIdsRef.current = new Set();
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });

    return () => {
      flushProgressNow();
      const scopes = Array.from(loadedScopeIdsRef.current);
      loadedScopeIdsRef.current.clear();
      for (const sc of scopes) {
        revokeScopeBlobUrls(sc);
      }

      const readIds = new Set<string>(sessionReadChapterIdsRef.current);
      readIds.add(chapterId);
      if (activeChapterIdRef.current) {
        readIds.add(activeChapterIdRef.current);
      }
      void (async () => {
        try {
          await persistChainRef.current;
          const settings = await getOrCreateSettings();
          if (!settings.autoDeleteOfflineOnRead) return;
          for (const id of readIds) {
            const ch = await db.chapters.get(id);
            if (ch?.read) {
              await removeOfflineChapter(id);
            }
          }
        } catch {
          // Ignore cleanup errors on exit
        }
      })();
    };
  }, [chapterId, navEpoch, flushProgressNow]);

  const orderedAscChapters = useMemo(() => sortChaptersAsc(allChapters), [allChapters]);

  const activeChapter = useMemo(
    () =>
      allChapters.find((c) => c.id === activeChapterId) ??
      (chapter?.id === activeChapterId ? chapter : undefined),
    [allChapters, activeChapterId, chapter],
  );
  const activeSegment = useMemo(
    () => webtoonSegments.find((s) => s.chapterId === activeChapterId),
    [webtoonSegments, activeChapterId],
  );

  const activePages =
    readerMode === 'webtoon' && activeSegment && activeSegment.pages.length > 0
      ? activeSegment.pages
      : pages;
  const activeIsOfflineCached =
    readerMode === 'webtoon' && activeSegment ? activeSegment.isOfflineCached : isOfflineCached;
  const activeScopeId = `chapter_${activeChapterId}`;

  const activeChapterIdx = orderedAscChapters.findIndex((c) => c.id === activeChapterId);
  const prevChapter =
    activeChapterIdx > 0 ? orderedAscChapters[activeChapterIdx - 1] : undefined;
  const nextChapter =
    activeChapterIdx >= 0 && activeChapterIdx < orderedAscChapters.length - 1
      ? orderedAscChapters[activeChapterIdx + 1]
      : undefined;

  const firstSegId = webtoonSegments[0]?.chapterId;
  const lastSegId = webtoonSegments[webtoonSegments.length - 1]?.chapterId;
  const firstSegIdx = firstSegId ? orderedAscChapters.findIndex((c) => c.id === firstSegId) : -1;
  const lastSegIdx = lastSegId ? orderedAscChapters.findIndex((c) => c.id === lastSegId) : -1;

  const prevBeforeFirstChapter =
    firstSegIdx > 0 ? orderedAscChapters[firstSegIdx - 1] : undefined;
  const nextAfterLastChapter =
    lastSegIdx >= 0 && lastSegIdx < orderedAscChapters.length - 1
      ? orderedAscChapters[lastSegIdx + 1]
      : undefined;

  const goToChapter = useCallback(
    (targetChapterId: string, opts?: { startAtLastPage?: boolean }) => {
      flushProgressNow();

      // In continuous Webtoon mode, if target chapter is already rendered in DOM, jump cleanly without refetching
      if (readerMode === 'webtoon' && continuousWebtoon && !opts?.startAtLastPage) {
        const alreadyLoaded = webtoonSegmentsRef.current.find(
          (s) => s.chapterId === targetChapterId && s.status === 'ready',
        );
        if (alreadyLoaded) {
          activeChapterIdRef.current = targetChapterId;
          setActiveChapterId(targetChapterId);
          setCurrentPage(0);
          replaceHashSilently({ name: 'reader', mangaId, chapterId: targetChapterId });
          seekTargetRef.current = {
            chapterId: targetChapterId,
            index: 0,
            expiresAt: Date.now() + 1500,
          };
          requestAnimationFrame(() => {
            scrollToPageRef.current?.(targetChapterId, 0);
          });
          return;
        }
      }

      startAtLastPageRef.current = Boolean(opts?.startAtLastPage);
      // Invalidate active Webtoon segments immediately so no pending rAF/scroll from the
      // previous chapter can emit replaceHashSilently and bounce the router back before hashchange.
      sessionEpochRef.current += 1;
      webtoonSegmentsRef.current = [];
      setWebtoonSegments([]);
      setWebtoonSessionKey('');
      setLoadingPages(true);
      activeChapterIdRef.current = targetChapterId;
      setActiveChapterId(targetChapterId);
      const targetHash = `#/reader/${encodeURIComponent(mangaId)}/${encodeURIComponent(targetChapterId)}`;
      if (targetChapterId === chapterId || window.location.hash === targetHash) {
        if (targetChapterId !== chapterId) {
          // replaceHashSilently updated the URL hash earlier; dispatch hashchange so Router re-renders with new prop
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        }
        setNavEpoch((n) => n + 1);
      } else {
        navigate({ name: 'reader', mangaId, chapterId: targetChapterId });
      }
    },
    [chapterId, continuousWebtoon, flushProgressNow, mangaId, readerMode],
  );

  // Stop spinning and show an explicit error if the requested chapterId doesn't exist
  useEffect(() => {
    if (chapterLoaded && !chapter) {
      setLoadingPages(false);
      setShowHud(true);
      setPageError({ kind: 'error', message: t('reader.loadError') });
    }
  }, [chapterLoaded, chapter, t]);

  // Load anchor chapter pages (offline-first, then network with auto Cloudflare popup)
  const resolvedAnchorChapterId = chapter?.id;
  useEffect(() => {
    const activeSource = sourceRef.current;
    const anchorChapter = chapterRef.current;
    if (
      !activeSource ||
      !anchorChapter ||
      anchorChapter.id !== chapterId ||
      !sourceChapterUrl
    ) {
      return;
    }

    const loadKey = `${sessionKey}::${sourceId}::${sourceChapterUrl}::${reloadNonce}`;
    if (loadedKeyRef.current === loadKey) return;
    loadedKeyRef.current = loadKey;

    const capturedEpoch = sessionEpochRef.current;
    let cancelled = false;
    setLoadingPages(true);
    setPageError(null);
    setPages([]);
    setIsOfflineCached(false);

    void (async () => {
      try {
        const offlinePages = await getOfflineChapterPages(chapterId);
        if (cancelled || sessionEpochRef.current !== capturedEpoch) return;
        let result: ParsedPageItem[];
        let offlineHit = false;
        if (offlinePages && offlinePages.length > 0) {
          offlineHit = true;
          result = offlinePages;
        } else {
          const cachedList = await getCachedChapterPageList(chapterId);
          if (cancelled || sessionEpochRef.current !== capturedEpoch) return;
          if (
            reloadNonce === 0 &&
            cachedList &&
            cachedList.length > 0 &&
            (await countCachedPagesForList(cachedList)) === cachedList.length
          ) {
            result = cachedList;
          } else {
            try {
              result = await runWithAutoCloudflarePopup(() =>
                parserEngine.getChapterPages(activeSource.resolvedConfig, sourceChapterUrl),
              );
              if (result.length > 0) {
                void putCachedChapterPageList({
                  chapterId,
                  sourceId: activeSource.id,
                  sourceChapterUrl,
                  pages: result,
                });
              }
            } catch (fetchErr) {
              if (
                cachedList &&
                cachedList.length > 0 &&
                (await countCachedPagesForList(cachedList)) > 0
              ) {
                result = cachedList;
              } else {
                throw fetchErr;
              }
            }
          }
        }
        if (cancelled || sessionEpochRef.current !== capturedEpoch) return;
        if (result.length === 0) {
          setPageError({
            kind: 'error',
            message: t('reader.noPages'),
          });
        } else {
          loadedScopeIdsRef.current.add(`chapter_${chapterId}`);
          setIsOfflineCached(offlineHit);
          setPages(result);
          const anchorSegment: WebtoonChapterSegment = {
            chapterId,
            chapterTitle: anchorChapter.title,
            sourceChapterUrl,
            pages: result,
            isOfflineCached: offlineHit,
            status: 'ready',
          };
          webtoonSegmentsRef.current = [anchorSegment];
          setWebtoonSegments([anchorSegment]);
          setWebtoonSessionKey(sessionKey);

          if (restoredSessionRef.current !== sessionKey) {
            restoredSessionRef.current = sessionKey;
            const jumpToEnd = startAtLastPageRef.current;
            startAtLastPageRef.current = false;

            const initial = jumpToEnd
              ? result.length - 1
              : anchorChapter.lastPageRead > 0 && anchorChapter.lastPageRead < result.length
                ? anchorChapter.lastPageRead
                : 0;
            setCurrentPage(initial);
            if (initial === 0) {
              window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
            } else {
              seekTargetRef.current = {
                chapterId,
                index: initial,
                expiresAt: Date.now() + 2000,
              };
              requestAnimationFrame(() => {
                scrollToPageRef.current?.(chapterId, initial);
              });
            }
          }
        }
      } catch (err) {
        if (cancelled || sessionEpochRef.current !== capturedEpoch) return;
        loadedKeyRef.current = '';
        if (err instanceof CloudflareChallengeError) {
          setShowHud(true);
          setPageError({ kind: 'cloudflare', url: err.url, probeUrl: err.requestUrl });
        } else {
          setShowHud(true);
          setPageError({
            kind: 'error',
            message: err instanceof Error ? err.message : t('reader.loadError'),
          });
        }
      } finally {
        if (!cancelled && sessionEpochRef.current === capturedEpoch) {
          setLoadingPages(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [chapterId, resolvedAnchorChapterId, sessionKey, sourceId, sourceChapterUrl, reloadNonce, t]);

  // Helper to fetch an adjacent chapter for continuous Webtoon scrolling
  const fetchSegmentResult = useCallback(
    async (
      targetChapter: ChapterEntity,
      allowAutoCfPopup: boolean,
    ): Promise<WebtoonChapterSegment> => {
      const activeSource = sourceRef.current;
      if (!activeSource) {
        return {
          chapterId: targetChapter.id,
          chapterTitle: targetChapter.title,
          sourceChapterUrl: targetChapter.sourceChapterUrl,
          pages: [],
          isOfflineCached: false,
          status: 'error',
          errorMessage: t('reader.loadError'),
        };
      }

      try {
        const offlinePages = await getOfflineChapterPages(targetChapter.id);
        if (offlinePages && offlinePages.length > 0) {
          loadedScopeIdsRef.current.add(`chapter_${targetChapter.id}`);
          return {
            chapterId: targetChapter.id,
            chapterTitle: targetChapter.title,
            sourceChapterUrl: targetChapter.sourceChapterUrl,
            pages: offlinePages,
            isOfflineCached: true,
            status: 'ready',
          };
        }

        const cachedList = await getCachedChapterPageList(targetChapter.id);
        let fetched: ParsedPageItem[];
        if (
          cachedList &&
          cachedList.length > 0 &&
          (await countCachedPagesForList(cachedList)) === cachedList.length
        ) {
          fetched = cachedList;
        } else {
          const runner = () =>
            parserEngine.getChapterPages(
              activeSource.resolvedConfig,
              targetChapter.sourceChapterUrl,
            );
          try {
            fetched = allowAutoCfPopup
              ? await runWithAutoCloudflarePopup(runner)
              : await runner();
            if (fetched.length > 0) {
              void putCachedChapterPageList({
                chapterId: targetChapter.id,
                sourceId: activeSource.id,
                sourceChapterUrl: targetChapter.sourceChapterUrl,
                pages: fetched,
              });
            }
          } catch (fetchErr) {
            if (
              cachedList &&
              cachedList.length > 0 &&
              (await countCachedPagesForList(cachedList)) > 0
            ) {
              fetched = cachedList;
            } else {
              throw fetchErr;
            }
          }
        }

        if (fetched.length === 0) {
          return {
            chapterId: targetChapter.id,
            chapterTitle: targetChapter.title,
            sourceChapterUrl: targetChapter.sourceChapterUrl,
            pages: [],
            isOfflineCached: false,
            status: 'error',
            errorMessage: t('reader.noPages'),
          };
        }

        loadedScopeIdsRef.current.add(`chapter_${targetChapter.id}`);
        return {
          chapterId: targetChapter.id,
          chapterTitle: targetChapter.title,
          sourceChapterUrl: targetChapter.sourceChapterUrl,
          pages: fetched,
          isOfflineCached: false,
          status: 'ready',
        };
      } catch (err) {
        if (err instanceof CloudflareChallengeError) {
          return {
            chapterId: targetChapter.id,
            chapterTitle: targetChapter.title,
            sourceChapterUrl: targetChapter.sourceChapterUrl,
            pages: [],
            isOfflineCached: false,
            status: 'cloudflare',
            cfUrl: err.url,
            cfProbeUrl: err.requestUrl,
          };
        }
        return {
          chapterId: targetChapter.id,
          chapterTitle: targetChapter.title,
          sourceChapterUrl: targetChapter.sourceChapterUrl,
          pages: [],
          isOfflineCached: false,
          status: 'error',
          errorMessage: err instanceof Error ? err.message : t('reader.loadError'),
        };
      }
    },
    [t],
  );

  const loadNextWebtoonChapter = useCallback(() => {
    if (!continuousWebtoon || loadingNextRef.current || !nextAfterLastChapter) return;
    if (webtoonSegmentsRef.current.some((s) => s.chapterId === nextAfterLastChapter.id)) return;

    const target = nextAfterLastChapter;
    const capturedEpoch = sessionEpochRef.current;
    loadingNextRef.current = true;
    setLoadingNextChapter(true);

    const placeholder: WebtoonChapterSegment = {
      chapterId: target.id,
      chapterTitle: target.title,
      sourceChapterUrl: target.sourceChapterUrl,
      pages: [],
      isOfflineCached: false,
      status: 'loading',
    };
    setWebtoonSegments((prev) => {
      if (prev.some((s) => s.chapterId === target.id)) return prev;
      const next = [...prev, placeholder];
      webtoonSegmentsRef.current = next;
      return next;
    });

    void fetchSegmentResult(target, false).then((resolved) => {
      if (sessionEpochRef.current !== capturedEpoch) return;
      setWebtoonSegments((prev) => {
        const next = prev.map((s) => (s.chapterId === target.id ? resolved : s));
        webtoonSegmentsRef.current = next;
        return next;
      });
      loadingNextRef.current = false;
      setLoadingNextChapter(false);
    });
  }, [continuousWebtoon, fetchSegmentResult, nextAfterLastChapter]);

  const loadPrevWebtoonChapter = useCallback(() => {
    if (!continuousWebtoon || loadingPrevRef.current || !prevBeforeFirstChapter) return;
    if (webtoonSegmentsRef.current.some((s) => s.chapterId === prevBeforeFirstChapter.id)) return;

    const target = prevBeforeFirstChapter;
    const capturedEpoch = sessionEpochRef.current;
    loadingPrevRef.current = true;
    setLoadingPrevChapter(true);

    void fetchSegmentResult(target, false).then((resolved) => {
      if (sessionEpochRef.current !== capturedEpoch) return;
      const segmentToPrepend: WebtoonChapterSegment = { ...resolved, prepended: true };

      // Capture exact viewport position of the current top chapter before prepending above it
      capturePrependAnchorRef.current?.();
      setWebtoonSegments((prev) => {
        if (prev.some((s) => s.chapterId === target.id)) return prev;
        const next = [segmentToPrepend, ...prev];
        webtoonSegmentsRef.current = next;
        return next;
      });
      loadingPrevRef.current = false;
      setLoadingPrevChapter(false);
    });
  }, [continuousWebtoon, fetchSegmentResult, prevBeforeFirstChapter]);

  const retryWebtoonSegment = useCallback(
    (segChapterId: string) => {
      const target = allChaptersRef.current.find((c) => c.id === segChapterId);
      if (!target) return;
      const capturedEpoch = sessionEpochRef.current;
      const existing = webtoonSegmentsRef.current.find((s) => s.chapterId === segChapterId);
      const wasPrepended = Boolean(existing?.prepended);

      setWebtoonSegments((prev) => {
        const next = prev.map((s) =>
          s.chapterId === segChapterId
            ? { ...s, status: 'loading' as const, errorMessage: undefined, cfUrl: undefined }
            : s,
        );
        webtoonSegmentsRef.current = next;
        return next;
      });

      void fetchSegmentResult(target, true).then((resolved) => {
        if (sessionEpochRef.current !== capturedEpoch) return;
        setWebtoonSegments((prev) => {
          const next = prev.map((s) =>
            s.chapterId === segChapterId ? { ...resolved, prepended: wasPrepended } : s,
          );
          webtoonSegmentsRef.current = next;
          return next;
        });
      });
    },
    [fetchSegmentResult],
  );

  const spreads = useMemo(
    () =>
      buildSmartSpreads(activePages, {
        doubleOffset,
        autoSplitWideSpreads,
        pageDimensions,
        isNarrowViewport,
      }),
    [activePages, doubleOffset, autoSplitWideSpreads, pageDimensions, isNarrowViewport],
  );

  const currentSpreadIndex = useMemo(() => {
    const idx = spreads.findIndex((g) => g.some((p) => p.index === currentPage));
    return idx >= 0 ? idx : 0;
  }, [spreads, currentPage]);

  const activeSpreadPages = useMemo(
    () =>
      readerMode === 'double'
        ? (spreads[currentSpreadIndex] ??
          (activePages[currentPage] ? [activePages[currentPage]!] : []))
        : activePages[currentPage]
          ? [activePages[currentPage]!]
          : [],
    [activePages, currentPage, currentSpreadIndex, readerMode, spreads],
  );

  const anchorIndex = useMemo(() => {
    if (readerMode === 'double' && activeSpreadPages.length > 0) {
      return activeSpreadPages[activeSpreadPages.length - 1]!.index;
    }
    return currentPage;
  }, [activeSpreadPages, currentPage, readerMode]);

  const { bufferedIndices, bufferedAheadCount, pausedReason, resumePreload, markPageBuffered } =
    useChapterPreloader({
      chapterId: activeChapterId,
      scopeId: activeScopeId,
      pages: activePages,
      anchorIndex,
      preloadCount,
      sourceBaseUrl: source?.baseUrl,
      isOfflineCached: activeIsOfflineCached,
    });

  const handlePagedPageLoaded = useCallback(
    (index: number, dims?: PageDimensions) => {
      markPageBuffered(index);
      if (dims && dims.width > 0 && dims.height > 0) {
        setPageDimensions((prev) => {
          const existing = prev[index];
          if (existing && existing.width === dims.width && existing.height === dims.height) {
            return prev;
          }
          return { ...prev, [index]: dims };
        });
      }
    },
    [markPageBuffered],
  );

  const handleWebtoonPageLoaded = useCallback(
    (segChapterId: string, index: number, dims?: PageDimensions) => {
      if (segChapterId === activeChapterIdRef.current) {
        handlePagedPageLoaded(index, dims);
      }
    },
    [handlePagedPageLoaded],
  );

  const handleWebtoonActivePositionChange = useCallback(
    (nextChapterId: string, nextPageIndex: number) => {
      if (!webtoonSegmentsRef.current.some((s) => s.chapterId === nextChapterId)) {
        return;
      }
      if (nextChapterId !== activeChapterIdRef.current) {
        flushProgressNow();
        activeChapterIdRef.current = nextChapterId;
        setActiveChapterId(nextChapterId);
        replaceHashSilently({ name: 'reader', mangaId, chapterId: nextChapterId });
      }
      setCurrentPage(nextPageIndex);
    },
    [flushProgressNow, mangaId],
  );

  // Persist progress for Single/Double modes and debounced page progress for active Webtoon chapter
  useEffect(() => {
    if (activePages.length === 0) return;
    if (readerMode === 'webtoon') {
      scheduleProgressSave(activeChapterId, currentPage, activePages.length, false);
      return;
    }
    const maxVisibleIdx =
      activeSpreadPages.length > 0
        ? activeSpreadPages[activeSpreadPages.length - 1]!.index
        : currentPage;
    const isLast = showEndCard || maxVisibleIdx >= activePages.length - 1;
    scheduleProgressSave(activeChapterId, maxVisibleIdx, activePages.length, isLast, isLast);
  }, [
    activeChapterId,
    activePages.length,
    activeSpreadPages,
    currentPage,
    readerMode,
    scheduleProgressSave,
    showEndCard,
  ]);

  const handleWebtoonChapterReachedEnd = useCallback(
    (segChapterId: string, totalPages: number) => {
      if (totalPages <= 0) return;
      scheduleProgressSave(segChapterId, totalPages - 1, totalPages, true, true);
    },
    [scheduleProgressSave],
  );

  const resetPagedScrollToReadingStart = useCallback(() => {
    const el = pagedScrollRef.current;
    if (!el) return;
    el.scrollTop = 0;
    if (direction === 'rtl') {
      el.scrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
    } else {
      el.scrollLeft = 0;
    }
  }, [direction]);

  const markProgrammaticScroll = useCallback((durationMs = 500) => {
    suppressAutoHideUntilRef.current = Math.max(
      suppressAutoHideUntilRef.current,
      Date.now() + durationMs,
    );
    webtoonLastScrollYRef.current = window.scrollY;
    webtoonScrollDeltaRef.current = 0;
  }, []);

  useEffect(() => {
    if (!showHud && !drawerOpen && !chapterMenuOpen) {
      headerHoveredRef.current = false;
      footerHoveredRef.current = false;
    }
  }, [showHud, drawerOpen, chapterMenuOpen]);

  const jumpToPage = useCallback(
    (pageIndex: number) => {
      if (activePages.length === 0) return;
      const clamped = Math.max(0, Math.min(activePages.length - 1, pageIndex));
      setShowEndCard(false);
      setCurrentPage(clamped);
      if (readerMode === 'webtoon') {
        markProgrammaticScroll(600);
        const targetChId = activeChapterIdRef.current;
        seekTargetRef.current = {
          chapterId: targetChId,
          index: clamped,
          expiresAt: Date.now() + 2000,
        };
        requestAnimationFrame(() => {
          scrollToPageRef.current?.(targetChId, clamped);
        });
      } else {
        requestAnimationFrame(() => {
          resetPagedScrollToReadingStart();
        });
      }
    },
    [activePages.length, markProgrammaticScroll, readerMode, resetPagedScrollToReadingStart],
  );

  const goStep = useCallback(
    (delta: number, options?: { fromHud?: boolean }) => {
      if (activePages.length === 0) return;

      if (readerMode === 'webtoon') {
        if (delta < 0 && window.scrollY <= 120 && continuousWebtoon && prevBeforeFirstChapter) {
          loadPrevWebtoonChapter();
          return;
        }
        const dist = Math.round(window.innerHeight * 0.8) * (delta >= 0 ? 1 : -1);
        window.scrollBy({ top: dist, behavior: 'smooth' });
        return;
      }

      if (showEndCard) {
        if (delta > 0) {
          if (nextChapter) {
            goToChapter(nextChapter.id);
          }
        } else {
          setShowEndCard(false);
        }
        return;
      }

      const keepHud =
        Boolean(options?.fromHud) ||
        headerHoveredRef.current ||
        footerHoveredRef.current ||
        chapterMenuOpen ||
        drawerOpen;

      if (readerMode === 'double') {
        const nextSpreadIdx = currentSpreadIndex + delta;
        if (nextSpreadIdx >= spreads.length) {
          setShowEndCard(true);
          setShowHud(true);
          return;
        }
        if (nextSpreadIdx < 0) {
          if (prevChapter) {
            goToChapter(prevChapter.id, { startAtLastPage: true });
          }
          return;
        }
        const target = spreads[nextSpreadIdx]?.[0];
        if (target) {
          setCurrentPage(target.index);
          requestAnimationFrame(() => resetPagedScrollToReadingStart());
          if (autoHideHud && !keepHud) setShowHud(false);
        }
        return;
      }

      // Single page mode
      const nextIdx = currentPage + delta;
      if (nextIdx >= activePages.length) {
        setShowEndCard(true);
        setShowHud(true);
        return;
      }
      if (nextIdx < 0) {
        if (prevChapter) {
          goToChapter(prevChapter.id, { startAtLastPage: true });
        }
        return;
      }
      setCurrentPage(nextIdx);
      requestAnimationFrame(() => resetPagedScrollToReadingStart());
      if (autoHideHud && !keepHud) setShowHud(false);
    },
    [
      activePages.length,
      autoHideHud,
      chapterMenuOpen,
      continuousWebtoon,
      currentPage,
      currentSpreadIndex,
      drawerOpen,
      goToChapter,
      loadPrevWebtoonChapter,
      nextChapter,
      prevBeforeFirstChapter,
      prevChapter,
      readerMode,
      resetPagedScrollToReadingStart,
      showEndCard,
      spreads,
    ],
  );

  const toggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial
    }
  }, []);

  const handleModeChange = useCallback(
    (nextMode: ReaderMode) => {
      if (readerMode === 'webtoon' && nextMode !== 'webtoon') {
        const seg = webtoonSegmentsRef.current.find(
          (s) => s.chapterId === activeChapterIdRef.current && s.status === 'ready',
        );
        if (seg && seg.pages.length > 0) {
          setPages(seg.pages);
          setIsOfflineCached(seg.isOfflineCached);
          setPageDimensions({});
        }
      } else if (readerMode !== 'webtoon' && nextMode === 'webtoon') {
        const curChId = activeChapterIdRef.current;
        if (!webtoonSegmentsRef.current.some((s) => s.chapterId === curChId)) {
          const curCh = allChaptersRef.current.find((c) => c.id === curChId) ?? chapterRef.current;
          const seed: WebtoonChapterSegment = {
            chapterId: curChId,
            chapterTitle: curCh?.title ?? '',
            sourceChapterUrl: curCh?.sourceChapterUrl ?? '',
            pages,
            isOfflineCached,
            status: 'ready',
          };
          webtoonSegmentsRef.current = [seed];
          setWebtoonSegments([seed]);
          setWebtoonSessionKey(sessionKey);
        }
      }

      markProgrammaticScroll(500);
      setReaderMode(nextMode);
      setShowEndCard(false);
      setZoomPercent(100);
      void setMangaReadingPreferences(mangaId, { readerMode: nextMode });
      if (nextMode === 'webtoon') {
        const targetChId = activeChapterIdRef.current;
        requestAnimationFrame(() => scrollToPageRef.current?.(targetChId, currentPage));
      } else {
        requestAnimationFrame(() => resetPagedScrollToReadingStart());
      }
    },
    [
      currentPage,
      isOfflineCached,
      mangaId,
      markProgrammaticScroll,
      pages,
      readerMode,
      resetPagedScrollToReadingStart,
      sessionKey,
    ],
  );

  const handleContinuousWebtoonChange = useCallback(
    (nextContinuous: boolean) => {
      markProgrammaticScroll(500);
      setContinuousWebtoon(nextContinuous);
      void persistReaderPref({ continuousWebtoon: nextContinuous });
      if (!nextContinuous) {
        const curChId = activeChapterIdRef.current;
        const kept = webtoonSegmentsRef.current.filter((s) => s.chapterId === curChId);
        if (kept.length > 0) {
          webtoonSegmentsRef.current = kept;
          setWebtoonSegments(kept);
          seekTargetRef.current = {
            chapterId: curChId,
            index: currentPage,
            expiresAt: Date.now() + 1500,
          };
          requestAnimationFrame(() => {
            scrollToPageRef.current?.(curChId, currentPage);
          });
        }
      }
    },
    [currentPage, markProgrammaticScroll, persistReaderPref],
  );

  const handleDirectionChange = useCallback(
    (nextDir: ReadingDirection) => {
      setDirection(nextDir);
      void setMangaReadingPreferences(mangaId, { readingDirection: nextDir });
    },
    [mangaId],
  );

  const handleToggleDirection = useCallback(() => {
    handleDirectionChange(direction === 'rtl' ? 'ltr' : 'rtl');
  }, [direction, handleDirectionChange]);

  const handleFitModeChange = useCallback(
    (nextFit: PageFitMode) => {
      setPageFitMode(nextFit);
      setZoomPercent(100);
      void persistReaderPref({ pageFitMode: nextFit });
      requestAnimationFrame(() => resetPagedScrollToReadingStart());
    },
    [persistReaderPref, resetPagedScrollToReadingStart],
  );

  useEffect(() => {
    return () => {
      if (zoomToastTimerRef.current !== null) {
        window.clearTimeout(zoomToastTimerRef.current);
      }
    };
  }, []);

  const handleZoomChange = useCallback(
    (nextZoom: number, options?: { captureAnchor?: boolean; suppressToast?: boolean }) => {
      const clamped = clampReaderZoom(nextZoom);
      markProgrammaticScroll(550);
      if (options?.captureAnchor) {
        if (readerMode === 'webtoon') {
          captureWebtoonZoomAnchorRef.current?.();
        } else {
          capturePagedZoomAnchorRef.current?.();
        }
      }
      setZoomPercent(clamped);
      if (!options?.suppressToast) {
        setZoomToastVisible(true);
        if (zoomToastTimerRef.current !== null) {
          window.clearTimeout(zoomToastTimerRef.current);
        }
        zoomToastTimerRef.current = window.setTimeout(() => {
          zoomToastTimerRef.current = null;
          setZoomToastVisible(false);
        }, 1400);
      } else {
        if (zoomToastTimerRef.current !== null) {
          window.clearTimeout(zoomToastTimerRef.current);
          zoomToastTimerRef.current = null;
        }
        setZoomToastVisible(false);
      }
    },
    [markProgrammaticScroll, readerMode],
  );

  const handleBackToManga = useCallback(() => {
    flushProgressNow();
    const targetSourceId = activeChapter?.sourceId ?? chapter?.sourceId;
    navigate({
      name: 'manga',
      mangaId,
      ...(targetSourceId ? { sourceId: targetSourceId } : {}),
    });
  }, [activeChapter?.sourceId, chapter?.sourceId, flushProgressNow, mangaId]);

  // Webtoon smart scroll auto-hide + desktop top/bottom edge hover reveal
  useEffect(() => {
    if (readerMode !== 'webtoon') return;

    const onScroll = () => {
      const y = window.scrollY;
      const diff = y - webtoonLastScrollYRef.current;
      webtoonLastScrollYRef.current = y;

      if (
        !autoHideHud ||
        drawerOpen ||
        showHelp ||
        chapterMenuOpen ||
        headerHoveredRef.current ||
        footerHoveredRef.current ||
        Date.now() < suppressAutoHideUntilRef.current
      ) {
        webtoonScrollDeltaRef.current = 0;
        return;
      }

      if (y <= 16) {
        webtoonScrollDeltaRef.current = 0;
        setShowHud(true);
        return;
      }

      if (
        (diff > 0 && webtoonScrollDeltaRef.current < 0) ||
        (diff < 0 && webtoonScrollDeltaRef.current > 0)
      ) {
        webtoonScrollDeltaRef.current = diff;
      } else {
        webtoonScrollDeltaRef.current += diff;
      }

      if (webtoonScrollDeltaRef.current > 120) {
        setShowHud(false);
        webtoonScrollDeltaRef.current = 0;
      } else if (webtoonScrollDeltaRef.current < -220) {
        setShowHud(true);
        webtoonScrollDeltaRef.current = 0;
      }
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [autoHideHud, chapterMenuOpen, drawerOpen, readerMode, showHelp]);

  useEffect(() => {
    const onMouseMove = (e: globalThis.MouseEvent) => {
      if (drawerOpen || showHelp) return;
      if (e.clientY <= 44 || e.clientY >= window.innerHeight - 40) {
        setShowHud(true);
      }
    };
    window.addEventListener('mousemove', onMouseMove, { passive: true });
    return () => window.removeEventListener('mousemove', onMouseMove);
  }, [drawerOpen, showHelp]);

  // Complete keyboard shortcut handler
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Never hijack browser/OS shortcuts (Cmd/Ctrl+R, Cmd/Ctrl+F, Alt+ArrowLeft/Right, etc.)
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      const target = e.target instanceof Element ? e.target : null;
      if (target) {
        const tag = target.tagName;
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          (target as HTMLElement).isContentEditable ||
          target.getAttribute('role') === 'slider'
        ) {
          return;
        }
      }

      const key = e.key;
      const lower = key.toLowerCase();

      if (key === 'Escape') {
        e.preventDefault();
        if (showHelp) {
          setShowHelp(false);
        } else if (drawerOpen) {
          setDrawerOpen(false);
        } else if (showEndCard) {
          setShowEndCard(false);
        } else if (document.fullscreenElement) {
          void document.exitFullscreen().catch(() => {});
        } else {
          handleBackToManga();
        }
        return;
      }

      if (key === '?' || lower === 'h') {
        e.preventDefault();
        setShowHelp((v) => !v);
        return;
      }

      if (showHelp) return;

      if (lower === 'o') {
        e.preventDefault();
        setDrawerOpen((v) => !v);
        setShowHud(true);
        return;
      }

      if (lower === 'f') {
        e.preventDefault();
        void toggleFullscreen();
        return;
      }

      if (lower === 'm') {
        e.preventDefault();
        const nextMode = MODE_ORDER[(MODE_ORDER.indexOf(readerMode) + 1) % MODE_ORDER.length]!;
        handleModeChange(nextMode);
        return;
      }

      if (lower === 'r' && readerMode !== 'webtoon') {
        e.preventDefault();
        handleToggleDirection();
        return;
      }

      if (lower === 'v' && readerMode !== 'webtoon') {
        e.preventDefault();
        const nextFit = FIT_ORDER[(FIT_ORDER.indexOf(pageFitMode) + 1) % FIT_ORDER.length]!;
        handleFitModeChange(nextFit);
        return;
      }

      if (key === '[' && prevChapter) {
        e.preventDefault();
        goToChapter(prevChapter.id);
        return;
      }

      if (key === ']' && nextChapter) {
        e.preventDefault();
        goToChapter(nextChapter.id);
        return;
      }

      if (key === 'Home') {
        e.preventDefault();
        jumpToPage(0);
        return;
      }

      if (key === 'End' && activePages.length > 0) {
        e.preventDefault();
        jumpToPage(activePages.length - 1);
        return;
      }

      if (key === '+' || key === '=') {
        e.preventDefault();
        handleZoomChange(stepReaderZoom(zoomPercent, 1), { captureAnchor: true });
        return;
      }
      if (key === '-') {
        e.preventDefault();
        handleZoomChange(stepReaderZoom(zoomPercent, -1), { captureAnchor: true });
        return;
      }
      if (key === '0') {
        e.preventDefault();
        handleZoomChange(100, { captureAnchor: true });
        return;
      }

      if (key === ' ') {
        e.preventDefault();
        if (readerMode === 'webtoon') {
          if (e.shiftKey && window.scrollY <= 120 && continuousWebtoon && prevBeforeFirstChapter) {
            loadPrevWebtoonChapter();
            return;
          }
          window.scrollBy({
            top: Math.round(window.innerHeight * 0.8) * (e.shiftKey ? -1 : 1),
            behavior: 'smooth',
          });
        } else {
          goStep(e.shiftKey ? -1 : 1);
        }
        return;
      }

      if (key === 'ArrowDown' || lower === 'j') {
        e.preventDefault();
        if (readerMode === 'webtoon') {
          window.scrollBy({ top: Math.round(window.innerHeight * 0.65), behavior: 'smooth' });
        } else {
          pagedScrollRef.current?.scrollBy({ top: 180, behavior: 'smooth' });
        }
        return;
      }

      if (key === 'ArrowUp' || lower === 'k') {
        e.preventDefault();
        if (readerMode === 'webtoon') {
          if (window.scrollY <= 120 && continuousWebtoon && prevBeforeFirstChapter) {
            loadPrevWebtoonChapter();
            return;
          }
          window.scrollBy({ top: -Math.round(window.innerHeight * 0.65), behavior: 'smooth' });
        } else {
          pagedScrollRef.current?.scrollBy({ top: -180, behavior: 'smooth' });
        }
        return;
      }

      // Horizontal navigation ONLY in Single / Double page modes (never vertically scrolls webtoon!)
      if (readerMode !== 'webtoon') {
        if (key === 'ArrowRight' || lower === 'd') {
          e.preventDefault();
          goStep(direction === 'rtl' ? -1 : 1);
        } else if (key === 'ArrowLeft' || lower === 'a') {
          e.preventDefault();
          goStep(direction === 'rtl' ? 1 : -1);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activePages.length,
    continuousWebtoon,
    direction,
    drawerOpen,
    goStep,
    goToChapter,
    handleBackToManga,
    handleFitModeChange,
    handleModeChange,
    handleToggleDirection,
    handleZoomChange,
    jumpToPage,
    loadPrevWebtoonChapter,
    nextChapter,
    pageFitMode,
    prevBeforeFirstChapter,
    prevChapter,
    readerMode,
    showEndCard,
    showHelp,
    toggleFullscreen,
    zoomPercent,
  ]);

  const canGoPrev =
    readerMode === 'webtoon'
      ? currentPage > 0 || Boolean(prevChapter)
      : showEndCard ||
        (readerMode === 'double' ? currentSpreadIndex > 0 : currentPage > 0) ||
        Boolean(prevChapter);

  const canGoNext =
    readerMode === 'webtoon'
      ? currentPage < activePages.length - 1 || Boolean(nextChapter)
      : showEndCard
        ? Boolean(nextChapter)
        : true;

  const pillLabel = useMemo(() => {
    if (readerMode === 'double' && activeSpreadPages.length >= 2) {
      const start = activeSpreadPages[0]!.index + 1;
      const end = activeSpreadPages[activeSpreadPages.length - 1]!.index + 1;
      return `${start}–${end} / ${activePages.length} · ${direction.toUpperCase()}`;
    }
    const base = `${currentPage + 1} / ${activePages.length}`;
    return readerMode === 'webtoon' ? base : `${base} · ${direction.toUpperCase()}`;
  }, [activePages.length, activeSpreadPages, currentPage, direction, readerMode]);

  const hasPerMangaReadingOverride = Boolean(
    manga?.preferredReaderMode || manga?.preferredReadingDirection,
  );
  const handleResetPerMangaReadingPrefs = useCallback(() => {
    void clearMangaReadingPreferences(mangaId);
    if (savedSettings) {
      setReaderMode(savedSettings.readerMode);
      setDirection(savedSettings.readingDirection);
    }
  }, [mangaId, savedSettings]);

  return (
    <div className="ky-reader-stage relative min-h-dvh bg-[var(--ky-reader-bg)] text-slate-100">
      <ReaderHeader
        visible={showHud || drawerOpen || chapterMenuOpen}
        mangaTitle={manga?.title}
        chapterTitle={activeChapter?.title}
        isOfflineCached={activeIsOfflineCached}
        chapters={orderedAscChapters}
        activeChapterId={activeChapterId}
        offlineChapterIds={offlineChapterIds}
        prevChapter={prevChapter}
        nextChapter={nextChapter}
        readerMode={readerMode}
        direction={direction}
        zoomPercent={zoomPercent}
        drawerOpen={drawerOpen}
        isFullscreen={isFullscreen}
        preloadPausedReason={pausedReason}
        onBack={handleBackToManga}
        onSelectChapter={(targetId) => goToChapter(targetId)}
        onCycleMode={() => {
          const nextMode = MODE_ORDER[(MODE_ORDER.indexOf(readerMode) + 1) % MODE_ORDER.length]!;
          handleModeChange(nextMode);
        }}
        onToggleDirection={handleToggleDirection}
        onZoomIn={() =>
          handleZoomChange(stepReaderZoom(zoomPercent, 1), {
            captureAnchor: true,
            suppressToast: true,
          })
        }
        onZoomOut={() =>
          handleZoomChange(stepReaderZoom(zoomPercent, -1), {
            captureAnchor: true,
            suppressToast: true,
          })
        }
        onResetZoom={() =>
          handleZoomChange(100, { captureAnchor: true, suppressToast: true })
        }
        onToggleDrawer={() => {
          setDrawerOpen((v) => !v);
          setShowHud(true);
        }}
        onToggleFullscreen={() => void toggleFullscreen()}
        onHudPointerEnter={() => {
          headerHoveredRef.current = true;
        }}
        onHudPointerLeave={() => {
          headerHoveredRef.current = false;
        }}
        onChapterMenuOpenChange={setChapterMenuOpen}
      />

      <ReaderSettingsDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        readerMode={readerMode}
        direction={direction}
        pageFitMode={pageFitMode}
        zoomPercent={zoomPercent}
        webtoonWidth={webtoonWidth}
        webtoonGap={webtoonGap}
        continuousWebtoon={continuousWebtoon}
        doubleOffset={doubleOffset}
        doublePageGap={doublePageGap}
        autoSplitWideSpreads={autoSplitWideSpreads}
        preloadCount={preloadCount}
        bufferedAheadCount={bufferedAheadCount}
        preloadPausedReason={pausedReason}
        isOfflineCached={activeIsOfflineCached}
        autoHideHud={autoHideHud}
        showFloatingPagePill={showFloatingPagePill}
        sourceChapterUrl={activeChapter?.sourceChapterUrl}
        hasPerMangaReadingOverride={hasPerMangaReadingOverride}
        onResetPerMangaReadingPrefs={handleResetPerMangaReadingPrefs}
        onReaderModeChange={handleModeChange}
        onDirectionChange={handleDirectionChange}
        onFitModeChange={handleFitModeChange}
        onZoomChange={(val) => handleZoomChange(val, { captureAnchor: true })}
        onWebtoonWidthChange={(val) => {
          markProgrammaticScroll(500);
          setWebtoonWidth(val);
          void persistReaderPref({ webtoonWidth: val });
        }}
        onWebtoonGapChange={(val) => {
          markProgrammaticScroll(500);
          setWebtoonGap(val);
          void persistReaderPref({ webtoonGap: val });
        }}
        onContinuousWebtoonChange={handleContinuousWebtoonChange}
        onDoubleOffsetChange={(val) => {
          setDoubleOffset(val);
          void persistReaderPref({ doublePageOffset: val });
        }}
        onDoublePageGapChange={(val) => {
          setDoublePageGap(val);
          void persistReaderPref({ doublePageGap: val });
        }}
        onAutoSplitWideSpreadsChange={(val) => {
          setAutoSplitWideSpreads(val);
          void persistReaderPref({ autoSplitWideSpreads: val });
        }}
        onPreloadCountChange={(val) => {
          setPreloadCount(val);
          void persistReaderPref({ preloadPagesCount: val });
        }}
        onResumePreload={resumePreload}
        onAutoHideHudChange={(val) => {
          setAutoHideHud(val);
          void persistReaderPref({ autoHideHud: val });
        }}
        onShowFloatingPagePillChange={(val) => {
          setShowFloatingPagePill(val);
          void persistReaderPref({ showFloatingPagePill: val });
        }}
        onOpenShortcutsHelp={() => {
          setDrawerOpen(false);
          setShowHelp(true);
        }}
      />

      {/* Keyboard shortcuts & gestures modal */}
      {showHelp && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setShowHelp(false)}
        >
          <div
            className="ky-reader-drawer w-full max-w-lg rounded-2xl border border-white/15 p-5 text-slate-200 shadow-2xl backdrop-blur-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-2.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <CircleHelp className="h-4 w-4 text-[var(--ky-accent-text)]" />
                {t('reader.helpTitle')}
              </div>
              <button
                type="button"
                aria-label={t('common.close')}
                onClick={() => setShowHelp(false)}
                className="rounded-full bg-white/[0.08] p-1.5 text-slate-300 transition hover:bg-white/[0.15] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <ul className="space-y-1.5 text-xs text-slate-300">
              <li>{t('reader.helpKeyArrows')}</li>
              <li>{t('reader.helpKeyScroll')}</li>
              <li>{t('reader.helpKeySpace')}</li>
              <li>{t('reader.helpKeyHomeEnd')}</li>
              <li>{t('reader.helpKeyZoom')}</li>
              <li>{t('reader.helpKeyMode')}</li>
              <li>{t('reader.helpKeyDirection')}</li>
              <li>{t('reader.helpKeyFit')}</li>
              <li>{t('reader.helpKeyDrawer')}</li>
              <li>{t('reader.helpKeyChapters')}</li>
              <li>{t('reader.helpKeyFullscreen')}</li>
              <li>{t('reader.helpKeyHelp')}</li>
              <li>{t('reader.helpKeyEsc')}</li>
              <li className="border-t border-white/10 pt-2 text-slate-400">
                {t('reader.helpClickZones')}
              </li>
              <li className="text-slate-400">{t('reader.helpGestures')}</li>
            </ul>
          </div>
        </div>
      )}

      {/* Main reader canvas */}
      {loadingPages ? (
        <div className="flex min-h-dvh flex-col items-center justify-center gap-3 text-sm text-slate-400">
          <Loader2 className="h-8 w-8 animate-spin text-[var(--ky-accent)]" />
          <p>{t('reader.fetchingPages')}</p>
        </div>
      ) : pageError?.kind === 'cloudflare' ? (
        <div className="mx-auto flex min-h-dvh max-w-2xl items-center px-4">
          <CloudflareBanner
            sourceName={source?.name ?? 'Source'}
            url={pageError.url}
            probeUrl={pageError.probeUrl}
            onRetry={() => setReloadNonce((n) => n + 1)}
          />
        </div>
      ) : pageError ? (
        <div className="mx-auto flex min-h-dvh max-w-lg flex-col items-center justify-center gap-4 px-4 text-center">
          <div className="w-full rounded-2xl border border-rose-500/35 bg-rose-500/12 p-5 text-sm text-rose-200">
            {pageError.message}
          </div>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="ky-btn-primary inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-semibold"
          >
            <RotateCcw className="h-4 w-4" />
            {t('common.retry')}
          </button>
        </div>
      ) : readerMode === 'webtoon' ? (
        webtoonSessionKey === sessionKey && webtoonSegments.length > 0 ? (
          <WebtoonStage
            key={sessionKey}
            sessionKey={sessionKey}
            segments={webtoonSegments}
            activeChapterId={activeChapterId}
            mangaTitle={manga?.title}
            sourceName={source?.name}
            sourceBaseUrl={source?.baseUrl}
            webtoonWidth={webtoonWidth}
            webtoonGap={webtoonGap}
            zoomPercent={zoomPercent}
            continuousWebtoon={continuousWebtoon}
            currentPage={currentPage}
            seekTargetRef={seekTargetRef}
            scrollToPageRef={scrollToPageRef}
            capturePrependAnchorRef={capturePrependAnchorRef}
            captureZoomAnchorRef={captureWebtoonZoomAnchorRef}
            drawerOpen={drawerOpen}
            prevBeforeFirstChapter={prevBeforeFirstChapter}
            nextAfterLastChapter={nextAfterLastChapter}
            loadingPrev={loadingPrevChapter}
            loadingNext={loadingNextChapter}
            onActivePositionChange={handleWebtoonActivePositionChange}
            onZoomChange={(val) => handleZoomChange(val)}
            onPageLoaded={handleWebtoonPageLoaded}
            onChapterReachedEnd={handleWebtoonChapterReachedEnd}
            onRequestPrevChapter={loadPrevWebtoonChapter}
            onRequestNextChapter={loadNextWebtoonChapter}
            onRetrySegment={retryWebtoonSegment}
            onToggleHud={() => setShowHud((v) => !v)}
            onCloseDrawer={() => setDrawerOpen(false)}
            onGoToChapter={(targetId) => goToChapter(targetId)}
            onBackToManga={handleBackToManga}
            onProgrammaticScroll={markProgrammaticScroll}
          />
        ) : (
          <div className="flex min-h-dvh flex-col items-center justify-center gap-3 text-sm text-slate-400">
            <Loader2 className="h-8 w-8 animate-spin text-[var(--ky-accent)]" />
            <p>{t('reader.fetchingPages')}</p>
          </div>
        )
      ) : (
        <PagedStage
          chapterId={activeChapterId}
          chapterTitle={activeChapter?.title}
          mangaTitle={manga?.title}
          readerMode={readerMode}
          direction={direction}
          pageFitMode={pageFitMode}
          zoomPercent={zoomPercent}
          doublePageGap={doublePageGap}
          pages={activePages}
          spreads={spreads}
          currentPage={currentPage}
          currentSpreadIndex={currentSpreadIndex}
          pageDimensions={pageDimensions}
          sourceBaseUrl={source?.baseUrl}
          isOfflineCached={activeIsOfflineCached}
          showHud={showHud}
          drawerOpen={drawerOpen}
          showEndCard={showEndCard}
          canGoPrev={canGoPrev}
          canGoNext={canGoNext}
          prevChapter={prevChapter}
          nextChapter={nextChapter}
          scrollContainerRef={pagedScrollRef}
          captureZoomAnchorRef={capturePagedZoomAnchorRef}
          onStep={goStep}
          onZoomChange={handleZoomChange}
          onPageLoaded={handlePagedPageLoaded}
          onToggleHud={() => setShowHud((v) => !v)}
          onCloseDrawer={() => setDrawerOpen(false)}
          onDismissEndCard={() => setShowEndCard(false)}
          onGoToChapter={(targetId) => goToChapter(targetId)}
          onBackToManga={handleBackToManga}
        />
      )}

      {/* Transient zoom indicator toast */}
      {zoomToastVisible && (
        <div
          data-no-stage-tap="true"
          data-zoom-toast="true"
          className={`fixed left-1/2 z-40 -translate-x-1/2 transition-all duration-150 ${
            showHud ? 'top-16' : 'top-4'
          }`}
        >
          <button
            type="button"
            onClick={() => handleZoomChange(100, { captureAnchor: true })}
            title={t('reader.zoomReset')}
            className="ky-reader-bar ky-reader-toast inline-flex items-center gap-1.5 rounded-full border border-white/12 px-3.5 py-1 font-mono text-xs font-semibold tabular-nums text-white shadow-lg backdrop-blur-md transition hover:border-white/25"
          >
            <span>{zoomPercent}%</span>
            {zoomPercent !== 100 && <RotateCcw className="h-3 w-3 text-slate-300" />}
          </button>
        </div>
      )}

      {/* Subtle corner page indicator when HUD is hidden */}
      {!showHud &&
        !drawerOpen &&
        showFloatingPagePill &&
        activePages.length > 0 &&
        !showEndCard && (
          <button
            type="button"
            data-no-stage-tap="true"
            onClick={() => setShowHud(true)}
            title={t('reader.showControls')}
            className="fixed bottom-3 right-3 z-20 rounded-full border border-white/10 bg-black/55 px-2.5 py-1 font-mono text-[11px] font-medium text-white/80 backdrop-blur-sm transition hover:bg-black/80 hover:text-white"
          >
            {pillLabel}
          </button>
        )}

      <ReaderFooter
        visible={(showHud || chapterMenuOpen) && !loadingPages && !pageError && !showEndCard}
        readerMode={readerMode}
        direction={direction}
        currentPage={currentPage}
        totalPages={activePages.length}
        activeSpreadPages={activeSpreadPages}
        bufferedIndices={bufferedIndices}
        canGoPrev={canGoPrev}
        canGoNext={canGoNext}
        onStep={(delta) => goStep(delta, { fromHud: true })}
        onJumpToPage={jumpToPage}
        onToggleDirection={handleToggleDirection}
        onHudPointerEnter={() => {
          footerHoveredRef.current = true;
        }}
        onHudPointerLeave={() => {
          footerHoveredRef.current = false;
        }}
      />
    </div>
  );
}
