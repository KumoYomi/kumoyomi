import {
  getSiteRootDomain,
  isSiteTabProxied,
  onAnyCloudflareDomainUnlocked,
} from '@/src/core/extension/browserBridge';

export type ImageFetchPriority = 'high' | 'normal' | 'low';

export class ImageRateLimitError extends Error {
  readonly host: string;
  readonly retryAfterMs: number;

  constructor(host: string, retryAfterMs: number, message?: string) {
    super(
      message ??
        `Rate limited on ${host} (retry after ${Math.max(1, Math.ceil(retryAfterMs / 1000))}s).`,
    );
    this.name = 'ImageRateLimitError';
    this.host = host;
    this.retryAfterMs = retryAfterMs;
  }
}

export class ImageCloudflareError extends Error {
  readonly host: string;
  readonly status: number;

  constructor(host: string, status: number, message?: string) {
    super(message ?? `Cloudflare challenge (HTTP ${status}) on ${host}.`);
    this.name = 'ImageCloudflareError';
    this.host = host;
    this.status = status;
  }
}

const MAX_GLOBAL_CONCURRENCY = 6;
const MAX_HOST_CONCURRENCY = 2;
const MAX_HOST_LOW_CONCURRENCY = 1;
const MAX_HOST_TAB_PROXIED_CONCURRENCY = 1;
const CF_CIRCUIT_BREAKER_MS = 60_000;
const BASE_RATE_LIMIT_MS = 3_000;
const MAX_RATE_LIMIT_MS = 60_000;

interface QueuedWaiter {
  id: number;
  host: string;
  url: string;
  priority: ImageFetchPriority;
  spacingMs: number;
  tabProxied: boolean;
  signal?: AbortSignal;
  abortHandler?: () => void;
  resolve: () => void;
  reject: (err: unknown) => void;
}

interface HostState {
  host: string;
  rootDomain: string;
  activeCount: number;
  activeHighCount: number;
  queue: QueuedWaiter[];
  lastDispatchAt: number;
  pacingTimer: ReturnType<typeof setTimeout> | null;
  rateLimitedUntil: number;
  consecutive429s: number;
  cfBlockedUntil: number;
}

const hostStates = new Map<string, HostState>();
let globalActiveCount = 0;
let nextWaiterId = 1;
let roundRobinCursor = 0;

function createAbortError(): DOMException {
  return new DOMException('Image request aborted', 'AbortError');
}

function priorityRank(priority: ImageFetchPriority): number {
  if (priority === 'high') return 0;
  if (priority === 'normal') return 1;
  return 2;
}

function computeSpacingMs(priority: ImageFetchPriority): number {
  if (priority === 'high') return 0;
  if (priority === 'normal') {
    return 120 + Math.floor(Math.random() * 101);
  }
  return 380 + Math.floor(Math.random() * 261);
}

export function extractHostFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return rawUrl.toLowerCase();
  }
}

function extractRootFromUrl(rawUrl: string): string {
  try {
    return getSiteRootDomain(new URL(rawUrl).hostname);
  } catch {
    return rawUrl.toLowerCase();
  }
}

function getOrCreateHostState(rawUrl: string): HostState {
  const host = extractHostFromUrl(rawUrl);
  let state = hostStates.get(host);
  if (!state) {
    state = {
      host,
      rootDomain: extractRootFromUrl(rawUrl),
      activeCount: 0,
      activeHighCount: 0,
      queue: [],
      lastDispatchAt: 0,
      pacingTimer: null,
      rateLimitedUntil: 0,
      consecutive429s: 0,
      cfBlockedUntil: 0,
    };
    hostStates.set(host, state);
  }
  return state;
}

function insertWaiterByPriority(queue: QueuedWaiter[], waiter: QueuedWaiter): void {
  const rank = priorityRank(waiter.priority);
  const idx = queue.findIndex((existing) => priorityRank(existing.priority) > rank);
  if (idx === -1) {
    queue.push(waiter);
  } else {
    queue.splice(idx, 0, waiter);
  }
}

function detachAbortListener(waiter: QueuedWaiter): void {
  if (waiter.signal && waiter.abortHandler) {
    waiter.signal.removeEventListener('abort', waiter.abortHandler);
    waiter.abortHandler = undefined;
  }
}

function clearPacingTimer(state: HostState): void {
  if (state.pacingTimer !== null) {
    clearTimeout(state.pacingTimer);
    state.pacingTimer = null;
  }
}

function hasQueuedHigh(state: HostState): boolean {
  return state.queue.some((w) => w.priority === 'high');
}

function hostConcurrencyLimitFor(waiter: QueuedWaiter): number {
  if (waiter.tabProxied || isSiteTabProxied(waiter.url)) {
    return MAX_HOST_TAB_PROXIED_CONCURRENCY;
  }
  if (waiter.priority === 'low') {
    return MAX_HOST_LOW_CONCURRENCY;
  }
  return MAX_HOST_CONCURRENCY;
}

function canDispatchHead(state: HostState, now: number): { ready: boolean; waitMs: number } {
  const head = state.queue[0];
  if (!head) return { ready: false, waitMs: 0 };

  // Reject immediately if blocked by Cloudflare or rate limit while queued
  if (state.cfBlockedUntil > now || state.rateLimitedUntil > now) {
    return { ready: true, waitMs: 0 };
  }

  // Strict 'low' yield whenever 'high' is active or queued on this host
  if (head.priority === 'low' && (state.activeHighCount > 0 || hasQueuedHigh(state))) {
    return { ready: false, waitMs: 0 };
  }

  const limit = hostConcurrencyLimitFor(head);
  if (state.activeCount >= limit) {
    return { ready: false, waitMs: 0 };
  }

  if (state.lastDispatchAt > 0 && head.spacingMs > 0) {
    const elapsed = now - state.lastDispatchAt;
    if (elapsed < head.spacingMs) {
      return { ready: false, waitMs: head.spacingMs - elapsed };
    }
  }

  return { ready: true, waitMs: 0 };
}

function schedulePacingPump(state: HostState, waitMs: number): void {
  if (state.pacingTimer !== null) return;
  state.pacingTimer = setTimeout(() => {
    state.pacingTimer = null;
    pumpScheduler();
  }, Math.max(10, waitMs));
}

function pumpScheduler(): void {
  const states = Array.from(hostStates.values()).filter((s) => s.queue.length > 0);
  if (states.length === 0) return;

  // Dispatch blocked/aborted waiters immediately even if global slots are full
  const now = Date.now();
  for (const state of states) {
    while (state.queue.length > 0) {
      const head = state.queue[0]!;
      if (head.signal?.aborted) {
        state.queue.shift();
        detachAbortListener(head);
        head.reject(createAbortError());
        continue;
      }
      if (state.cfBlockedUntil > now) {
        state.queue.shift();
        detachAbortListener(head);
        head.reject(new ImageCloudflareError(state.host, 403));
        continue;
      }
      if (state.rateLimitedUntil > now) {
        state.queue.shift();
        detachAbortListener(head);
        head.reject(new ImageRateLimitError(state.host, state.rateLimitedUntil - now));
        continue;
      }
      break;
    }
  }

  let dispatchedAny = true;
  while (globalActiveCount < MAX_GLOBAL_CONCURRENCY && dispatchedAny) {
    dispatchedAny = false;
    const activeHosts = Array.from(hostStates.values()).filter((s) => s.queue.length > 0);
    if (activeHosts.length === 0) break;

    // Order hosts by head priority (high -> normal -> low), with round-robin fairness per tier
    const rotated = activeHosts.map((state, idx) => ({
      state,
      rank: priorityRank(state.queue[0]!.priority),
      order: (idx - (roundRobinCursor % activeHosts.length) + activeHosts.length) % activeHosts.length,
    }));
    rotated.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.order - b.order));

    const tickNow = Date.now();
    for (const entry of rotated) {
      if (globalActiveCount >= MAX_GLOBAL_CONCURRENCY) break;
      const state = entry.state;
      const check = canDispatchHead(state, tickNow);
      if (!check.ready) {
        if (check.waitMs > 0) {
          schedulePacingPump(state, check.waitMs);
        }
        continue;
      }

      const waiter = state.queue.shift();
      if (!waiter) continue;
      detachAbortListener(waiter);

      if (waiter.signal?.aborted) {
        waiter.reject(createAbortError());
        dispatchedAny = true;
        continue;
      }
      if (state.cfBlockedUntil > tickNow) {
        waiter.reject(new ImageCloudflareError(state.host, 403));
        dispatchedAny = true;
        continue;
      }
      if (state.rateLimitedUntil > tickNow) {
        waiter.reject(new ImageRateLimitError(state.host, state.rateLimitedUntil - tickNow));
        dispatchedAny = true;
        continue;
      }

      clearPacingTimer(state);
      globalActiveCount += 1;
      state.activeCount += 1;
      if (waiter.priority === 'high') {
        state.activeHighCount += 1;
      }
      state.lastDispatchAt = tickNow;
      roundRobinCursor = (roundRobinCursor + 1) % Math.max(1, activeHosts.length);
      dispatchedAny = true;
      waiter.resolve();
    }
  }
}

/**
 * Parses an HTTP Retry-After header (delta-seconds or HTTP-date) into milliseconds.
 */
export function parseRetryAfterMs(headerValue?: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number.parseFloat(trimmed);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(MAX_RATE_LIMIT_MS, Math.max(500, Math.round(secs * 1000)));
    }
  }

  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const diff = parsedDate - Date.now();
    if (diff > 0) {
      return Math.min(MAX_RATE_LIMIT_MS, Math.max(500, diff));
    }
  }
  return null;
}

/**
 * Records a non-CF HTTP 429 on the target host and activates cooldown + exponential backoff.
 */
export function recordHostRateLimit(rawUrl: string, retryAfterHeader?: string | null): number {
  const state = getOrCreateHostState(rawUrl);
  const exponent = state.consecutive429s;
  state.consecutive429s += 1;

  const parsedHeaderMs = parseRetryAfterMs(retryAfterHeader);
  const expBaseMs = Math.min(MAX_RATE_LIMIT_MS, BASE_RATE_LIMIT_MS * 2 ** exponent);
  const jitterCap = Math.min(1_000, Math.round(expBaseMs * 0.08));
  const jitterMs = Math.floor(Math.random() * (jitterCap + 1));
  const cooldownMs =
    parsedHeaderMs !== null
      ? Math.min(MAX_RATE_LIMIT_MS, parsedHeaderMs)
      : Math.min(MAX_RATE_LIMIT_MS, expBaseMs + jitterMs);

  const now = Date.now();
  state.rateLimitedUntil = Math.max(state.rateLimitedUntil, now + cooldownMs);

  // Immediately fail any queued tasks on this host so we never hammer a 429 host
  if (state.queue.length > 0) {
    const queued = state.queue.splice(0, state.queue.length);
    clearPacingTimer(state);
    for (const waiter of queued) {
      detachAbortListener(waiter);
      waiter.reject(new ImageRateLimitError(state.host, state.rateLimitedUntil - now));
    }
  }

  return cooldownMs;
}

/**
 * Trips the 60s Cloudflare circuit breaker for the target host.
 */
export function recordHostCloudflareBlock(
  rawUrl: string,
  durationMs = CF_CIRCUIT_BREAKER_MS,
): void {
  const state = getOrCreateHostState(rawUrl);
  const now = Date.now();
  state.cfBlockedUntil = Math.max(state.cfBlockedUntil, now + durationMs);

  if (state.queue.length > 0) {
    const queued = state.queue.splice(0, state.queue.length);
    clearPacingTimer(state);
    for (const waiter of queued) {
      detachAbortListener(waiter);
      waiter.reject(new ImageCloudflareError(state.host, 403));
    }
  }
}

export function recordHostSuccess(rawUrl: string): void {
  const host = extractHostFromUrl(rawUrl);
  const state = hostStates.get(host);
  if (!state) return;
  state.consecutive429s = 0;
  state.cfBlockedUntil = 0;
  if (state.rateLimitedUntil <= Date.now()) {
    state.rateLimitedUntil = 0;
  }
}

export function getHostCooldownStatus(rawUrl: string): {
  rateLimitedUntil: number;
  cfBlockedUntil: number;
} {
  const host = extractHostFromUrl(rawUrl);
  const state = hostStates.get(host);
  if (!state) {
    return { rateLimitedUntil: 0, cfBlockedUntil: 0 };
  }
  const now = Date.now();
  return {
    rateLimitedUntil: state.rateLimitedUntil > now ? state.rateLimitedUntil : 0,
    cfBlockedUntil: state.cfBlockedUntil > now ? state.cfBlockedUntil : 0,
  };
}

export function isHostInCooldownOrBlocked(rawUrl: string): boolean {
  const status = getHostCooldownStatus(rawUrl);
  const now = Date.now();
  return status.rateLimitedUntil > now || status.cfBlockedUntil > now;
}

/**
 * Promotes any queued task matching `rawUrl` to a higher priority lane (e.g. low -> high).
 */
export function promoteHostTaskPriority(rawUrl: string, newPriority: ImageFetchPriority): void {
  const host = extractHostFromUrl(rawUrl);
  const state = hostStates.get(host);
  if (!state || state.queue.length === 0) return;

  const targetRank = priorityRank(newPriority);
  let changed = false;

  for (const waiter of state.queue) {
    if (waiter.url === rawUrl && priorityRank(waiter.priority) > targetRank) {
      waiter.priority = newPriority;
      waiter.spacingMs = computeSpacingMs(newPriority);
      changed = true;
    }
  }

  if (changed) {
    state.queue.sort((a, b) => {
      const rankDiff = priorityRank(a.priority) - priorityRank(b.priority);
      return rankDiff !== 0 ? rankDiff : a.id - b.id;
    });
    if (newPriority === 'high') {
      clearPacingTimer(state);
    }
    pumpScheduler();
  }
}

/**
 * Runs an image fetch task through the per-host anti-bot scheduler.
 */
export async function scheduleHostTask<T>(
  rawUrl: string,
  options: {
    priority: ImageFetchPriority;
    tabProxied?: boolean;
    signal?: AbortSignal;
  },
  task: () => Promise<T>,
): Promise<T> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const state = getOrCreateHostState(rawUrl);
  const now = Date.now();

  if (state.cfBlockedUntil > now) {
    throw new ImageCloudflareError(state.host, 403);
  }
  if (state.rateLimitedUntil > now) {
    throw new ImageRateLimitError(state.host, state.rateLimitedUntil - now);
  }

  let acquiredPriority: ImageFetchPriority = options.priority;

  await new Promise<void>((resolve, reject) => {
    const waiter: QueuedWaiter = {
      id: nextWaiterId++,
      host: state.host,
      url: rawUrl,
      priority: options.priority,
      spacingMs: computeSpacingMs(options.priority),
      tabProxied: Boolean(options.tabProxied),
      signal: options.signal,
      resolve: () => {
        acquiredPriority = waiter.priority;
        resolve();
      },
      reject,
    };

    if (options.signal) {
      const onAbort = () => {
        const idx = state.queue.indexOf(waiter);
        if (idx !== -1) {
          state.queue.splice(idx, 1);
          if (state.queue.length === 0) {
            clearPacingTimer(state);
          }
          detachAbortListener(waiter);
          reject(createAbortError());
        }
      };
      waiter.abortHandler = onAbort;
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    insertWaiterByPriority(state.queue, waiter);
    if (waiter.priority === 'high') {
      clearPacingTimer(state);
    }
    pumpScheduler();
  });

  try {
    return await task();
  } finally {
    globalActiveCount = Math.max(0, globalActiveCount - 1);
    state.activeCount = Math.max(0, state.activeCount - 1);
    if (acquiredPriority === 'high') {
      state.activeHighCount = Math.max(0, state.activeHighCount - 1);
    }
    pumpScheduler();
  }
}

export function getHostBlockKind(rawUrl: string): 'cloudflare' | 'rate_limit' | null {
  const state = hostStates.get(extractHostFromUrl(rawUrl));
  if (!state) return null;
  const now = Date.now();
  if (state.cfBlockedUntil > now) return 'cloudflare';
  if (state.rateLimitedUntil > now) return 'rate_limit';
  return null;
}

export function clearHostCooldown(rawUrl: string): void {
  const targetHost = extractHostFromUrl(rawUrl);
  const targetRoot = extractRootFromUrl(rawUrl);
  for (const state of hostStates.values()) {
    if (state.host === targetHost || (targetRoot && state.rootDomain === targetRoot)) {
      state.cfBlockedUntil = 0;
      state.rateLimitedUntil = 0;
      state.consecutive429s = 0;
    }
  }
  pumpScheduler();
}

export function resetHostSchedulerState(): void {
  for (const state of hostStates.values()) {
    clearPacingTimer(state);
    const queued = state.queue.splice(0, state.queue.length);
    for (const waiter of queued) {
      detachAbortListener(waiter);
      waiter.reject(createAbortError());
    }
  }
  hostStates.clear();
  globalActiveCount = 0;
  roundRobinCursor = 0;
}

// Immediately clear host Cloudflare circuit breakers when a root domain is unlocked.
onAnyCloudflareDomainUnlocked((unlockedRoot) => {
  for (const state of hostStates.values()) {
    if (state.rootDomain === unlockedRoot) {
      state.cfBlockedUntil = 0;
      state.rateLimitedUntil = 0;
      state.consecutive429s = 0;
    }
  }
  pumpScheduler();
});
