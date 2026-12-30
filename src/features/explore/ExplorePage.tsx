import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  BookOpen,
  Compass,
  FolderGit2,
  LayoutGrid,
  List,
  Loader2,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  TrendingUp,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { navigate, replaceHashSilently } from '@/src/app/router';
import { AntiHotlinkImage } from '@/src/components/AntiHotlinkImage';
import { CloudflareBanner } from '@/src/components/CloudflareBanner';
import { SourceIcon } from '@/src/components/SourceIcon';
import { ToggleSwitch } from '@/src/components/ToggleSwitch';
import { db } from '@/src/core/db/db';
import { upsertMangaFromCatalogueItem } from '@/src/core/db/mangaRepository';
import { runWithAutoCloudflarePopup } from '@/src/core/extension/cfAutoVerify';
import { useTranslation } from '@/src/core/i18n';
import { parserEngine } from '@/src/core/parser/engine';
import { CloudflareChallengeError } from '@/src/core/parser/httpClient';
import { setSourceFavorite } from '@/src/core/parser/repositoryService';
import type { InstalledSourceRecord } from '@/src/core/types/manga';
import type { ParsedCatalogueItem } from '@/src/core/types/source';
import { rankAndFilterSearchResults } from '@/src/features/explore/searchRanking';
import {
  cardSizeToMinPx,
  type ExploreDisplayPrefs,
  persistExploreDisplayPrefs,
  readExploreDisplayPrefs,
  useExploreMetadata,
} from '@/src/features/explore/useExploreMetadata';

const EXPLORE_LAST_SOURCE_KEY = 'kumoyomi:explore_last_source';
const EXPLORE_LAST_MODE_KEY = 'kumoyomi:explore_last_mode';
const MAX_VISIBLE_SOURCE_PILLS = 10;

function readStoredExploreSource(): string {
  try {
    return sessionStorage.getItem(EXPLORE_LAST_SOURCE_KEY) ?? '';
  } catch {
    return '';
  }
}

function readStoredExploreMode(): 'popular' | 'latest' {
  try {
    return sessionStorage.getItem(EXPLORE_LAST_MODE_KEY) === 'latest' ? 'latest' : 'popular';
  } catch {
    return 'popular';
  }
}

function persistExploreSelection(sourceId?: string, mode?: 'popular' | 'latest') {
  try {
    if (sourceId) sessionStorage.setItem(EXPLORE_LAST_SOURCE_KEY, sourceId);
    if (mode) sessionStorage.setItem(EXPLORE_LAST_MODE_KEY, mode);
  } catch {
    // Ignore storage errors
  }
}

interface ExplorePageProps {
  initialSourceId?: string;
  initialMode?: 'popular' | 'latest';
  initialQuery?: string;
}

interface SourceSearchState {
  source: InstalledSourceRecord;
  status: 'loading' | 'done' | 'cloudflare' | 'error';
  items: ParsedCatalogueItem[];
  page: number;
  hasNextPage: boolean;
  loadingMore?: boolean;
  errorMessage?: string;
  cloudflareUrl?: string;
  cloudflareProbeUrl?: string;
}

type BrowseErrorState =
  | { kind: 'cloudflare'; url: string; probeUrl?: string; failedPage: number }
  | { kind: 'error'; message: string; failedPage: number }
  | null;

function deduplicateItems(
  existing: ParsedCatalogueItem[],
  incoming: ParsedCatalogueItem[],
): { combined: ParsedCatalogueItem[]; addedCount: number } {
  const seen = new Set(existing.map((it) => `${it.sourceId}::${it.url}`));
  const fresh: ParsedCatalogueItem[] = [];
  for (const item of incoming) {
    const key = `${item.sourceId}::${item.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(item);
  }
  return {
    combined: fresh.length > 0 ? [...existing, ...fresh] : existing,
    addedCount: fresh.length,
  };
}

export function ExplorePage({
  initialSourceId,
  initialMode,
  initialQuery,
}: ExplorePageProps) {
  const { t, formatDate } = useTranslation();
  const allSources = useLiveQuery(() => db.sources.toArray(), [], []) ?? [];
  const enabledSources = useMemo(() => allSources.filter((s) => s.enabled), [allSources]);
  const sourceById = useMemo(
    () => new Map(allSources.map((s) => [s.id, s])),
    [allSources],
  );

  const [searchInput, setSearchInput] = useState(initialQuery ?? '');
  const [activeQuery, setActiveQuery] = useState(initialQuery ?? '');
  const [searchStates, setSearchStates] = useState<Record<string, SourceSearchState>>({});

  const [selectedSourceId, setSelectedSourceId] = useState<string>(
    () => initialSourceId ?? readStoredExploreSource(),
  );
  const [showAllSources, setShowAllSources] = useState(false);
  const [browseMode, setBrowseMode] = useState<'popular' | 'latest'>(
    () => initialMode ?? (initialSourceId ? 'popular' : readStoredExploreMode()),
  );
  const [browsePage, setBrowsePage] = useState(1);
  const [browseItems, setBrowseItems] = useState<ParsedCatalogueItem[]>([]);
  const [browseHasNext, setBrowseHasNext] = useState(false);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState<BrowseErrorState>(null);
  const [displayPrefs, setDisplayPrefs] = useState<ExploreDisplayPrefs>(readExploreDisplayPrefs);
  const [displayMenuOpen, setDisplayMenuOpen] = useState(false);
  const [showPartialMatches, setShowPartialMatches] = useState(false);
  const displayMenuRef = useRef<HTMLDivElement | null>(null);

  const updateDisplayPrefs = useCallback((patch: Partial<ExploreDisplayPrefs>) => {
    setDisplayPrefs((prev) => {
      const next = { ...prev, ...patch };
      persistExploreDisplayPrefs(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!displayMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (displayMenuRef.current && !displayMenuRef.current.contains(e.target as Node)) {
        setDisplayMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDisplayMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [displayMenuOpen]);

  useEffect(() => {
    setShowPartialMatches(false);
  }, [activeQuery]);

  const searchRunId = useRef(0);
  const browseRunId = useRef(0);
  const browseItemsRef = useRef<ParsedCatalogueItem[]>([]);
  const browseLoadingRef = useRef(false);
  const searchStatesRef = useRef<Record<string, SourceSearchState>>({});
  searchStatesRef.current = searchStates;
  const searchLoadingMoreRef = useRef(false);
  const lastExecutedQueryRef = useRef<string>('');

  const browseSentinelRef = useRef<HTMLDivElement | null>(null);
  const searchSentinelRef = useRef<HTMLDivElement | null>(null);

  const orderedSources = useMemo(
    () =>
      [...enabledSources].sort((a, b) => {
        if (Boolean(a.favorite) !== Boolean(b.favorite)) return a.favorite ? -1 : 1;
        return a.name.localeCompare(b.name, 'fr');
      }),
    [enabledSources],
  );
  const favoriteSources = useMemo(
    () => orderedSources.filter((s) => Boolean(s.favorite)),
    [orderedSources],
  );
  const nonFavoriteSources = useMemo(
    () => orderedSources.filter((s) => !s.favorite),
    [orderedSources],
  );
  const activeBrowseSource = selectedSourceId ? sourceById.get(selectedSourceId) : orderedSources[0];
  const hasSourceOverflow = orderedSources.length > MAX_VISIBLE_SOURCE_PILLS;
  const visibleNonFavoriteSources = useMemo(() => {
    if (!hasSourceOverflow || showAllSources) {
      return nonFavoriteSources;
    }
    const remainingSlots = Math.max(0, MAX_VISIBLE_SOURCE_PILLS - favoriteSources.length);
    const activeIsNonFav = Boolean(activeBrowseSource && !activeBrowseSource.favorite);
    const result: InstalledSourceRecord[] = [];
    if (activeIsNonFav && activeBrowseSource) {
      result.push(activeBrowseSource);
    }
    for (const src of nonFavoriteSources) {
      if (result.length >= Math.max(remainingSlots, activeIsNonFav ? 1 : 0)) break;
      if (src.id === activeBrowseSource?.id) continue;
      result.push(src);
    }
    return result;
  }, [activeBrowseSource, favoriteSources.length, hasSourceOverflow, nonFavoriteSources, showAllSources]);
  const hiddenSourcesCount = Math.max(
    0,
    orderedSources.length - (favoriteSources.length + visibleNonFavoriteSources.length),
  );

  // 1. Synchronize source & mode whenever URL route changes (mount, navigate, or browser Back / Forward)
  useEffect(() => {
    if (initialSourceId) {
      setSelectedSourceId(initialSourceId);
      const targetMode = initialMode ?? 'popular';
      setBrowseMode(targetMode);
      persistExploreSelection(initialSourceId, targetMode);
    } else if (initialMode) {
      setBrowseMode(initialMode);
      persistExploreSelection(undefined, initialMode);
    }
  }, [initialSourceId, initialMode]);

  // 2. When visiting bare #/explore without ?source=, restore last used source (or first enabled)
  //    and stamp the current history slot silently so Back from MangaDetail returns to the same source.
  useEffect(() => {
    if (initialSourceId || orderedSources.length === 0) return;
    const stored = readStoredExploreSource();
    const resolvedId =
      stored && orderedSources.some((s) => s.id === stored)
        ? stored
        : orderedSources[0]!.id;
    const resolvedMode = initialMode ?? readStoredExploreMode();
    setSelectedSourceId(resolvedId);
    setBrowseMode(resolvedMode);
    persistExploreSelection(resolvedId, resolvedMode);
    replaceHashSilently({
      name: 'explore',
      sourceId: resolvedId,
      mode: resolvedMode,
      query: initialQuery || undefined,
    });
  }, [initialSourceId, initialMode, initialQuery, orderedSources]);

  const handleSelectSource = useCallback(
    (nextSourceId: string) => {
      if (!nextSourceId) return;
      setSelectedSourceId(nextSourceId);
      persistExploreSelection(nextSourceId, browseMode);
      navigate({
        name: 'explore',
        sourceId: nextSourceId,
        mode: browseMode,
      });
    },
    [browseMode],
  );

  const handleSelectBrowseMode = useCallback(
    (nextMode: 'popular' | 'latest') => {
      setBrowseMode(nextMode);
      const targetSourceId = activeBrowseSource?.id ?? selectedSourceId;
      persistExploreSelection(targetSourceId || undefined, nextMode);
      navigate({
        name: 'explore',
        sourceId: targetSourceId || undefined,
        mode: nextMode,
      });
    },
    [activeBrowseSource?.id, selectedSourceId],
  );

  async function runParallelSearch(queryText: string, syncHistory = true) {
    const trimmed = queryText.trim();
    lastExecutedQueryRef.current = trimmed;
    setActiveQuery(trimmed);
    searchLoadingMoreRef.current = false;
    if (syncHistory) {
      const targetSourceId = activeBrowseSource?.id ?? selectedSourceId;
      navigate({
        name: 'explore',
        sourceId: targetSourceId || undefined,
        mode: browseMode,
        query: trimmed || undefined,
      });
    }
    if (!trimmed) {
      setSearchStates({});
      return;
    }

    const runId = ++searchRunId.current;
    const initial: Record<string, SourceSearchState> = {};
    for (const src of enabledSources) {
      initial[src.id] = {
        source: src,
        status: 'loading',
        items: [],
        page: 1,
        hasNextPage: false,
      };
    }
    setSearchStates(initial);

    await Promise.all(
      enabledSources.map(async (src) => {
        try {
          const res = await parserEngine.search(src.resolvedConfig, trimmed, 1);
          if (searchRunId.current !== runId) return;
          const { combined } = deduplicateItems([], res.items);
          setSearchStates((prev) => ({
            ...prev,
            [src.id]: {
              source: src,
              status: 'done',
              items: combined,
              page: 1,
              hasNextPage: combined.length > 0 && res.hasNextPage,
            },
          }));
        } catch (err) {
          if (searchRunId.current !== runId) return;
          if (err instanceof CloudflareChallengeError) {
            setSearchStates((prev) => ({
              ...prev,
              [src.id]: {
                source: src,
                status: 'cloudflare',
                items: [],
                page: 1,
                hasNextPage: false,
                cloudflareUrl: err.url,
                cloudflareProbeUrl: err.requestUrl,
              },
            }));
          } else {
            setSearchStates((prev) => ({
              ...prev,
              [src.id]: {
                source: src,
                status: 'error',
                items: [],
                page: 1,
                hasNextPage: false,
                errorMessage: err instanceof Error ? err.message : t('explore.networkError'),
              },
            }));
          }
        }
      }),
    );
  }

  const loadMoreSearchResults = useCallback(async () => {
    if (!activeQuery || searchLoadingMoreRef.current) return;
    const candidates = Object.values(searchStatesRef.current).filter(
      (st) => st.status === 'done' && st.hasNextPage && !st.loadingMore,
    );
    if (candidates.length === 0) return;

    const runId = searchRunId.current;
    searchLoadingMoreRef.current = true;
    setSearchStates((prev) => {
      const next = { ...prev };
      for (const c of candidates) {
        const cur = next[c.source.id];
        if (cur) {
          next[c.source.id] = { ...cur, loadingMore: true };
        }
      }
      return next;
    });

    try {
      await Promise.all(
        candidates.map(async (st) => {
          const nextPage = st.page + 1;
          try {
            const res = await parserEngine.search(st.source.resolvedConfig, activeQuery, nextPage);
            if (searchRunId.current !== runId) return;
            setSearchStates((prev) => {
              const cur = prev[st.source.id];
              if (!cur) return prev;
              const { combined, addedCount } = deduplicateItems(cur.items, res.items);
              return {
                ...prev,
                [st.source.id]: {
                  ...cur,
                  items: combined,
                  page: nextPage,
                  hasNextPage: addedCount > 0 && res.hasNextPage,
                  loadingMore: false,
                },
              };
            });
          } catch {
            if (searchRunId.current !== runId) return;
            setSearchStates((prev) => {
              const cur = prev[st.source.id];
              if (!cur) return prev;
              return {
                ...prev,
                [st.source.id]: {
                  ...cur,
                  hasNextPage: false,
                  loadingMore: false,
                },
              };
            });
          }
        }),
      );
    } finally {
      if (searchRunId.current === runId) {
        searchLoadingMoreRef.current = false;
      }
    }
  }, [activeQuery]);

  async function retrySingleSourceSearch(src: InstalledSourceRecord) {
    if (!activeQuery) return;
    setSearchStates((prev) => ({
      ...prev,
      [src.id]: { source: src, status: 'loading', items: [], page: 1, hasNextPage: false },
    }));
    try {
      const res = await runWithAutoCloudflarePopup(() =>
        parserEngine.search(src.resolvedConfig, activeQuery, 1),
      );
      const { combined } = deduplicateItems([], res.items);
      setSearchStates((prev) => ({
        ...prev,
        [src.id]: {
          source: src,
          status: 'done',
          items: combined,
          page: 1,
          hasNextPage: combined.length > 0 && res.hasNextPage,
        },
      }));
    } catch (err) {
      if (err instanceof CloudflareChallengeError) {
        setSearchStates((prev) => ({
          ...prev,
          [src.id]: {
            source: src,
            status: 'cloudflare',
            items: [],
            page: 1,
            hasNextPage: false,
            cloudflareUrl: err.url,
            cloudflareProbeUrl: err.requestUrl,
          },
        }));
      } else {
        setSearchStates((prev) => ({
          ...prev,
          [src.id]: {
            source: src,
            status: 'error',
            items: [],
            page: 1,
            hasNextPage: false,
            errorMessage: err instanceof Error ? err.message : t('explore.networkError'),
          },
        }));
      }
    }
  }

  const loadBrowseCatalogue = useCallback(
    async (
      src: InstalledSourceRecord,
      mode: 'popular' | 'latest',
      pageNum: number,
      append: boolean,
    ) => {
      if (append && browseLoadingRef.current) return;

      const runId = ++browseRunId.current;
      browseLoadingRef.current = true;
      setBrowseLoading(true);
      setBrowseError(null);
      if (!append) {
        browseItemsRef.current = [];
        setBrowseItems([]);
        setBrowseHasNext(false);
        setBrowsePage(1);
      }

      try {
        const pageRes = await runWithAutoCloudflarePopup(() =>
          mode === 'popular'
            ? parserEngine.getPopular(src.resolvedConfig, pageNum)
            : parserEngine.getLatest(src.resolvedConfig, pageNum),
        );
        if (browseRunId.current !== runId) return;

        const baseList = append ? browseItemsRef.current : [];
        const { combined, addedCount } = deduplicateItems(baseList, pageRes.items);
        browseItemsRef.current = combined;
        setBrowseItems(combined);
        setBrowsePage(pageNum);
        // Guard against infinite loops if a source repeats the exact same page with hasNextPage=true
        setBrowseHasNext(append ? addedCount > 0 && pageRes.hasNextPage : pageRes.hasNextPage);
      } catch (err) {
        if (browseRunId.current !== runId) return;
        if (err instanceof CloudflareChallengeError) {
          setBrowseError({
            kind: 'cloudflare',
            url: err.url,
            probeUrl: err.requestUrl,
            failedPage: pageNum,
          });
        } else {
          setBrowseError({
            kind: 'error',
            message: err instanceof Error ? err.message : t('explore.catalogueError'),
            failedPage: pageNum,
          });
        }
      } finally {
        if (browseRunId.current === runId) {
          browseLoadingRef.current = false;
          setBrowseLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    const routeQuery = (initialQuery ?? '').trim();
    if (routeQuery === lastExecutedQueryRef.current) return;
    if (!routeQuery) {
      lastExecutedQueryRef.current = '';
      setSearchInput('');
      setActiveQuery('');
      setSearchStates({});
      return;
    }
    if (enabledSources.length === 0) return;
    setSearchInput(routeQuery);
    void runParallelSearch(routeQuery, false);
  }, [initialQuery, enabledSources.length]);

  useEffect(() => {
    if (activeQuery || !activeBrowseSource) return;
    void loadBrowseCatalogue(activeBrowseSource, browseMode, 1, false);
  }, [activeQuery, activeBrowseSource?.id, browseMode, loadBrowseCatalogue]);

  // Automatic infinite scroll for Browse catalogue (Popular / Latest)
  useEffect(() => {
    if (
      activeQuery ||
      !activeBrowseSource ||
      !browseHasNext ||
      browseLoading ||
      browseError ||
      browseItems.length === 0
    ) {
      return;
    }

    const sentinel = browseSentinelRef.current;
    if (!sentinel) return;

    let triggered = false;
    const shouldTriggerNow = () => {
      const rect = sentinel.getBoundingClientRect();
      // If page 1 already overflows the viewport, wait until user actually scrolls before 500px lookahead
      if (window.scrollY <= 40) {
        return rect.top <= window.innerHeight + 60;
      }
      return rect.top <= window.innerHeight + 500;
    };
    const triggerNextPage = () => {
      if (triggered || browseLoadingRef.current || !shouldTriggerNow()) return;
      triggered = true;
      void loadBrowseCatalogue(activeBrowseSource, browseMode, browsePage + 1, true);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          triggerNextPage();
        }
      },
      { rootMargin: '550px 0px' },
    );
    observer.observe(sentinel);

    let rafId = 0;
    const checkViewportProximity = () => {
      rafId = 0;
      if (triggered || browseLoadingRef.current) return;
      if (shouldTriggerNow()) {
        triggerNextPage();
      }
    };

    const scheduleCheck = () => {
      if (!rafId) {
        rafId = requestAnimationFrame(checkViewportProximity);
      }
    };

    window.addEventListener('scroll', scheduleCheck, { passive: true });
    window.addEventListener('resize', scheduleCheck, { passive: true });
    scheduleCheck();

    return () => {
      observer.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', scheduleCheck);
      window.removeEventListener('resize', scheduleCheck);
    };
  }, [
    activeQuery,
    activeBrowseSource,
    browseMode,
    browsePage,
    browseHasNext,
    browseLoading,
    browseError,
    browseItems.length,
    loadBrowseCatalogue,
  ]);

  const rankedSearch = useMemo(() => {
    const flat: Array<{ source: InstalledSourceRecord; item: ParsedCatalogueItem }> = [];
    for (const st of Object.values(searchStates)) {
      if (st.status !== 'done') continue;
      for (const item of st.items) {
        flat.push({ source: st.source, item });
      }
    }
    return rankAndFilterSearchResults(flat, activeQuery);
  }, [searchStates, activeQuery]);

  const visibleSearchEntries = showPartialMatches
    ? [...rankedSearch.primary, ...rankedSearch.partial]
    : rankedSearch.primary;

  const browseEntries = useMemo(
    () =>
      activeBrowseSource
        ? browseItems.map((item) => ({ source: activeBrowseSource, item }))
        : [],
    [activeBrowseSource, browseItems],
  );

  const metadataEntries = activeQuery ? visibleSearchEntries : browseEntries;
  const { metaByKey, pausedSourceIds, activeFetching, registerCardRef } = useExploreMetadata({
    entries: metadataEntries,
    showChapterCount: displayPrefs.showChapterCount,
    showDescription: displayPrefs.showDescription,
    showLatestDate: displayPrefs.showLatestDate,
    resetToken: activeQuery
      ? `search:${activeQuery}`
      : `browse:${activeBrowseSource?.id ?? ''}:${browseMode}`,
  });

  const cardMinPx = cardSizeToMinPx(displayPrefs.cardSize);
  const gridTemplateStyle = useMemo(
    () => ({ gridTemplateColumns: `repeat(auto-fill, minmax(${cardMinPx}px, 1fr))` }),
    [cardMinPx],
  );

  const anySourceLoading = Object.values(searchStates).some((s) => s.status === 'loading');
  const anySearchHasNext = Object.values(searchStates).some(
    (s) => s.status === 'done' && s.hasNextPage,
  );
  const anySearchLoadingMore = Object.values(searchStates).some((s) => Boolean(s.loadingMore));

  // Automatic infinite scroll for Search results when any source has additional pages
  useEffect(() => {
    if (
      !activeQuery ||
      anySourceLoading ||
      anySearchLoadingMore ||
      !anySearchHasNext ||
      rankedSearch.primary.length === 0
    ) {
      return;
    }

    const sentinel = searchSentinelRef.current;
    if (!sentinel) return;

    let triggered = false;
    const shouldTriggerNow = () => {
      const rect = sentinel.getBoundingClientRect();
      if (window.scrollY <= 40) {
        return rect.top <= window.innerHeight + 60;
      }
      return rect.top <= window.innerHeight + 500;
    };
    const triggerMore = () => {
      if (triggered || searchLoadingMoreRef.current || !shouldTriggerNow()) return;
      triggered = true;
      void loadMoreSearchResults();
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          triggerMore();
        }
      },
      { rootMargin: '550px 0px' },
    );
    observer.observe(sentinel);

    let rafId = 0;
    const checkProximity = () => {
      rafId = 0;
      if (triggered || searchLoadingMoreRef.current) return;
      if (shouldTriggerNow()) {
        triggerMore();
      }
    };
    const scheduleCheck = () => {
      if (!rafId) rafId = requestAnimationFrame(checkProximity);
    };

    window.addEventListener('scroll', scheduleCheck, { passive: true });
    window.addEventListener('resize', scheduleCheck, { passive: true });
    scheduleCheck();

    return () => {
      observer.disconnect();
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', scheduleCheck);
      window.removeEventListener('resize', scheduleCheck);
    };
  }, [
    activeQuery,
    anySourceLoading,
    anySearchLoadingMore,
    anySearchHasNext,
    rankedSearch.primary.length,
    loadMoreSearchResults,
  ]);

  async function handleOpenCatalogueItem(item: ParsedCatalogueItem) {
    const { manga } = await upsertMangaFromCatalogueItem(item);
    navigate({ name: 'manga', mangaId: manga.id, sourceId: item.sourceId });
  }

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    void runParallelSearch(searchInput);
  }

  if (enabledSources.length === 0) {
    return (
      <div className="ky-surface rounded-2xl border border-dashed p-10 text-center">
        <FolderGit2 className="ky-muted mx-auto h-9 w-9 stroke-[1.5]" />
        <h2 className="ky-heading mt-3 text-base font-semibold">{t('explore.noSourcesTitle')}</h2>
        <p className="ky-muted mx-auto mt-1.5 max-w-md text-sm">{t('explore.noSourcesDesc')}</p>
        <button
          type="button"
          onClick={() => navigate({ name: 'sources' })}
          className="ky-btn-primary mt-5 inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-semibold"
        >
          {t('explore.manageSources')}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="ky-heading text-2xl font-semibold tracking-tight">
              {t('explore.title')}
            </h1>
            <p className="ky-muted mt-1 text-sm">{t('explore.subtitle')}</p>
          </div>
        </div>

        <form
          onSubmit={handleSearchSubmit}
          className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-2.5"
        >
          <div className="relative min-w-0 w-full sm:flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ky-text-soft)]" />
            <input
              id="global-search-input"
              type="search"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                if (!e.target.value.trim() && activeQuery) {
                  lastExecutedQueryRef.current = '';
                  setActiveQuery('');
                  setSearchStates({});
                  const targetSourceId = activeBrowseSource?.id ?? selectedSourceId;
                  navigate({
                    name: 'explore',
                    sourceId: targetSourceId || undefined,
                    mode: browseMode,
                  });
                }
              }}
              placeholder={t('explore.searchPlaceholder')}
              className="ky-input h-10 w-full rounded-full pl-10 pr-4 text-sm"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={!searchInput.trim()}
              className="ky-btn-primary inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold disabled:opacity-50 sm:flex-initial"
            >
              {anySourceLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              {t('common.search')}
            </button>
            {activeQuery && (
              <button
                type="button"
                onClick={() => {
                  lastExecutedQueryRef.current = '';
                  setSearchInput('');
                  setActiveQuery('');
                  setSearchStates({});
                  const targetSourceId = activeBrowseSource?.id ?? selectedSourceId;
                  navigate({
                    name: 'explore',
                    sourceId: targetSourceId || undefined,
                    mode: browseMode,
                  });
                }}
                className="ky-btn-secondary h-10 rounded-full px-4 text-xs font-medium"
              >
                {t('common.clear')}
              </button>
            )}
          </div>
        </form>
      </header>

      {activeQuery ? (
        <section className="space-y-4">
          {/* Statuts par source en direct */}
          <div className="flex flex-wrap items-center gap-2">
            {Object.values(searchStates).map((st) => (
              <span
                key={st.source.id}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium tabular-nums ${
                  st.status === 'loading'
                    ? 'ky-surface-2 ky-muted'
                    : st.status === 'done'
                      ? 'ky-status-success'
                      : st.status === 'cloudflare'
                        ? 'ky-status-warning'
                        : 'ky-status-danger'
                }`}
              >
                {st.status === 'loading' || st.loadingMore ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <SourceIcon
                    size="xs"
                    name={st.source.name}
                    iconUrl={st.source.resolvedConfig?.iconUrl}
                    baseUrl={st.source.baseUrl}
                  />
                )}
                <span>{st.source.name}</span>
                {st.status === 'done' && <span>({st.items.length})</span>}
                {st.status === 'cloudflare' && <span>(Cloudflare)</span>}
                {st.status === 'error' && <span>({t('common.error')})</span>}
              </span>
            ))}
          </div>

          {/* Bannières Cloudflare / Erreurs isolées par source */}
          <div className="space-y-2.5">
            {Object.values(searchStates)
              .filter((st) => st.status === 'cloudflare' && st.cloudflareUrl)
              .map((st) => (
                <CloudflareBanner
                  key={st.source.id}
                  sourceName={st.source.name}
                  url={st.cloudflareUrl!}
                  probeUrl={st.cloudflareProbeUrl}
                  compact
                  onRetry={() => void retrySingleSourceSearch(st.source)}
                />
              ))}
            {Object.values(searchStates)
              .filter((st) => st.status === 'error')
              .map((st) => (
                <div
                  key={st.source.id}
                  className="ky-status-danger flex items-center gap-2 rounded-2xl border px-3.5 py-2.5 text-xs"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>
                    <strong>{st.source.name}</strong> : {st.errorMessage}
                  </span>
                </div>
              ))}
          </div>

          {/* Grille / Liste des résultats par source (sans fusion entre sources) */}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-toggle-chapter-count="true"
              aria-pressed={displayPrefs.showChapterCount}
              onClick={() => updateDisplayPrefs({ showChapterCount: !displayPrefs.showChapterCount })}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-all ${
                displayPrefs.showChapterCount ? 'ky-chip-active' : 'ky-btn-secondary'
              }`}
            >
              {activeFetching && displayPrefs.showChapterCount ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <BookOpen className="h-3.5 w-3.5" />
              )}
              <span>{t('explore.showChapterCount')}</span>
            </button>
            <div ref={displayMenuRef} className="relative">
              <button
                type="button"
                data-explore-display-btn="true"
                aria-expanded={displayMenuOpen}
                onClick={() => setDisplayMenuOpen((v) => !v)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-all ${
                  displayMenuOpen ? 'ky-chip-active' : 'ky-btn-secondary'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{t('explore.displaySettings')}</span>
              </button>
              {displayMenuOpen && (
                <div
                  data-explore-display-popover="true"
                  className="ky-surface absolute right-0 top-10 z-30 w-64 space-y-3 rounded-2xl border border-[var(--ky-border-strong)] p-3.5 text-xs shadow-2xl"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="ky-muted font-medium">{t('explore.viewModeLabel')}</span>
                    <div className="inline-flex items-center gap-1 rounded-full bg-[var(--ky-surface-2)] p-0.5">
                      <button
                        type="button"
                        data-explore-view="grid"
                        aria-pressed={displayPrefs.viewMode === 'grid'}
                        onClick={() => updateDisplayPrefs({ viewMode: 'grid' })}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          displayPrefs.viewMode === 'grid'
                            ? 'ky-btn-primary'
                            : 'ky-muted hover:text-[var(--ky-text-heading)]'
                        }`}
                      >
                        <LayoutGrid className="h-3 w-3" />
                        {t('explore.viewGrid')}
                      </button>
                      <button
                        type="button"
                        data-explore-view="list"
                        aria-pressed={displayPrefs.viewMode === 'list'}
                        onClick={() => updateDisplayPrefs({ viewMode: 'list' })}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                          displayPrefs.viewMode === 'list'
                            ? 'ky-btn-primary'
                            : 'ky-muted hover:text-[var(--ky-text-heading)]'
                        }`}
                      >
                        <List className="h-3 w-3" />
                        {t('explore.viewList')}
                      </button>
                    </div>
                  </div>
                  {displayPrefs.viewMode === 'grid' && (
                    <label className="block space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="ky-muted font-medium">{t('explore.cardSizeLabel')}</span>
                        <span className="ky-heading font-mono text-[11px] tabular-nums">
                          {cardMinPx}px
                        </span>
                      </div>
                      <input
                        type="range"
                        data-explore-card-size="true"
                        min={1}
                        max={5}
                        step={1}
                        value={displayPrefs.cardSize}
                        onChange={(e) =>
                          updateDisplayPrefs({
                            cardSize: Number(e.target.value) as ExploreDisplayPrefs['cardSize'],
                          })
                        }
                        className="w-full accent-[var(--ky-accent)]"
                      />
                    </label>
                  )}
                  <div className="flex items-center justify-between gap-3 border-t border-[var(--ky-border)] pt-2.5">
                    <span className="ky-muted">{t('explore.showDescription')}</span>
                    <ToggleSwitch
                      checked={displayPrefs.showDescription}
                      onChange={(checked) => updateDisplayPrefs({ showDescription: checked })}
                      ariaLabel={t('explore.showDescription')}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="ky-muted">{t('explore.showLatestDate')}</span>
                    <ToggleSwitch
                      checked={displayPrefs.showLatestDate}
                      onChange={(checked) => updateDisplayPrefs({ showLatestDate: checked })}
                      ariaLabel={t('explore.showLatestDate')}
                    />
                  </div>
                  {pausedSourceIds.length > 0 && (
                    <p className="text-[11px] text-[var(--ky-warning-text)]">
                      {t('explore.metadataPausedHint')}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {displayPrefs.viewMode === 'list' ? (
            <div data-search-list="true" className="space-y-2">
              {visibleSearchEntries.map(({ source, item }) => {
                const key = `${item.sourceId}::${item.url}`;
                const meta = metaByKey[key];
                return (
                  <button
                    key={key}
                    ref={registerCardRef(key)}
                    type="button"
                    data-search-card="true"
                    onClick={() => void handleOpenCatalogueItem(item)}
                    className="ky-card group flex w-full items-start gap-3 rounded-2xl p-2.5 text-left"
                  >
                    <div className="h-24 w-[68px] shrink-0 overflow-hidden rounded-xl bg-[var(--ky-surface-2)]">
                      <AntiHotlinkImage
                        src={item.coverUrl}
                        referer={source.baseUrl}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ky-surface-2)] px-2 py-0.5 text-[10px] font-medium">
                          <SourceIcon
                            size="xs"
                            name={source.name}
                            iconUrl={source.resolvedConfig?.iconUrl}
                            baseUrl={source.baseUrl}
                          />
                          <span>{source.name}</span>
                        </span>
                        {displayPrefs.showChapterCount && meta?.chapterCount !== undefined && (
                          <span className="ky-accent-badge rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums">
                            {t('explore.chapterCountBadge', { count: meta.chapterCount })}
                          </span>
                        )}
                        {displayPrefs.showLatestDate && meta?.latestChapterAt !== undefined && (
                          <span className="ky-badge rounded-full px-2 py-0.5 text-[10px] tabular-nums">
                            {formatDate(meta.latestChapterAt, {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </span>
                        )}
                        {meta?.loading && <Loader2 className="ky-soft h-3 w-3 animate-spin" />}
                      </div>
                      <h3 className="ky-heading line-clamp-1 text-sm font-semibold transition-colors group-hover:text-[var(--ky-accent-text)]">
                        {item.title}
                      </h3>
                      {displayPrefs.showDescription && meta?.description && (
                        <p className="ky-muted line-clamp-2 text-xs leading-relaxed">
                          {meta.description}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div data-search-grid="true" className="grid gap-3 sm:gap-4" style={gridTemplateStyle}>
              {visibleSearchEntries.map(({ source, item }) => {
                const key = `${item.sourceId}::${item.url}`;
                const meta = metaByKey[key];
                return (
                  <button
                    key={key}
                    ref={registerCardRef(key)}
                    type="button"
                    data-search-card="true"
                    onClick={() => void handleOpenCatalogueItem(item)}
                    className="ky-card group flex flex-col overflow-hidden rounded-2xl text-left"
                  >
                    <div className="relative aspect-[3/4] w-full overflow-hidden bg-[var(--ky-surface-2)]">
                      <AntiHotlinkImage
                        src={item.coverUrl}
                        referer={source.baseUrl}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                      <div className="absolute left-2 top-2 flex max-w-[calc(100%-16px)] flex-wrap gap-1">
                        <span className="ky-media-pill inline-flex max-w-full items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
                          <SourceIcon
                            size="xs"
                            name={source.name}
                            iconUrl={source.resolvedConfig?.iconUrl}
                            baseUrl={source.baseUrl}
                          />
                          <span className="truncate">{source.name}</span>
                        </span>
                      </div>
                      {displayPrefs.showChapterCount &&
                        (meta?.chapterCount !== undefined || meta?.loading) && (
                          <span className="ky-media-pill absolute bottom-2 right-2 rounded-full bg-black/75 px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-white backdrop-blur-sm">
                            {meta?.chapterCount !== undefined
                              ? `${meta.chapterCount} ch.`
                              : '...'}
                          </span>
                        )}
                      {displayPrefs.showLatestDate && meta?.latestChapterAt !== undefined && (
                        <span className="ky-media-pill absolute bottom-2 left-2 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium tabular-nums text-white backdrop-blur-sm">
                          {formatDate(meta.latestChapterAt, {
                            day: 'numeric',
                            month: 'short',
                          })}
                        </span>
                      )}
                    </div>
                    <div className="space-y-1 p-2.5 sm:p-3">
                      <h3 className="ky-heading line-clamp-2 text-xs font-medium leading-snug transition-colors group-hover:text-[var(--ky-accent-text)] sm:text-[13px]">
                        {item.title}
                      </h3>
                      {displayPrefs.showDescription && meta?.description && (
                        <p className="ky-soft line-clamp-2 text-[11px] leading-snug">
                          {meta.description}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}

              {(anySourceLoading || anySearchLoadingMore) &&
                Array.from({ length: 6 }).map((_, idx) => (
                  <div
                    key={`skel-${idx}`}
                    className="ky-surface overflow-hidden rounded-2xl border"
                  >
                    <div className="aspect-[3/4] w-full bg-[var(--ky-surface-2)]" />
                    <div className="space-y-2 p-3">
                      <div className="h-3.5 w-4/5 rounded bg-[var(--ky-surface-2)]" />
                      <div className="h-3 w-1/2 rounded bg-[var(--ky-surface-2)]" />
                    </div>
                  </div>
                ))}
            </div>
          )}

          {rankedSearch.partial.length > 0 && (
            <div className="flex justify-center">
              <button
                type="button"
                data-toggle-partial-results="true"
                onClick={() => setShowPartialMatches((v) => !v)}
                className="ky-btn-secondary rounded-full px-4 py-1.5 text-xs font-medium tabular-nums"
              >
                {showPartialMatches
                  ? t('explore.hidePartialResults')
                  : t('explore.showPartialResults', { count: rankedSearch.partial.length })}
              </button>
            </div>
          )}

          {!anySourceLoading && visibleSearchEntries.length === 0 && (
            <div className="ky-surface ky-muted rounded-2xl border p-8 text-center text-sm">
              {t('explore.noResults', { query: activeQuery })}
            </div>
          )}

          {/* Infinite scroll sentinel for Search */}
          {rankedSearch.primary.length > 0 && (
            <div
              ref={searchSentinelRef}
              data-infinite-sentinel="search"
              className="flex flex-col items-center justify-center gap-2 pb-4 pt-2"
            >
              {anySearchLoadingMore ? (
                <div className="ky-muted inline-flex items-center gap-2 text-xs font-medium">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--ky-accent-text)]" />
                  <span>{t('explore.loadingMore')}</span>
                </div>
              ) : anySearchHasNext ? (
                <button
                  type="button"
                  onClick={() => void loadMoreSearchResults()}
                  className="ky-btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium"
                >
                  {t('explore.loadMore')}
                </button>
              ) : !anySourceLoading ? (
                <p className="ky-soft text-xs tabular-nums">
                  {t('explore.endOfCatalogue', { count: visibleSearchEntries.length })}
                </p>
              ) : null}
            </div>
          )}
        </section>
      ) : (
        <section className="space-y-4">
          {/* Barre unifiée des sources + tri */}
          <div className="ky-surface space-y-3 rounded-2xl border p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <span className="ky-heading text-xs font-semibold">
                  {t('explore.sourceBarLabel').replace(/:\s*$/, '')}
                </span>
                <span className="ky-badge rounded-full px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums">
                  {orderedSources.length}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-toggle-chapter-count="true"
                  aria-pressed={displayPrefs.showChapterCount}
                  onClick={() =>
                    updateDisplayPrefs({ showChapterCount: !displayPrefs.showChapterCount })
                  }
                  className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-all ${
                    displayPrefs.showChapterCount ? 'ky-chip-active' : 'ky-btn-secondary'
                  }`}
                >
                  {activeFetching && displayPrefs.showChapterCount ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <BookOpen className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden sm:inline">{t('explore.showChapterCount')}</span>
                </button>

                <div ref={displayMenuRef} className="relative">
                  <button
                    type="button"
                    data-explore-display-btn="true"
                    aria-expanded={displayMenuOpen}
                    aria-label={t('explore.displaySettings')}
                    onClick={() => setDisplayMenuOpen((v) => !v)}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-all ${
                      displayMenuOpen ? 'ky-chip-active' : 'ky-btn-secondary'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">{t('explore.displaySettings')}</span>
                  </button>
                  {displayMenuOpen && (
                    <div
                      data-explore-display-popover="true"
                      className="ky-surface absolute right-0 top-11 z-30 w-64 space-y-3 rounded-2xl border border-[var(--ky-border-strong)] p-3.5 text-xs shadow-2xl"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="ky-muted font-medium">{t('explore.viewModeLabel')}</span>
                        <div className="inline-flex items-center gap-1 rounded-full bg-[var(--ky-surface-2)] p-0.5">
                          <button
                            type="button"
                            data-explore-view="grid"
                            aria-pressed={displayPrefs.viewMode === 'grid'}
                            onClick={() => updateDisplayPrefs({ viewMode: 'grid' })}
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                              displayPrefs.viewMode === 'grid'
                                ? 'ky-btn-primary'
                                : 'ky-muted hover:text-[var(--ky-text-heading)]'
                            }`}
                          >
                            <LayoutGrid className="h-3 w-3" />
                            {t('explore.viewGrid')}
                          </button>
                          <button
                            type="button"
                            data-explore-view="list"
                            aria-pressed={displayPrefs.viewMode === 'list'}
                            onClick={() => updateDisplayPrefs({ viewMode: 'list' })}
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                              displayPrefs.viewMode === 'list'
                                ? 'ky-btn-primary'
                                : 'ky-muted hover:text-[var(--ky-text-heading)]'
                            }`}
                          >
                            <List className="h-3 w-3" />
                            {t('explore.viewList')}
                          </button>
                        </div>
                      </div>
                      {displayPrefs.viewMode === 'grid' && (
                        <label className="block space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="ky-muted font-medium">
                              {t('explore.cardSizeLabel')}
                            </span>
                            <span className="ky-heading font-mono text-[11px] tabular-nums">
                              {cardMinPx}px
                            </span>
                          </div>
                          <input
                            type="range"
                            data-explore-card-size="true"
                            min={1}
                            max={5}
                            step={1}
                            value={displayPrefs.cardSize}
                            onChange={(e) =>
                              updateDisplayPrefs({
                                cardSize: Number(
                                  e.target.value,
                                ) as ExploreDisplayPrefs['cardSize'],
                              })
                            }
                            className="w-full accent-[var(--ky-accent)]"
                          />
                        </label>
                      )}
                      <div className="flex items-center justify-between gap-3 border-t border-[var(--ky-border)] pt-2.5">
                        <span className="ky-muted">{t('explore.showDescription')}</span>
                        <ToggleSwitch
                          checked={displayPrefs.showDescription}
                          onChange={(checked) => updateDisplayPrefs({ showDescription: checked })}
                          ariaLabel={t('explore.showDescription')}
                        />
                      </div>
                      <div className="flex items-center justify-between gap-3">
                        <span className="ky-muted">{t('explore.showLatestDate')}</span>
                        <ToggleSwitch
                          checked={displayPrefs.showLatestDate}
                          onChange={(checked) => updateDisplayPrefs({ showLatestDate: checked })}
                          ariaLabel={t('explore.showLatestDate')}
                        />
                      </div>
                      {pausedSourceIds.length > 0 && (
                        <p className="text-[11px] text-[var(--ky-warning-text)]">
                          {t('explore.metadataPausedHint')}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                <div className="inline-flex h-9 items-center gap-1 rounded-full bg-[var(--ky-surface-2)] p-1">
                  <button
                    type="button"
                    onClick={() => handleSelectBrowseMode('popular')}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition-all duration-200 ${
                      browseMode === 'popular'
                        ? 'ky-btn-primary'
                        : 'text-[var(--ky-text-muted)] hover:text-[var(--ky-text-heading)]'
                    }`}
                  >
                    <TrendingUp className="h-3.5 w-3.5" />
                    {t('explore.popular')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectBrowseMode('latest')}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold transition-all duration-200 ${
                      browseMode === 'latest'
                        ? 'ky-btn-primary'
                        : 'text-[var(--ky-text-muted)] hover:text-[var(--ky-text-heading)]'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {t('explore.latest')}
                  </button>
                </div>
              </div>
            </div>

            {/* Barre directe unique des sources : favoris épinglés à gauche, toutes les autres toujours visibles */}
            <div className="flex flex-wrap items-center gap-2 border-t border-[var(--ky-border)] pt-3">
              {favoriteSources.map((src) => {
                const isActive = src.id === activeBrowseSource?.id;
                return (
                  <div
                    key={src.id}
                    data-source-pill={src.id}
                    className={`inline-flex h-9 items-center rounded-full text-xs transition-all duration-200 ${
                      isActive ? 'ky-chip-active' : 'ky-chip'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectSource(src.id)}
                      className="inline-flex h-full items-center gap-2 pl-2 pr-1 font-medium"
                    >
                      <SourceIcon
                        size="sm"
                        name={src.name}
                        iconUrl={src.resolvedConfig?.iconUrl}
                        baseUrl={src.baseUrl}
                      />
                      <span className="max-w-[140px] truncate">{src.name}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase leading-none ${
                          isActive ? 'bg-black/15 text-[var(--ky-accent-on)]' : 'ky-badge'
                        }`}
                      >
                        {src.lang}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={src.favorite ? t('explore.unpinFavorite') : t('explore.pinFavorite')}
                      title={src.favorite ? t('explore.unpinFavorite') : t('explore.pinFavorite')}
                      onClick={() => void setSourceFavorite(src.id, !src.favorite)}
                      className={`mr-1 inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-black/15 ${
                        isActive ? 'text-[var(--ky-accent-on)] opacity-90' : 'text-amber-500'
                      }`}
                    >
                      <Star className="h-3.5 w-3.5 fill-current" />
                    </button>
                  </div>
                );
              })}

              {favoriteSources.length > 0 && visibleNonFavoriteSources.length > 0 && (
                <span
                  aria-hidden="true"
                  className="mx-0.5 hidden h-5 w-px bg-[var(--ky-border-strong)] sm:inline-block"
                />
              )}

              {visibleNonFavoriteSources.map((src) => {
                const isActive = src.id === activeBrowseSource?.id;
                return (
                  <div
                    key={src.id}
                    data-source-pill={src.id}
                    className={`inline-flex h-9 items-center rounded-full text-xs transition-all duration-200 ${
                      isActive ? 'ky-chip-active' : 'ky-chip'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectSource(src.id)}
                      className="inline-flex h-full items-center gap-2 pl-2 pr-1 font-medium"
                    >
                      <SourceIcon
                        size="sm"
                        name={src.name}
                        iconUrl={src.resolvedConfig?.iconUrl}
                        baseUrl={src.baseUrl}
                      />
                      <span className="max-w-[140px] truncate">{src.name}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase leading-none ${
                          isActive ? 'bg-black/15 text-[var(--ky-accent-on)]' : 'ky-badge'
                        }`}
                      >
                        {src.lang}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={src.favorite ? t('explore.unpinFavorite') : t('explore.pinFavorite')}
                      title={src.favorite ? t('explore.unpinFavorite') : t('explore.pinFavorite')}
                      onClick={() => void setSourceFavorite(src.id, !src.favorite)}
                      className={`mr-1 inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-black/15 ${
                        isActive
                          ? 'text-[var(--ky-accent-on)] opacity-80'
                          : 'ky-soft hover:text-amber-500'
                      }`}
                    >
                      <Star className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}

              {hasSourceOverflow && (
                <button
                  type="button"
                  onClick={() => setShowAllSources((v) => !v)}
                  className="ky-btn-secondary inline-flex h-9 items-center rounded-full px-3.5 text-xs font-medium tabular-nums"
                >
                  {showAllSources ? t('updates.collapse') : `+${hiddenSourcesCount}`}
                </button>
              )}
            </div>
          </div>

          {/* Initial-page error (when grid is empty) */}
          {browseItems.length === 0 && browseError?.kind === 'cloudflare' && activeBrowseSource && (
            <CloudflareBanner
              sourceName={activeBrowseSource.name}
              url={browseError.url}
              probeUrl={browseError.probeUrl}
              onRetry={() =>
                void loadBrowseCatalogue(
                  activeBrowseSource,
                  browseMode,
                  browseError.failedPage,
                  browseError.failedPage > 1,
                )
              }
            />
          )}

          {browseItems.length === 0 && browseError?.kind === 'error' && activeBrowseSource && (
            <div className="ky-status-danger flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3.5 text-sm">
              <span>{browseError.message}</span>
              <button
                type="button"
                onClick={() =>
                  void loadBrowseCatalogue(
                    activeBrowseSource,
                    browseMode,
                    browseError.failedPage,
                    false,
                  )
                }
                className="ky-btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('common.retry')}
              </button>
            </div>
          )}

          {displayPrefs.viewMode === 'list' ? (
            <div data-browse-list="true" className="space-y-2">
              {browseItems.map((item) => {
                const key = `${item.sourceId}::${item.url}`;
                const meta = metaByKey[key];
                return (
                  <button
                    key={key}
                    ref={registerCardRef(key)}
                    type="button"
                    data-browse-card="true"
                    onClick={() => void handleOpenCatalogueItem(item)}
                    className="ky-card group flex w-full items-start gap-3 rounded-2xl p-2.5 text-left"
                  >
                    <div className="h-24 w-[68px] shrink-0 overflow-hidden rounded-xl bg-[var(--ky-surface-2)]">
                      <AntiHotlinkImage
                        src={item.coverUrl}
                        referer={activeBrowseSource?.baseUrl}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {item.latestChapter && (
                          <span className="ky-badge rounded-full px-2 py-0.5 text-[10px] font-medium">
                            {item.latestChapter}
                          </span>
                        )}
                        {displayPrefs.showChapterCount && meta?.chapterCount !== undefined && (
                          <span className="ky-accent-badge rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums">
                            {t('explore.chapterCountBadge', { count: meta.chapterCount })}
                          </span>
                        )}
                        {displayPrefs.showLatestDate && meta?.latestChapterAt !== undefined && (
                          <span className="ky-badge rounded-full px-2 py-0.5 text-[10px] tabular-nums">
                            {formatDate(meta.latestChapterAt, {
                              day: 'numeric',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </span>
                        )}
                        {meta?.loading && <Loader2 className="ky-soft h-3 w-3 animate-spin" />}
                      </div>
                      <h3 className="ky-heading line-clamp-1 text-sm font-semibold transition-colors group-hover:text-[var(--ky-accent-text)]">
                        {item.title}
                      </h3>
                      {displayPrefs.showDescription && meta?.description && (
                        <p className="ky-muted line-clamp-2 text-xs leading-relaxed">
                          {meta.description}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div
              data-browse-grid="true"
              className="grid gap-3 sm:gap-4"
              style={gridTemplateStyle}
            >
              {browseItems.map((item) => {
                const key = `${item.sourceId}::${item.url}`;
                const meta = metaByKey[key];
                return (
                  <button
                    key={key}
                    ref={registerCardRef(key)}
                    type="button"
                    data-browse-card="true"
                    onClick={() => void handleOpenCatalogueItem(item)}
                    className="ky-card group flex flex-col overflow-hidden rounded-2xl text-left"
                  >
                    <div className="relative aspect-[3/4] w-full overflow-hidden bg-[var(--ky-surface-2)]">
                      <AntiHotlinkImage
                        src={item.coverUrl}
                        referer={activeBrowseSource?.baseUrl}
                        alt={item.title}
                        className="h-full w-full object-cover"
                      />
                      {item.latestChapter && (
                        <span className="ky-media-pill absolute left-2 top-2 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
                          {item.latestChapter}
                        </span>
                      )}
                      {displayPrefs.showChapterCount &&
                        (meta?.chapterCount !== undefined || meta?.loading) && (
                          <span className="ky-media-pill absolute bottom-2 right-2 rounded-full bg-black/75 px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-white backdrop-blur-sm">
                            {meta?.chapterCount !== undefined ? `${meta.chapterCount} ch.` : '...'}
                          </span>
                        )}
                      {displayPrefs.showLatestDate && meta?.latestChapterAt !== undefined && (
                        <span className="ky-media-pill absolute bottom-2 left-2 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-medium tabular-nums text-white backdrop-blur-sm">
                          {formatDate(meta.latestChapterAt, {
                            day: 'numeric',
                            month: 'short',
                          })}
                        </span>
                      )}
                    </div>
                    <div className="space-y-1 p-2.5 sm:p-3">
                      <h3 className="ky-heading line-clamp-2 text-xs font-medium leading-snug transition-colors group-hover:text-[var(--ky-accent-text)] sm:text-[13px]">
                        {item.title}
                      </h3>
                      {displayPrefs.showDescription && meta?.description && (
                        <p className="ky-soft line-clamp-2 text-[11px] leading-snug">
                          {meta.description}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}

              {browseLoading &&
                Array.from({ length: browseItems.length === 0 ? 12 : 6 }).map((_, idx) => (
                  <div
                    key={`b-skel-${idx}`}
                    className="ky-surface overflow-hidden rounded-2xl border"
                  >
                    <div className="aspect-[3/4] w-full bg-[var(--ky-surface-2)]" />
                    <div className="space-y-2 p-3">
                      <div className="h-3.5 w-4/5 rounded bg-[var(--ky-surface-2)]" />
                    </div>
                  </div>
                ))}
            </div>
          )}

          {!browseLoading && !browseError && browseItems.length === 0 && (
            <div className="ky-surface rounded-2xl border p-8 text-center">
              <Compass className="ky-soft mx-auto h-7 w-7 stroke-[1.5]" />
              <p className="ky-muted mt-2 text-sm">{t('explore.emptyCatalogue')}</p>
            </div>
          )}

          {/* Subsequent-page error below existing items (pauses infinite scroll until retried) */}
          {browseItems.length > 0 && browseError?.kind === 'cloudflare' && activeBrowseSource && (
            <CloudflareBanner
              sourceName={activeBrowseSource.name}
              url={browseError.url}
              probeUrl={browseError.probeUrl}
              onRetry={() =>
                void loadBrowseCatalogue(
                  activeBrowseSource,
                  browseMode,
                  browseError.failedPage,
                  true,
                )
              }
            />
          )}

          {browseItems.length > 0 && browseError?.kind === 'error' && activeBrowseSource && (
            <div className="ky-status-danger flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3.5 text-sm">
              <span>{browseError.message}</span>
              <button
                type="button"
                onClick={() =>
                  void loadBrowseCatalogue(
                    activeBrowseSource,
                    browseMode,
                    browseError.failedPage,
                    true,
                  )
                }
                className="ky-btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {t('common.retry')}
              </button>
            </div>
          )}

          {/* Automatic infinite-scroll sentinel for Browse catalogue */}
          {browseItems.length > 0 && activeBrowseSource && (
            <div
              ref={browseSentinelRef}
              data-infinite-sentinel="browse"
              className="flex flex-col items-center justify-center gap-2 pb-6 pt-3"
            >
              {browseLoading ? (
                <div className="ky-muted inline-flex items-center gap-2 text-xs font-medium">
                  <Loader2 className="h-4 w-4 animate-spin text-[var(--ky-accent-text)]" />
                  <span>{t('explore.loadingMore')}</span>
                </div>
              ) : browseHasNext && !browseError ? (
                <button
                  type="button"
                  onClick={() =>
                    void loadBrowseCatalogue(activeBrowseSource, browseMode, browsePage + 1, true)
                  }
                  className="ky-btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium"
                >
                  {t('explore.loadMore')}
                </button>
              ) : !browseError ? (
                <p className="ky-soft text-xs tabular-nums">
                  {t('explore.endOfCatalogue', { count: browseItems.length })}
                </p>
              ) : null}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
