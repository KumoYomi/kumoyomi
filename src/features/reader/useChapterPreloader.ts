import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onCloudflareDomainUnlocked } from '@/src/core/extension/browserBridge';
import {
  fetchImageAsBlobUrl,
  getCachedScopeBlobUrl,
  getHostBlockKind,
  ImageCloudflareError,
  type ImageFetchPriority,
  ImageRateLimitError,
  isHostInCooldownOrBlocked,
} from '@/src/core/image-loader/blobImageLoader';
import { getPageCacheConfig, hasCachedPageBlob } from '@/src/core/image-loader/pageCache';
import type { ParsedPageItem } from '@/src/core/types/source';

export type PreloadPausedReason = 'rate_limit' | 'cloudflare' | null;

export interface UseChapterPreloaderOptions {
  chapterId: string;
  scopeId: string;
  pages: ParsedPageItem[];
  /** Last currently visible page index (current page, or last page of active spread). */
  anchorIndex: number;
  preloadCount: number;
  sourceBaseUrl?: string;
  isOfflineCached: boolean;
}

export interface UseChapterPreloaderResult {
  bufferedIndices: ReadonlySet<number>;
  bufferedAheadCount: number;
  pausedReason: PreloadPausedReason;
  resumePreload: () => void;
  markPageBuffered: (index: number) => void;
}

function getSpacingMs(preloadCount: number): number {
  if (preloadCount <= 8) return 150;
  if (preloadCount <= 20) return 350;
  return 550;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof DOMException
      ? err.name === 'AbortError'
      : Boolean(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError')
  );
}

export function useChapterPreloader({
  chapterId,
  scopeId,
  pages,
  anchorIndex,
  preloadCount,
  sourceBaseUrl,
  isOfflineCached,
}: UseChapterPreloaderOptions): UseChapterPreloaderResult {
  const [bufferedSet, setBufferedSet] = useState<Set<number>>(() => new Set());
  const [pausedReason, setPausedReason] = useState<PreloadPausedReason>(null);
  const [resumeNonce, setResumeNonce] = useState<number>(0);

  const chapterAbortRef = useRef<AbortController | null>(null);

  // Reset buffered state and cancel in-flight chapter requests whenever chapterId changes
  useEffect(() => {
    chapterAbortRef.current?.abort();
    const controller = new AbortController();
    chapterAbortRef.current = controller;
    setBufferedSet(new Set());
    setPausedReason(null);

    return () => {
      controller.abort();
    };
  }, [chapterId]);

  // Seed buffered set with offline pages or any URLs already cached in the current scope
  useEffect(() => {
    if (pages.length === 0) return;
    if (isOfflineCached) {
      const all = new Set<number>();
      for (let i = 0; i < pages.length; i += 1) {
        all.add(i);
      }
      setBufferedSet(all);
      return;
    }

    const alreadyCached: number[] = [];
    for (let i = 0; i < pages.length; i += 1) {
      const p = pages[i];
      if (p && getCachedScopeBlobUrl(scopeId, p.imageUrl)) {
        alreadyCached.push(i);
      }
    }
    if (alreadyCached.length > 0) {
      setBufferedSet((prev) => {
        let changed = false;
        const next = new Set(prev);
        for (const idx of alreadyCached) {
          if (!next.has(idx)) {
            next.add(idx);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [pages, scopeId, isOfflineCached]);

  const markPageBuffered = useCallback((index: number) => {
    setBufferedSet((prev) => {
      if (prev.has(index)) return prev;
      const next = new Set(prev);
      next.add(index);
      return next;
    });
  }, []);

  const resumePreload = useCallback(() => {
    setPausedReason(null);
    setResumeNonce((n) => n + 1);
  }, []);

  // Automatically resume preloading when the user unlocks this source's Cloudflare challenge
  useEffect(() => {
    if (pausedReason !== 'cloudflare' || !sourceBaseUrl) return;
    return onCloudflareDomainUnlocked(sourceBaseUrl, () => {
      resumePreload();
    });
  }, [pausedReason, sourceBaseUrl, resumePreload]);

  useEffect(() => {
    const clampedPreload = Math.max(0, Math.min(50, Math.round(preloadCount)));
    if (
      !sourceBaseUrl ||
      pages.length === 0 ||
      clampedPreload <= 0 ||
      isOfflineCached ||
      pausedReason !== null
    ) {
      return;
    }

    const windowController = new AbortController();
    const chapterController = chapterAbortRef.current;

    const onChapterAbort = () => windowController.abort();
    chapterController?.signal.addEventListener('abort', onChapterAbort, { once: true });

    const spacingMs = getSpacingMs(clampedPreload);

    // Debounce window updates by 200ms so rapid scrubbing / page flipping doesn't trigger wasted bursts
    const debounceTimer = window.setTimeout(() => {
      void (async () => {
        const cacheCfg = await getPageCacheConfig();
        if (windowController.signal.aborted) return;
        const diskCacheEnabled = cacheCfg.maxBytes > 0;
        // When disk cache is disabled, cap preload at 8 in-memory pages so distance 9..50 aren't fetched & discarded
        const effectivePreload = diskCacheEnabled ? clampedPreload : Math.min(clampedPreload, 8);

        let fetchedNetworkCount = 0;
        const endIdx = Math.min(pages.length - 1, anchorIndex + effectivePreload);

        for (let targetIdx = anchorIndex + 1; targetIdx <= endIdx; targetIdx += 1) {
          if (windowController.signal.aborted) break;

          const page = pages[targetIdx];
          if (!page) continue;

          if (getCachedScopeBlobUrl(scopeId, page.imageUrl)) {
            markPageBuffered(targetIdx);
            continue;
          }

          if (diskCacheEnabled && (await hasCachedPageBlob(page.imageUrl))) {
            if (windowController.signal.aborted) break;
            markPageBuffered(targetIdx);
            continue;
          }

          const blockKind = getHostBlockKind(page.imageUrl);
          if (blockKind) {
            setPausedReason(blockKind);
            break;
          }

          if (fetchedNetworkCount > 0) {
            await abortableDelay(spacingMs, windowController.signal);
            if (windowController.signal.aborted) break;
          }

          const distance = targetIdx - anchorIndex;
          const priority: ImageFetchPriority = distance <= 2 ? 'normal' : 'low';
          const preloadOnly = diskCacheEnabled && distance >= 9;

          try {
            await fetchImageAsBlobUrl(
              page.imageUrl,
              page.headers?.Referer || sourceBaseUrl,
              scopeId,
              {
                priority,
                pageIndex: page.index,
                chapterId,
                preloadOnly,
                signal: windowController.signal,
              },
            );
            fetchedNetworkCount += 1;
            if (!windowController.signal.aborted) {
              markPageBuffered(targetIdx);
            }
          } catch (err) {
            if (windowController.signal.aborted || isAbortError(err)) {
              break;
            }
            if (err instanceof ImageCloudflareError) {
              setPausedReason('cloudflare');
              break;
            }
            if (err instanceof ImageRateLimitError || isHostInCooldownOrBlocked(page.imageUrl)) {
              setPausedReason(getHostBlockKind(page.imageUrl) ?? 'rate_limit');
              break;
            }
            // Non-rate-limit per-page errors should not abort remaining pages
          }
        }
      })();
    }, 200);

    return () => {
      window.clearTimeout(debounceTimer);
      windowController.abort();
      chapterController?.signal.removeEventListener('abort', onChapterAbort);
    };
  }, [
    chapterId,
    scopeId,
    pages,
    anchorIndex,
    preloadCount,
    sourceBaseUrl,
    isOfflineCached,
    pausedReason,
    resumeNonce,
    markPageBuffered,
  ]);

  const bufferedAheadCount = useMemo(() => {
    const clampedPreload = Math.max(0, Math.min(50, Math.round(preloadCount)));
    if (pages.length === 0 || clampedPreload <= 0) return 0;
    const endIdx = Math.min(pages.length - 1, anchorIndex + clampedPreload);
    let count = 0;
    for (let i = anchorIndex + 1; i <= endIdx; i += 1) {
      if (bufferedSet.has(i)) count += 1;
    }
    return count;
  }, [bufferedSet, anchorIndex, preloadCount, pages.length]);

  return {
    bufferedIndices: bufferedSet,
    bufferedAheadCount,
    pausedReason,
    resumePreload,
    markPageBuffered,
  };
}
