import { db } from '@/src/core/db/db';
import {
  clearAllSiteTabProxyHints,
  clearSiteTabProxied,
  isSiteTabProxied,
  markSiteTabProxied,
  requestTabProxyFetch,
  sendBackgroundMessage,
} from '@/src/core/extension/browserBridge';
import { resampleCoverBlobForDisplay } from '@/src/core/image-loader/coverResampler';
import {
  clearHostCooldown,
  extractHostFromUrl,
  getHostBlockKind,
  getHostCooldownStatus,
  ImageCloudflareError,
  type ImageFetchPriority,
  ImageRateLimitError,
  isHostInCooldownOrBlocked,
  promoteHostTaskPriority,
  recordHostCloudflareBlock,
  recordHostRateLimit,
  recordHostSuccess,
  resetHostSchedulerState,
  scheduleHostTask,
} from '@/src/core/image-loader/hostScheduler';
import {
  clearPageBlobCache as clearPageBlobCacheStore,
  getCachedPageBlob,
  getPageCacheStats,
  isValidImageBlob,
  putCachedPageBlob,
} from '@/src/core/image-loader/pageCache';
import { isCloudflareChallengeResponse } from '@/src/core/parser/cloudflareDetect';
import { upgradeCoverImageUrl } from '@/src/core/parser/coverQuality';

export {
  clearHostCooldown,
  getHostBlockKind,
  getHostCooldownStatus,
  getPageCacheStats,
  ImageCloudflareError,
  ImageRateLimitError,
  isHostInCooldownOrBlocked,
};
export type { ImageFetchPriority };

interface InflightBlobEntry {
  url: string;
  scopeId: string;
  priority: ImageFetchPriority;
  internalController: AbortController;
  activeCallers: number;
  promise: Promise<Blob>;
}

const scopeUrls = new Map<string, Map<string, string>>();
const scopeAbortControllers = new Map<string, AbortController>();
const inflightRequests = new Map<string, InflightBlobEntry>();
const ensuredRefererPairs = new Set<string>();
const failedCoverUpgrades = new Set<string>();

const MAX_COVER_CACHE_ENTRIES = 2000;
const MAX_COVER_BYTES = 8_000_000;
const MAX_UNPINNED_COVER_CACHE_BYTES = 250 * 1024 * 1024;
const UNPINNED_COVER_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COVER_TRIM_WRITE_INTERVAL = 20;
const COVER_TRIM_MIN_MS = 30_000;
const MAX_FAILED_COVER_UPGRADES = 500;
const MAX_ENSURED_REFERER_PAIRS = 500;
const SINGLE_RETRY_429_MAX_MS = 4_000;

let coverWritesSinceTrim = 0;
let lastCoverTrimAt = 0;
let activeCoverTrimPromise: Promise<void> | null = null;

function recordFailedCoverUpgrade(url: string): void {
  if (failedCoverUpgrades.size >= MAX_FAILED_COVER_UPGRADES) {
    const oldest = failedCoverUpgrades.values().next().value;
    if (oldest) failedCoverUpgrades.delete(oldest);
  }
  failedCoverUpgrades.add(url);
}

function createAbortError(): DOMException {
  return new DOMException('Image request aborted', 'AbortError');
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

function priorityRank(priority: ImageFetchPriority): number {
  if (priority === 'high') return 0;
  if (priority === 'normal') return 1;
  return 2;
}

function getOrCreateScopeController(scopeId: string): AbortController {
  let controller = scopeAbortControllers.get(scopeId);
  if (!controller || controller.signal.aborted) {
    controller = new AbortController();
    scopeAbortControllers.set(scopeId, controller);
  }
  return controller;
}

export function clearImageProxyCache(): void {
  clearAllSiteTabProxyHints();
  resetHostSchedulerState();
}

export function getCachedScopeBlobUrl(scopeId: string, imageUrl: string): string | null {
  const trimmed = imageUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return trimmed;
  }
  return scopeUrls.get(scopeId)?.get(trimmed) ?? null;
}

function safeOrigin(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function delayWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(createAbortError());

  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

async function decodeBase64ToBlob(base64: string, contentType?: string): Promise<Blob> {
  const mime = contentType || 'image/jpeg';
  try {
    const res = await fetch(`data:${mime};base64,${base64}`);
    if (res.ok) {
      return await res.blob();
    }
  } catch {
    // Synchronous fallback when data-URLs are unsupported by fetch (e.g. jsdom)
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

type TabImageResult =
  | { kind: 'blob'; blob: Blob }
  | { kind: 'cloudflare'; status: number }
  | { kind: 'rate_limit'; status: number; retryAfter?: string }
  | { kind: 'retryable'; status: number }
  | { kind: 'error'; status: number }
  | { kind: 'no_tab' };

async function tryFetchImageViaTab(
  imageUrl: string,
  refererUrl?: string,
): Promise<TabImageResult> {
  const proxied = await requestTabProxyFetch({
    url: imageUrl,
    method: 'GET',
    responseMode: 'base64',
    fallbackTabOrigin: safeOrigin(refererUrl),
    refererUrl,
  });
  if (!proxied?.foundTab) {
    return { kind: 'no_tab' };
  }
  if (proxied.ok && proxied.bodyBase64) {
    if (proxied.finalUrl?.includes('/lelsec')) {
      return { kind: 'error', status: 403 };
    }
    const contentType = (proxied.headers?.['content-type'] ?? '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
      const status = proxied.status ?? 200;
      const headers = new Headers(proxied.headers ?? {});
      if (isCloudflareChallengeResponse(status, headers, proxied.bodyText ?? '')) {
        return { kind: 'cloudflare', status };
      }
      return { kind: 'error', status };
    }
    const blob = await decodeBase64ToBlob(proxied.bodyBase64, proxied.headers?.['content-type']);
    if (!isValidImageBlob(blob)) {
      return { kind: 'error', status: proxied.status ?? 200 };
    }
    return { kind: 'blob', blob };
  }
  const status = proxied.status ?? 0;
  const headers = new Headers(proxied.headers ?? {});
  if (isCloudflareChallengeResponse(status, headers, proxied.bodyText ?? '')) {
    return { kind: 'cloudflare', status };
  }
  if (status === 429) {
    return {
      kind: 'rate_limit',
      status: 429,
      retryAfter: headers.get('retry-after') ?? undefined,
    };
  }
  if (status === 502 || status === 503 || status === 504 || proxied.error) {
    return { kind: 'retryable', status };
  }
  return { kind: 'error', status };
}

async function downloadImageBlobOnce(
  imageUrl: string,
  refererUrl?: string,
  signal?: AbortSignal,
): Promise<Blob> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const host = extractHostFromUrl(imageUrl);
  const useTabFirst =
    isSiteTabProxied(imageUrl) || (refererUrl ? isSiteTabProxied(refererUrl) : false);

  if (useTabFirst) {
    const tabRes = await tryFetchImageViaTab(imageUrl, refererUrl);
    if (signal?.aborted) throw createAbortError();

    if (tabRes.kind === 'blob') {
      markSiteTabProxied(imageUrl);
      recordHostSuccess(imageUrl);
      return tabRes.blob;
    }
    if (tabRes.kind === 'cloudflare') {
      recordHostCloudflareBlock(imageUrl);
      throw new ImageCloudflareError(host, tabRes.status);
    }
    if (tabRes.kind === 'rate_limit') {
      const retryAfterMs = recordHostRateLimit(imageUrl, tabRes.retryAfter);
      throw new ImageRateLimitError(host, retryAfterMs);
    }
    if (tabRes.kind === 'retryable') {
      throw Object.assign(new Error(`Temporary HTTP ${tabRes.status} on image`), {
        retryable: true,
      });
    }
    if (tabRes.kind === 'error') {
      // On 403/0 from tab proxy (e.g. strict CDN referer/origin rules), fall through to direct fetch with DNR Referer once
      if (tabRes.status !== 403 && tabRes.status !== 0) {
        throw new Error(`HTTP ${tabRes.status} on image`);
      }
    } else {
      // Proxy tab was closed: clear BOTH imageUrl and refererUrl hints before direct fallback
      clearSiteTabProxied(imageUrl);
      if (refererUrl) {
        clearSiteTabProxied(refererUrl);
      }
    }
  }

  let response: Response;
  try {
    response = await fetch(imageUrl, { credentials: 'include', signal });
  } catch (firstErr) {
    if (isAbortError(firstErr) || signal?.aborted) {
      throw createAbortError();
    }
    // Fallback without cookies when CDN returns Access-Control-Allow-Origin: * (e.g. data2.scan-manga.com)
    try {
      response = await fetch(imageUrl, { credentials: 'omit', signal });
    } catch (secondErr) {
      if (isAbortError(secondErr) || signal?.aborted) {
        throw createAbortError();
      }
      const tabRes = await tryFetchImageViaTab(imageUrl, refererUrl);
      if (signal?.aborted) throw createAbortError();
      if (tabRes.kind === 'blob') {
        markSiteTabProxied(imageUrl);
        recordHostSuccess(imageUrl);
        return tabRes.blob;
      }
      if (tabRes.kind === 'cloudflare') {
        recordHostCloudflareBlock(imageUrl);
        throw new ImageCloudflareError(host, tabRes.status);
      }
      if (tabRes.kind === 'rate_limit') {
        const retryAfterMs = recordHostRateLimit(imageUrl, tabRes.retryAfter);
        throw new ImageRateLimitError(host, retryAfterMs);
      }
      throw Object.assign(new Error('Network error fetching image'), { retryable: true });
    }
  }

  if (response.ok) {
    if (response.url.includes('/lelsec')) {
      throw new Error('Image refused by host');
    }
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
      const errText = await response.text().catch(() => '');
      if (isCloudflareChallengeResponse(response.status, response.headers, errText)) {
        const tabRes = await tryFetchImageViaTab(imageUrl, refererUrl);
        if (signal?.aborted) throw createAbortError();
        if (tabRes.kind === 'blob') {
          markSiteTabProxied(imageUrl);
          recordHostSuccess(imageUrl);
          return tabRes.blob;
        }
        recordHostCloudflareBlock(imageUrl);
        throw new ImageCloudflareError(
          host,
          tabRes.kind === 'cloudflare' ? tabRes.status : response.status,
        );
      }
      throw new Error('Non-image response received');
    }
    const blob = await response.blob();
    if (!isValidImageBlob(blob)) {
      throw new Error('Non-image response received');
    }
    recordHostSuccess(imageUrl);
    return blob;
  }

  let cfDetected = response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge';
  if (
    !cfDetected &&
    (response.status === 403 || response.status === 503 || response.status === 429)
  ) {
    const errText = await response.text().catch(() => '');
    cfDetected = isCloudflareChallengeResponse(response.status, response.headers, errText);
  }

  if (cfDetected) {
    const tabRes = await tryFetchImageViaTab(imageUrl, refererUrl);
    if (signal?.aborted) throw createAbortError();

    if (tabRes.kind === 'blob') {
      markSiteTabProxied(imageUrl);
      recordHostSuccess(imageUrl);
      return tabRes.blob;
    }
    if (tabRes.kind === 'rate_limit') {
      const retryAfterMs = recordHostRateLimit(imageUrl, tabRes.retryAfter);
      throw new ImageRateLimitError(host, retryAfterMs);
    }
    if (tabRes.kind === 'retryable') {
      throw Object.assign(new Error(`Temporary HTTP ${tabRes.status} on image`), {
        retryable: true,
      });
    }
    recordHostCloudflareBlock(imageUrl);
    throw new ImageCloudflareError(
      host,
      tabRes.kind === 'cloudflare' ? tabRes.status : response.status,
    );
  }

  if (response.status === 403 && !useTabFirst) {
    const tabRes = await tryFetchImageViaTab(imageUrl, refererUrl);
    if (signal?.aborted) throw createAbortError();
    if (tabRes.kind === 'blob') {
      markSiteTabProxied(imageUrl);
      recordHostSuccess(imageUrl);
      return tabRes.blob;
    }
    if (tabRes.kind === 'cloudflare') {
      recordHostCloudflareBlock(imageUrl);
      throw new ImageCloudflareError(host, tabRes.status);
    }
    if (tabRes.kind === 'rate_limit') {
      const retryAfterMs = recordHostRateLimit(imageUrl, tabRes.retryAfter);
      throw new ImageRateLimitError(host, retryAfterMs);
    }
  }

  if (response.status === 429) {
    const retryAfterMs = recordHostRateLimit(imageUrl, response.headers.get('retry-after'));
    throw new ImageRateLimitError(host, retryAfterMs);
  }

  if (response.status === 502 || response.status === 503 || response.status === 504) {
    throw Object.assign(new Error(`Temporary HTTP ${response.status} on image`), {
      retryable: true,
    });
  }

  throw new Error(`HTTP ${response.status} on image`);
}

async function ensureReferer(imageUrl: string, refererUrl?: string): Promise<void> {
  if (!refererUrl) return;
  try {
    const parsedImg = new URL(imageUrl);
    const imgHost = parsedImg.host.toLowerCase();
    const parsedRef = new URL(refererUrl);
    const refHost = parsedRef.host.toLowerCase();
    const refererValue =
      parsedRef.pathname && parsedRef.pathname !== '/' ? parsedRef.toString() : parsedRef.origin;
    const sameHostPrefix =
      imgHost === refHost ? parsedImg.pathname.split('/').slice(0, -1).join('/') || '/' : '';
    const key = `${imgHost}${sameHostPrefix}::${refererValue}`;
    if (ensuredRefererPairs.has(key)) return;
    if (ensuredRefererPairs.size >= MAX_ENSURED_REFERER_PAIRS) {
      const oldest = ensuredRefererPairs.values().next().value;
      if (oldest) ensuredRefererPairs.delete(oldest);
    }
    ensuredRefererPairs.add(key);
    await sendBackgroundMessage({
      type: 'ENSURE_IMAGE_REFERER',
      imageUrl,
      refererOrigin: refererValue,
    });
  } catch {
    // Ignore invalid URLs
  }
}

function trackScopeUrl(scopeId: string, originalUrl: string, objectUrl: string): void {
  let map = scopeUrls.get(scopeId);
  if (!map) {
    map = new Map();
    scopeUrls.set(scopeId, map);
  }
  map.set(originalUrl, objectUrl);
}

async function trimCoverCacheIfNeeded(): Promise<void> {
  coverWritesSinceTrim += 1;
  const now = Date.now();
  if (activeCoverTrimPromise) return;
  if (
    lastCoverTrimAt > 0 &&
    coverWritesSinceTrim < COVER_TRIM_WRITE_INTERVAL &&
    now - lastCoverTrimAt < COVER_TRIM_MIN_MS
  ) {
    return;
  }

  activeCoverTrimPromise = (async () => {
    try {
      coverWritesSinceTrim = 0;
      lastCoverTrimAt = Date.now();

      const count = await db.coverBlobs.count();
      if (count <= 200) return;

      const pinnedUrls = new Set<string>();
      const addPinned = (raw?: string) => {
        const trimmed = raw?.trim();
        if (!trimmed) return;
        pinnedUrls.add(trimmed);
        const upgraded = upgradeCoverImageUrl(trimmed, { mode: 'detail' });
        if (upgraded) pinnedUrls.add(upgraded);
      };

      try {
        const favorites = await db.mangas.filter((m) => m.favorite).toArray();
        const favIds = new Set(favorites.map((m) => m.id));
        for (const m of favorites) {
          addPinned(m.coverUrl);
        }
        const historyRows = await db.history.toArray();
        for (const h of historyRows) {
          addPinned(h.coverUrl);
        }
        if (favIds.size > 0) {
          const allLinks = await db.mangaSources.toArray();
          for (const link of allLinks) {
            if (favIds.has(link.mangaId)) {
              addPinned(link.coverUrl);
            }
          }
        }
      } catch {
        // Fall back to standard FIFO trim if pinning lookup fails
      }

      const cutoff = Date.now() - UNPINNED_COVER_TTL_MS;
      const toDelete: string[] = [];
      const retainedUnpinned: Array<{ url: string; size: number }> = [];
      let unpinnedBytes = 0;

      await db.coverBlobs.orderBy('cachedAt').each((row) => {
        if (pinnedUrls.has(row.url)) return;
        if (row.cachedAt < cutoff) {
          toDelete.push(row.url);
          return;
        }
        const size = row.blob?.size ?? 0;
        unpinnedBytes += size;
        retainedUnpinned.push({ url: row.url, size });
      });

      let remainingCount = retainedUnpinned.length;
      for (const entry of retainedUnpinned) {
        if (
          remainingCount <= MAX_COVER_CACHE_ENTRIES &&
          unpinnedBytes <= MAX_UNPINNED_COVER_CACHE_BYTES
        ) {
          break;
        }
        toDelete.push(entry.url);
        unpinnedBytes -= entry.size;
        remainingCount -= 1;
      }

      if (toDelete.length > 0) {
        await db.coverBlobs.bulkDelete(toDelete);
      }
    } catch {
      // Ignore IDB errors in restricted or test contexts
    } finally {
      activeCoverTrimPromise = null;
    }
  })();

  await activeCoverTrimPromise;
}

export async function fetchImageBlob(
  imageUrl: string,
  refererUrl?: string,
  priority: ImageFetchPriority = 'high',
  signal?: AbortSignal,
): Promise<Blob> {
  const trimmed = imageUrl.trim();
  if (!trimmed) {
    throw new Error('Empty image URL.');
  }
  if (signal?.aborted) {
    throw createAbortError();
  }

  await ensureReferer(trimmed, refererUrl);

  const retryBackoffs = [500, 1200];
  let lastErr: unknown;

  for (let attempt = 0; attempt <= retryBackoffs.length; attempt += 1) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const tabProxied =
      isSiteTabProxied(trimmed) || (refererUrl ? isSiteTabProxied(refererUrl) : false);

    try {
      const blob = await scheduleHostTask(
        trimmed,
        { priority, tabProxied, signal },
        () => downloadImageBlobOnce(trimmed, refererUrl, signal),
      );
      if (!blob || blob.size === 0) {
        throw new Error('Empty image received');
      }
      return blob;
    } catch (err) {
      lastErr = err;
      if (isAbortError(err) || signal?.aborted) {
        throw createAbortError();
      }
      if (err instanceof ImageCloudflareError) {
        throw err;
      }
      if (err instanceof ImageRateLimitError) {
        // Never retry low-priority background preloads, long Retry-Afters, or repeated 429s
        if (
          priority === 'low' ||
          attempt > 0 ||
          err.retryAfterMs > SINGLE_RETRY_429_MAX_MS
        ) {
          throw err;
        }
        await delayWithSignal(err.retryAfterMs + 15, signal);
        continue;
      }

      const retryable = Boolean(
        err &&
          typeof err === 'object' &&
          'retryable' in err &&
          (err as { retryable?: boolean }).retryable,
      );
      const waitMs = retryBackoffs[attempt];
      if (!retryable || waitMs === undefined) {
        throw err;
      }
      await delayWithSignal(waitMs, signal);
    }
  }

  throw lastErr;
}

function awaitWithCallerAbort(
  entry: InflightBlobEntry,
  callerSignal?: AbortSignal,
): Promise<Blob> {
  if (!callerSignal) {
    return entry.promise;
  }
  if (callerSignal.aborted) {
    return Promise.reject(createAbortError());
  }

  entry.activeCallers += 1;

  return new Promise<Blob>((resolve, reject) => {
    let settled = false;

    const releaseCaller = (aborted: boolean) => {
      if (settled) return;
      settled = true;
      callerSignal.removeEventListener('abort', onCallerAbort);
      entry.activeCallers = Math.max(0, entry.activeCallers - 1);
      if (aborted && entry.activeCallers === 0) {
        entry.internalController.abort();
      }
    };

    const onCallerAbort = () => {
      releaseCaller(true);
      reject(createAbortError());
    };

    callerSignal.addEventListener('abort', onCallerAbort, { once: true });

    entry.promise.then(
      (blob) => {
        releaseCaller(false);
        resolve(blob);
      },
      (err) => {
        releaseCaller(false);
        reject(err);
      },
    );
  });
}

async function materializeScopeBlobUrl(
  scopeId: string,
  trimmedUrl: string,
  blob: Blob,
  scopeSignal: AbortSignal,
  callerSignal?: AbortSignal,
  preloadOnly?: boolean,
): Promise<string> {
  if (callerSignal?.aborted || scopeSignal.aborted) {
    throw createAbortError();
  }
  const existing = scopeUrls.get(scopeId)?.get(trimmedUrl);
  if (existing) {
    return existing;
  }
  if (preloadOnly) {
    return '';
  }
  const displayBlob =
    scopeId === 'covers' ? await resampleCoverBlobForDisplay(blob) : blob;
  if (callerSignal?.aborted || scopeSignal.aborted) {
    throw createAbortError();
  }
  const existingAfter = scopeUrls.get(scopeId)?.get(trimmedUrl);
  if (existingAfter) {
    return existingAfter;
  }
  const objectUrl = URL.createObjectURL(displayBlob);
  trackScopeUrl(scopeId, trimmedUrl, objectUrl);
  return objectUrl;
}

export async function fetchImageAsBlobUrl(
  imageUrl: string,
  refererUrl?: string,
  scopeId = 'covers',
  options?: {
    priority?: ImageFetchPriority;
    offlineChapterId?: string;
    pageIndex?: number;
    signal?: AbortSignal;
    preloadOnly?: boolean;
    chapterId?: string;
  },
): Promise<string> {
  const trimmed = imageUrl.trim();
  if (!trimmed) {
    throw new Error('Empty image URL.');
  }
  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) {
    return trimmed;
  }
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const existingInScope = scopeUrls.get(scopeId)?.get(trimmed);
  if (existingInScope) {
    return existingInScope;
  }

  const scopeCtrl = getOrCreateScopeController(scopeId);
  const priority: ImageFetchPriority = options?.priority ?? 'high';
  const inflightKey = `${scopeId}::${trimmed}`;

  let entry = inflightRequests.get(inflightKey);
  if (entry && !entry.internalController.signal.aborted) {
    if (priorityRank(priority) < priorityRank(entry.priority)) {
      entry.priority = priority;
      promoteHostTaskPriority(trimmed, priority);
    }
    const blob = await awaitWithCallerAbort(entry, options?.signal);
    return materializeScopeBlobUrl(
      scopeId,
      trimmed,
      blob,
      scopeCtrl.signal,
      options?.signal,
      options?.preloadOnly,
    );
  }

  const internalController = new AbortController();
  const onScopeAbort = () => internalController.abort();
  scopeCtrl.signal.addEventListener('abort', onScopeAbort, { once: true });

  const newEntry: InflightBlobEntry = {
    url: trimmed,
    scopeId,
    priority,
    internalController,
    activeCallers: options?.signal ? 0 : 1,
    promise: Promise.resolve(new Blob()),
  };

  newEntry.promise = (async (): Promise<Blob> => {
    try {
      if (options?.offlineChapterId && options.pageIndex !== undefined) {
        try {
          const offlinePage = await db.chapterPageBlobs.get(
            `${options.offlineChapterId}:${options.pageIndex}`,
          );
          if (offlinePage?.blob) {
            return offlinePage.blob;
          }
        } catch {
          // Ignore IDB errors in non-IDB environments
        }
      }

      if (scopeId === 'covers') {
        const readCachedCover = async (key: string): Promise<Blob | null> => {
          try {
            const cached = await db.coverBlobs.get(key);
            if (!cached?.blob) return null;
            if (!isValidImageBlob(cached.blob)) {
              void db.coverBlobs.delete(key).catch(() => {});
              return null;
            }
            return cached.blob;
          } catch {
            return null;
          }
        };

        const storeCachedCover = async (key: string, blob: Blob): Promise<void> => {
          if (blob.size < MAX_COVER_BYTES && isValidImageBlob(blob)) {
            try {
              await db.coverBlobs.put({
                url: key,
                referer: refererUrl ?? '',
                mimeType: blob.type || 'image/jpeg',
                blob,
                cachedAt: Date.now(),
              });
              void trimCoverCacheIfNeeded();
            } catch {
              // Quota or transaction ignored for optional cover cache
            }
          }
        };

        const hdUrl = upgradeCoverImageUrl(trimmed, { mode: 'detail' }) ?? trimmed;
        if (hdUrl !== trimmed && !failedCoverUpgrades.has(hdUrl)) {
          const cachedHd = await readCachedCover(hdUrl);
          if (cachedHd) return cachedHd;

          if (internalController.signal.aborted) {
            throw createAbortError();
          }

          try {
            const hdBlob = await fetchImageBlob(
              hdUrl,
              refererUrl,
              newEntry.priority,
              internalController.signal,
            );
            await storeCachedCover(hdUrl, hdBlob);
            void db.coverBlobs.delete(trimmed).catch(() => {});
            return hdBlob;
          } catch (hdErr) {
            if (isAbortError(hdErr) || internalController.signal.aborted) {
              throw createAbortError();
            }
            const isTransientOrBlocked =
              hdErr instanceof ImageCloudflareError ||
              hdErr instanceof ImageRateLimitError ||
              Boolean(
                hdErr &&
                  typeof hdErr === 'object' &&
                  'retryable' in hdErr &&
                  (hdErr as { retryable?: boolean }).retryable,
              );
            const fallbackCached = await readCachedCover(trimmed);
            if (fallbackCached) {
              return fallbackCached;
            }
            if (isTransientOrBlocked) {
              throw hdErr;
            }
            // Likely 404 where uncropped original doesn't exist: remember and fall back to original URL
            recordFailedCoverUpgrade(hdUrl);
          }
        }

        const cachedOrig = await readCachedCover(trimmed);
        if (cachedOrig) return cachedOrig;

        if (internalController.signal.aborted) {
          throw createAbortError();
        }

        const blob = await fetchImageBlob(
          trimmed,
          refererUrl,
          newEntry.priority,
          internalController.signal,
        );
        await storeCachedCover(trimmed, blob);
        return blob;
      }

      const cachedPage = await getCachedPageBlob(trimmed);
      if (cachedPage) {
        return cachedPage;
      }

      if (internalController.signal.aborted) {
        throw createAbortError();
      }

      const blob = await fetchImageBlob(
        trimmed,
        refererUrl,
        newEntry.priority,
        internalController.signal,
      );

      await putCachedPageBlob({
        url: trimmed,
        blob,
        referer: refererUrl,
        chapterId: options?.chapterId,
      });

      return blob;
    } finally {
      scopeCtrl.signal.removeEventListener('abort', onScopeAbort);
      if (inflightRequests.get(inflightKey) === newEntry) {
        inflightRequests.delete(inflightKey);
      }
    }
  })();

  inflightRequests.set(inflightKey, newEntry);
  entry = newEntry;

  const blob = await awaitWithCallerAbort(entry, options?.signal);
  return materializeScopeBlobUrl(
    scopeId,
    trimmed,
    blob,
    scopeCtrl.signal,
    options?.signal,
    options?.preloadOnly,
  );
}

export function revokeScopeBlobUrls(scopeId: string): void {
  const scopeCtrl = scopeAbortControllers.get(scopeId);
  if (scopeCtrl) {
    scopeAbortControllers.delete(scopeId);
    scopeCtrl.abort();
  }

  const map = scopeUrls.get(scopeId);
  if (!map) return;
  for (const objectUrl of map.values()) {
    if (objectUrl.startsWith('blob:')) {
      URL.revokeObjectURL(objectUrl);
    }
  }
  scopeUrls.delete(scopeId);
}

export async function clearPageBlobCache(): Promise<void> {
  for (const sc of Array.from(scopeUrls.keys())) {
    if (sc !== 'covers') {
      revokeScopeBlobUrls(sc);
    }
  }
  await clearPageBlobCacheStore();
}

export async function getCoverCacheStats(): Promise<{ count: number; totalBytes: number }> {
  try {
    let count = 0;
    let totalBytes = 0;
    await db.coverBlobs.each((row) => {
      count += 1;
      totalBytes += row.blob?.size ?? 0;
    });
    return { count, totalBytes };
  } catch {
    return { count: 0, totalBytes: 0 };
  }
}

export async function clearCoverBlobCache(): Promise<void> {
  revokeScopeBlobUrls('covers');
  failedCoverUpgrades.clear();
  try {
    await db.coverBlobs.clear();
  } catch {
    // Ignore IDB errors
  }
}
