import { useCallback, useEffect, useRef, useState } from 'react';
import { db } from '@/src/core/db/db';
import { isHostInCooldownOrBlocked } from '@/src/core/image-loader/blobImageLoader';
import { parserEngine } from '@/src/core/parser/engine';
import { CloudflareChallengeError } from '@/src/core/parser/httpClient';
import type { InstalledSourceRecord } from '@/src/core/types/manga';
import type { ParsedCatalogueItem } from '@/src/core/types/source';

export interface ExploreCardMeta {
  chapterCount?: number;
  latestChapterAt?: number;
  description?: string;
  loading?: boolean;
  error?: 'cloudflare' | 'rate_limit' | 'error';
}

export interface ExploreDisplayPrefs {
  showChapterCount: boolean;
  viewMode: 'grid' | 'list';
  cardSize: 1 | 2 | 3 | 4 | 5;
  showDescription: boolean;
  showLatestDate: boolean;
}

const EXPLORE_DISPLAY_STORAGE_KEY = 'kumoyomi:explore_display_prefs';
const FETCH_SPACING_MS = 1000;

export const DEFAULT_EXPLORE_DISPLAY_PREFS: ExploreDisplayPrefs = {
  showChapterCount: false,
  viewMode: 'grid',
  cardSize: 3,
  showDescription: false,
  showLatestDate: false,
};

export function cardSizeToMinPx(size: ExploreDisplayPrefs['cardSize']): number {
  switch (size) {
    case 1:
      return 120;
    case 2:
      return 148;
    case 3:
      return 178;
    case 4:
      return 216;
    case 5:
      return 260;
    default:
      return 178;
  }
}

export function readExploreDisplayPrefs(): ExploreDisplayPrefs {
  try {
    const raw = localStorage.getItem(EXPLORE_DISPLAY_STORAGE_KEY);
    if (!raw) return DEFAULT_EXPLORE_DISPLAY_PREFS;
    const parsed = JSON.parse(raw) as Partial<ExploreDisplayPrefs>;
    const size = Number(parsed.cardSize);
    const validSize: ExploreDisplayPrefs['cardSize'] =
      size === 1 || size === 2 || size === 3 || size === 4 || size === 5 ? size : 3;
    return {
      showChapterCount: Boolean(parsed.showChapterCount),
      viewMode: parsed.viewMode === 'list' ? 'list' : 'grid',
      cardSize: validSize,
      showDescription: Boolean(parsed.showDescription),
      showLatestDate: Boolean(parsed.showLatestDate),
    };
  } catch {
    return DEFAULT_EXPLORE_DISPLAY_PREFS;
  }
}

export function persistExploreDisplayPrefs(prefs: ExploreDisplayPrefs): void {
  try {
    localStorage.setItem(EXPLORE_DISPLAY_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors
  }
}

function itemKeyOf(item: ParsedCatalogueItem): string {
  return `${item.sourceId}::${item.url}`;
}

export function useExploreMetadata(params: {
  entries: ReadonlyArray<{ source: InstalledSourceRecord; item: ParsedCatalogueItem }>;
  showChapterCount: boolean;
  showDescription: boolean;
  showLatestDate: boolean;
  resetToken: string;
}): {
  metaByKey: Record<string, ExploreCardMeta>;
  pausedSourceIds: string[];
  activeFetching: boolean;
  registerCardRef: (key: string) => (el: HTMLElement | null) => void;
} {
  const { entries, showChapterCount, showDescription, showLatestDate, resetToken } = params;
  const enabled = showChapterCount || showDescription || showLatestDate;
  const needsChapters = showChapterCount || showLatestDate;
  const needsDetails = showDescription;

  const [metaByKey, setMetaByKey] = useState<Record<string, ExploreCardMeta>>({});
  const [pausedSourceIds, setPausedSourceIds] = useState<string[]>([]);
  const [activeFetching, setActiveFetching] = useState(false);

  const metaRef = useRef<Record<string, ExploreCardMeta>>({});
  metaRef.current = metaByKey;
  const entriesByKeyRef = useRef<
    Map<string, { source: InstalledSourceRecord; item: ParsedCatalogueItem }>
  >(new Map());
  const visibleKeysRef = useRef<Set<string>>(new Set());
  const pausedRef = useRef<Set<string>>(new Set());
  const queuedKeysRef = useRef<Set<string>>(new Set());
  const queueRef = useRef<string[]>([]);
  const runningRef = useRef(false);
  const cancelledRef = useRef(false);
  const lastFetchAtByHostRef = useRef<Map<string, number>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const elementsByKeyRef = useRef<Map<string, HTMLElement>>(new Map());

  entriesByKeyRef.current = new Map(entries.map((e) => [itemKeyOf(e.item), e]));

  useEffect(() => {
    pausedRef.current.clear();
    setPausedSourceIds([]);
    queueRef.current = [];
    queuedKeysRef.current.clear();
    lastFetchAtByHostRef.current.clear();
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, [resetToken, enabled]);

  const isSatisfied = useCallback(
    (meta: ExploreCardMeta | undefined): boolean => {
      if (!meta) return false;
      if (meta.error) return true;
      if (needsChapters && meta.chapterCount === undefined) return false;
      if (needsDetails && meta.description === undefined) return false;
      return true;
    },
    [needsChapters, needsDetails],
  );

  const drainQueue = useCallback(async () => {
    if (runningRef.current || !enabled) return;
    runningRef.current = true;
    setActiveFetching(true);
    try {
      while (!cancelledRef.current && queueRef.current.length > 0) {
        const key = queueRef.current.shift()!;
        queuedKeysRef.current.delete(key);

        if (!visibleKeysRef.current.has(key)) continue;
        const entry = entriesByKeyRef.current.get(key);
        if (!entry) continue;
        if (pausedRef.current.has(entry.source.id)) continue;
        if (isSatisfied(metaRef.current[key])) continue;

        let host = entry.source.baseUrl;
        try {
          host = new URL(entry.source.baseUrl).host.toLowerCase();
        } catch {
          // Keep raw string
        }

        if (isHostInCooldownOrBlocked(entry.source.baseUrl)) {
          pausedRef.current.add(entry.source.id);
          setPausedSourceIds(Array.from(pausedRef.current));
          continue;
        }

        const lastAt = lastFetchAtByHostRef.current.get(host) ?? 0;
        const waitMs = FETCH_SPACING_MS - (Date.now() - lastAt);
        if (waitMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, waitMs));
        }
        if (cancelledRef.current || pausedRef.current.has(entry.source.id)) continue;

        setMetaByKey((prev) => ({
          ...prev,
          [key]: { ...prev[key], loading: true },
        }));

        lastFetchAtByHostRef.current.set(host, Date.now());

        try {
          let description = metaRef.current[key]?.description;
          let detailsHtml: string | undefined;
          let detailsJson: unknown;
          let targetUrl = entry.item.url;

          if (needsDetails && description === undefined) {
            const details = await parserEngine.getMangaDetails(
              entry.source.resolvedConfig,
              entry.item.url,
            );
            description = (details.description ?? '').trim();
            detailsHtml = details.rawHtml;
            detailsJson = details.rawJson;
            targetUrl = details.url || entry.item.url;
          }

          let chapterCount = metaRef.current[key]?.chapterCount;
          let latestChapterAt = metaRef.current[key]?.latestChapterAt;

          if (needsChapters && chapterCount === undefined) {
            const chapters = await parserEngine.getChapters(
              entry.source.resolvedConfig,
              targetUrl,
              detailsHtml,
              detailsJson,
            );
            chapterCount = chapters.length;
            latestChapterAt = chapters.reduce<number | undefined>((max, c) => {
              if (!c.publishedAt || !Number.isFinite(c.publishedAt)) return max;
              return max === undefined || c.publishedAt > max ? c.publishedAt : max;
            }, undefined);
          }

          if (!cancelledRef.current) {
            setMetaByKey((prev) => ({
              ...prev,
              [key]: {
                ...prev[key],
                ...(description !== undefined ? { description } : {}),
                ...(chapterCount !== undefined ? { chapterCount } : {}),
                ...(latestChapterAt !== undefined ? { latestChapterAt } : {}),
                loading: false,
                error: undefined,
              },
            }));
          }
        } catch (err) {
          if (cancelledRef.current) break;
          if (err instanceof CloudflareChallengeError) {
            pausedRef.current.add(entry.source.id);
            setPausedSourceIds(Array.from(pausedRef.current));
            setMetaByKey((prev) => ({
              ...prev,
              [key]: { ...prev[key], loading: false, error: 'cloudflare' },
            }));
          } else if (
            err instanceof Error &&
            /\b429\b|rate.?limit/i.test(err.message)
          ) {
            pausedRef.current.add(entry.source.id);
            setPausedSourceIds(Array.from(pausedRef.current));
            setMetaByKey((prev) => ({
              ...prev,
              [key]: { ...prev[key], loading: false, error: 'rate_limit' },
            }));
          } else {
            setMetaByKey((prev) => ({
              ...prev,
              [key]: { ...prev[key], loading: false, error: 'error' },
            }));
          }
        }
      }
    } finally {
      runningRef.current = false;
      if (!cancelledRef.current) {
        setActiveFetching(false);
      }
    }
  }, [enabled, isSatisfied, needsChapters, needsDetails]);

  const enqueueKey = useCallback(
    (key: string) => {
      if (!enabled || pausedRef.current.has(entriesByKeyRef.current.get(key)?.source.id ?? '')) {
        return;
      }
      if (queuedKeysRef.current.has(key) || isSatisfied(metaRef.current[key])) return;
      queuedKeysRef.current.add(key);
      queueRef.current.push(key);
      void drainQueue();
    },
    [drainQueue, enabled, isSatisfied],
  );

  // 1. Hydrate from IndexedDB first (zero network calls for already-visited series)
  useEffect(() => {
    if (!enabled || entries.length === 0) return;
    let active = true;

    void (async () => {
      const missingPairs = entries
        .map((e) => ({ e, key: itemKeyOf(e.item) }))
        .filter(({ key }) => !isSatisfied(metaRef.current[key]));

      if (missingPairs.length === 0) return;

      const patch: Record<string, ExploreCardMeta> = {};
      for (const { e, key } of missingPairs) {
        if (!active) return;
        try {
          const link = await db.mangaSources
            .where('[sourceId+sourceMangaUrl]')
            .equals([e.item.sourceId, e.item.url])
            .first();
          if (!link) continue;

          const next: ExploreCardMeta = { ...metaRef.current[key] };
          let touched = false;

          if (needsDetails && next.description === undefined) {
            const manga = await db.mangas.get(link.mangaId);
            if (manga?.description !== undefined) {
              next.description = manga.description.trim();
              touched = true;
            }
          }

          if (needsChapters && next.chapterCount === undefined) {
            const chs = await db.chapters
              .where('[mangaId+sourceId]')
              .equals([link.mangaId, e.item.sourceId])
              .toArray();
            if (chs.length > 0) {
              next.chapterCount = chs.length;
              const maxPub = chs.reduce<number | undefined>((max, c) => {
                if (!c.publishedAt || !Number.isFinite(c.publishedAt)) return max;
                return max === undefined || c.publishedAt > max ? c.publishedAt : max;
              }, undefined);
              if (maxPub !== undefined) next.latestChapterAt = maxPub;
              touched = true;
            }
          }

          if (touched) {
            patch[key] = next;
          }
        } catch {
          // Ignore IDB errors
        }
      }

      if (!active) return;
      if (Object.keys(patch).length > 0) {
        setMetaByKey((prev) => ({ ...prev, ...patch }));
      }

      // Queue any currently visible items still needing network metadata
      for (const visKey of visibleKeysRef.current) {
        const merged = patch[visKey] ?? metaRef.current[visKey];
        if (!isSatisfied(merged)) {
          enqueueKey(visKey);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [enabled, entries, enqueueKey, isSatisfied, needsChapters, needsDetails]);

  // 2. Observe visible cards and lazily fetch metadata only for what's on screen
  useEffect(() => {
    if (!enabled || typeof IntersectionObserver === 'undefined') {
      observerRef.current?.disconnect();
      observerRef.current = null;
      return;
    }

    const observer = new IntersectionObserver(
      (obsEntries) => {
        for (const obs of obsEntries) {
          const key = (obs.target as HTMLElement).dataset.metaKey;
          if (!key) continue;
          if (obs.isIntersecting) {
            visibleKeysRef.current.add(key);
            enqueueKey(key);
          } else {
            visibleKeysRef.current.delete(key);
          }
        }
      },
      { rootMargin: '150px 0px' },
    );

    observerRef.current = observer;
    for (const el of elementsByKeyRef.current.values()) {
      observer.observe(el);
    }

    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [enabled, enqueueKey, resetToken]);

  const registerCardRef = useCallback(
    (key: string) => (el: HTMLElement | null) => {
      const prevEl = elementsByKeyRef.current.get(key);
      if (prevEl && prevEl !== el) {
        observerRef.current?.unobserve(prevEl);
        elementsByKeyRef.current.delete(key);
      }
      if (el) {
        el.dataset.metaKey = key;
        elementsByKeyRef.current.set(key, el);
        observerRef.current?.observe(el);
      }
    },
    [],
  );

  return { metaByKey, pausedSourceIds, activeFetching, registerCardRef };
}
