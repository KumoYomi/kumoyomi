import { db, getOrCreateSettings } from '@/src/core/db/db';
import type { ParsedPageItem } from '@/src/core/types/source';

export const DEFAULT_PAGE_CACHE_MAX_MB = 2048;
export const MAX_PAGE_CACHE_MB = 5120;
export const DEFAULT_PAGE_CACHE_TTL_DAYS = 5;
export const MAX_PAGE_CACHE_TTL_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 30_000;
const MAX_SINGLE_PAGE_BYTES = 20 * 1024 * 1024;
const TOUCH_THROTTLE_MS = 60_000;
const EVICTION_DEBOUNCE_MS = 1_500;
const EVICTION_TARGET_RATIO = 0.9;

let evictionTimer: ReturnType<typeof setTimeout> | null = null;
let activeEvictionPromise: Promise<void> | null = null;
let evictionRequestedWhileRunning = false;
let persistRequested = false;

/**
 * Validates that a cached or downloaded Blob actually represents an image
 * and is not an empty payload or an HTML/JSON/XML error/challenge page.
 */
export function isValidImageBlob(blob: Blob | null | undefined): boolean {
  if (!blob || blob.size === 0) return false;
  const type = (blob.type || '').toLowerCase().trim();
  if (!type) return true;
  if (
    type.startsWith('text/') ||
    type.startsWith('application/json') ||
    type.startsWith('application/javascript') ||
    type.startsWith('application/xml') ||
    type.startsWith('application/xhtml')
  ) {
    return false;
  }
  return true;
}

function requestPersistentStorageOnce(): void {
  if (persistRequested) return;
  persistRequested = true;
  try {
    void navigator?.storage?.persist?.().catch(() => {});
  } catch {
    // Ignore unsupported storage persist API
  }
}

export async function getPageCacheConfig(): Promise<{ maxBytes: number; ttlMs: number }> {
  try {
    const settings = await getOrCreateSettings();
    const rawMb = settings.pageCacheMaxMb ?? DEFAULT_PAGE_CACHE_MAX_MB;
    const clampedMb = !Number.isFinite(rawMb) || rawMb <= 0 ? 0 : Math.min(MAX_PAGE_CACHE_MB, rawMb);
    const rawDays = settings.pageCacheTtlDays ?? DEFAULT_PAGE_CACHE_TTL_DAYS;
    const clampedDays =
      !Number.isFinite(rawDays) || rawDays < 1
        ? DEFAULT_PAGE_CACHE_TTL_DAYS
        : Math.min(MAX_PAGE_CACHE_TTL_DAYS, Math.round(rawDays));
    return {
      maxBytes: Math.floor(clampedMb * 1024 * 1024),
      ttlMs: clampedDays * DAY_MS,
    };
  } catch {
    return {
      maxBytes: DEFAULT_PAGE_CACHE_MAX_MB * 1024 * 1024,
      ttlMs: DEFAULT_PAGE_CACHE_TTL_DAYS * DAY_MS,
    };
  }
}

function safeHostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return '';
  }
}

async function runEvictionPass(): Promise<void> {
  try {
    const { maxBytes, ttlMs } = await getPageCacheConfig();
    const now = Date.now();
    const expiredBefore = now - ttlMs;

    const expiredKeys = await db.pageCacheBlobs
      .where('cachedAt')
      .below(expiredBefore)
      .primaryKeys();
    if (expiredKeys.length > 0) {
      await db.pageCacheBlobs.bulkDelete(expiredKeys);
    }

    try {
      const expiredLists = await db.chapterPageLists
        .where('cachedAt')
        .below(expiredBefore)
        .primaryKeys();
      if (expiredLists.length > 0) {
        await db.chapterPageLists.bulkDelete(expiredLists);
      }
    } catch {
      // Ignore if chapterPageLists table is mocked out or unavailable
    }

    if (maxBytes <= 0) {
      await db.pageCacheBlobs.clear();
      try {
        await db.chapterPageLists.clear();
      } catch {
        // Ignore if unavailable
      }
      return;
    }

    const entries: Array<{ url: string; sizeBytes: number }> = [];
    let totalBytes = 0;

    await db.pageCacheBlobs.orderBy('lastAccessedAt').each((row) => {
      const sizeBytes = row.sizeBytes || row.blob?.size || 0;
      totalBytes += sizeBytes;
      entries.push({ url: row.url, sizeBytes });
    });

    let count = entries.length;
    if (count <= MAX_ENTRIES && totalBytes <= maxBytes) {
      return;
    }

    const targetBytes = Math.floor(maxBytes * EVICTION_TARGET_RATIO);
    const targetEntries = Math.floor(MAX_ENTRIES * EVICTION_TARGET_RATIO);
    const toDelete: string[] = [];

    for (const entry of entries) {
      if (count <= targetEntries && totalBytes <= targetBytes) {
        break;
      }
      toDelete.push(entry.url);
      totalBytes -= entry.sizeBytes;
      count -= 1;
    }

    if (toDelete.length > 0) {
      await db.pageCacheBlobs.bulkDelete(toDelete);
    }
  } catch {
    // Ignore IDB errors in restricted or headless test environments
  }
}

export async function runPageCacheEvictionNow(): Promise<void> {
  if (evictionTimer !== null) {
    clearTimeout(evictionTimer);
    evictionTimer = null;
  }
  if (activeEvictionPromise) {
    evictionRequestedWhileRunning = true;
    await activeEvictionPromise;
    if (evictionRequestedWhileRunning) {
      evictionRequestedWhileRunning = false;
      activeEvictionPromise = runEvictionPass().finally(() => {
        activeEvictionPromise = null;
      });
      await activeEvictionPromise;
    }
    return;
  }
  activeEvictionPromise = runEvictionPass().finally(() => {
    activeEvictionPromise = null;
    if (evictionRequestedWhileRunning) {
      evictionRequestedWhileRunning = false;
      triggerSingleFlightEviction();
    }
  });
  await activeEvictionPromise;
}

export function scheduleStartupPageCacheEviction(): void {
  scheduleEviction(false);
}

function triggerSingleFlightEviction(): void {
  if (activeEvictionPromise) {
    evictionRequestedWhileRunning = true;
    return;
  }
  activeEvictionPromise = runEvictionPass().finally(() => {
    activeEvictionPromise = null;
    if (evictionRequestedWhileRunning) {
      evictionRequestedWhileRunning = false;
      triggerSingleFlightEviction();
    }
  });
}

function scheduleEviction(immediate = false): void {
  if (immediate) {
    if (evictionTimer !== null) {
      clearTimeout(evictionTimer);
      evictionTimer = null;
    }
    triggerSingleFlightEviction();
    return;
  }
  if (evictionTimer !== null) return;
  evictionTimer = setTimeout(() => {
    evictionTimer = null;
    triggerSingleFlightEviction();
  }, EVICTION_DEBOUNCE_MS);
}

/**
 * Reads a cached manga page Blob from the Dexie LRU store.
 * Returns null on miss, invalid non-image payload, expiry, or unavailable IndexedDB.
 */
export async function getCachedPageBlob(url: string): Promise<Blob | null> {
  const trimmed = url.trim();
  if (!trimmed) return null;

  try {
    const { maxBytes, ttlMs } = await getPageCacheConfig();
    if (maxBytes <= 0) return null;

    const entry = await db.pageCacheBlobs.get(trimmed);
    if (!entry?.blob) {
      return null;
    }

    if (!isValidImageBlob(entry.blob)) {
      void db.pageCacheBlobs.delete(trimmed).catch(() => {});
      return null;
    }

    const now = Date.now();
    if (now - entry.cachedAt > ttlMs) {
      void db.pageCacheBlobs.delete(trimmed).catch(() => {});
      return null;
    }

    if (now - entry.lastAccessedAt > TOUCH_THROTTLE_MS) {
      void db.pageCacheBlobs.update(trimmed, { lastAccessedAt: now }).catch(() => {});
    }

    return entry.blob;
  } catch {
    return null;
  }
}

export async function hasCachedPageBlob(url: string): Promise<boolean> {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const { maxBytes, ttlMs } = await getPageCacheConfig();
    if (maxBytes <= 0) return false;
    const entry = await db.pageCacheBlobs.get(trimmed);
    if (!entry?.blob || !isValidImageBlob(entry.blob)) return false;
    return Date.now() - entry.cachedAt <= ttlMs;
  } catch {
    return false;
  }
}

/**
 * Persists a manga page Blob in the Dexie LRU cache if enabled and within size limits.
 */
export async function putCachedPageBlob(params: {
  url: string;
  blob: Blob;
  referer?: string;
  chapterId?: string;
}): Promise<void> {
  const trimmed = params.url.trim();
  if (!trimmed || !isValidImageBlob(params.blob)) return;
  if (params.blob.size > MAX_SINGLE_PAGE_BYTES) return;

  const { maxBytes } = await getPageCacheConfig();
  if (maxBytes <= 0) return;

  requestPersistentStorageOnce();

  const now = Date.now();
  try {
    await db.pageCacheBlobs.put({
      url: trimmed,
      chapterId: params.chapterId,
      host: safeHostOf(trimmed),
      referer: params.referer ?? '',
      mimeType: params.blob.type || 'image/jpeg',
      sizeBytes: params.blob.size,
      blob: params.blob,
      cachedAt: now,
      lastAccessedAt: now,
    });
    scheduleEviction(false);
  } catch (err) {
    if (
      err instanceof DOMException &&
      (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED')
    ) {
      scheduleEviction(true);
    }
  }
}

export async function getCachedChapterPageList(chapterId: string): Promise<ParsedPageItem[] | null> {
  if (!chapterId) return null;
  try {
    const entry = await db.chapterPageLists.get(chapterId);
    if (!entry || !Array.isArray(entry.pages) || entry.pages.length === 0) {
      return null;
    }
    const { maxBytes, ttlMs } = await getPageCacheConfig();
    if (maxBytes <= 0) return null;

    const now = Date.now();
    if (now - entry.cachedAt > ttlMs) {
      void db.chapterPageLists.delete(chapterId).catch(() => {});
      return null;
    }

    if (now - entry.lastAccessedAt > TOUCH_THROTTLE_MS) {
      void db.chapterPageLists.update(chapterId, { lastAccessedAt: now }).catch(() => {});
    }

    const isScanMangaChapter =
      typeof entry.sourceChapterUrl === 'string' &&
      entry.sourceChapterUrl.toLowerCase().includes('scan-manga.');

    return entry.pages.map((p) => {
      const effectiveReferer = p.referer || (isScanMangaChapter ? entry.sourceChapterUrl : undefined);
      return {
        index: p.index,
        imageUrl: p.imageUrl,
        ...(effectiveReferer ? { headers: { Referer: effectiveReferer } } : {}),
      };
    });
  } catch {
    return null;
  }
}

export async function putCachedChapterPageList(params: {
  chapterId: string;
  sourceId: string;
  sourceChapterUrl: string;
  pages: ParsedPageItem[];
}): Promise<void> {
  if (!params.chapterId || params.pages.length === 0) return;
  const { maxBytes } = await getPageCacheConfig();
  if (maxBytes <= 0) return;

  requestPersistentStorageOnce();
  const now = Date.now();
  try {
    await db.chapterPageLists.put({
      chapterId: params.chapterId,
      sourceId: params.sourceId,
      sourceChapterUrl: params.sourceChapterUrl,
      pages: params.pages.map((p) => ({
        index: p.index,
        imageUrl: p.imageUrl,
        ...(p.headers?.Referer ? { referer: p.headers.Referer } : {}),
      })),
      cachedAt: now,
      lastAccessedAt: now,
    });
  } catch {
    // Ignore IDB errors
  }
}

export async function countCachedPagesForList(pages: ParsedPageItem[]): Promise<number> {
  if (pages.length === 0) return 0;
  try {
    const { maxBytes, ttlMs } = await getPageCacheConfig();
    if (maxBytes <= 0) return 0;
    const now = Date.now();
    let hits = 0;
    const keys = pages.map((p) => p.imageUrl.trim()).filter(Boolean);
    const entries = await db.pageCacheBlobs.bulkGet(keys);
    for (const entry of entries) {
      if (entry && isValidImageBlob(entry.blob) && now - entry.cachedAt <= ttlMs) {
        hits += 1;
      }
    }
    return hits;
  } catch {
    return 0;
  }
}

export async function clearPageBlobCache(): Promise<void> {
  if (evictionTimer !== null) {
    clearTimeout(evictionTimer);
    evictionTimer = null;
  }
  evictionRequestedWhileRunning = false;
  try {
    await db.pageCacheBlobs.clear();
  } catch {
    // Ignore IDB errors in restricted or headless environments
  }
  try {
    await db.chapterPageLists.clear();
  } catch {
    // Ignore IDB errors in restricted or headless environments
  }
}

export async function getPageCacheStats(): Promise<{ count: number; totalBytes: number }> {
  try {
    let count = 0;
    let totalBytes = 0;
    await db.pageCacheBlobs.each((row) => {
      count += 1;
      totalBytes += row.sizeBytes || row.blob?.size || 0;
    });
    return { count, totalBytes };
  } catch {
    return { count: 0, totalBytes: 0 };
  }
}
