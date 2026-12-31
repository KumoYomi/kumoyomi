export interface TabProxyFetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  responseMode?: 'text' | 'base64';
  timeoutMs?: number;
  /** Origine du site principal déjà ouvert (utile pour les sous-domaines CDN). */
  fallbackTabOrigin?: string;
  /** Referer complet souhaité (ex: URL du chapitre pour les CDN anti-hotlink stricts). */
  refererUrl?: string;
}

export interface TabProxyFetchResult {
  foundTab: boolean;
  ok?: boolean;
  status?: number;
  statusText?: string;
  finalUrl?: string;
  headers?: Record<string, string>;
  bodyText?: string;
  bodyBase64?: string;
  error?: string;
}

export type BackgroundMessage =
  | { type: 'SYNC_SOURCE_RULES'; sources: Array<{ baseUrl: string }> }
  | { type: 'ENSURE_IMAGE_REFERER'; imageUrl: string; refererOrigin: string }
  | { type: 'ENSURE_API_REFERER_ORIGIN'; apiUrl: string; originUrl: string }
  | { type: 'PROXY_FETCH_IN_TAB'; payload: TabProxyFetchRequest }
  | { type: 'CHECK_UPDATES_NOW' }
  | { type: 'SET_BADGE_COUNT'; count: number }
  | { type: 'SET_UPDATE_ALARM'; intervalMinutes: number }
  | { type: 'CLEAR_CF_PROXY_TABS' }
  | { type: 'OPEN_EXTENSION_APP'; hash?: string }
  | { type: 'TEST_NOTIFICATION' }
  | { type: 'GET_NOTIFICATION_PERMISSION' }
  | { type: 'GDRIVE_SYNC_NOW'; mode?: 'merge' | 'push' | 'pull'; interactive?: boolean }
  | { type: 'GDRIVE_SET_ALARM'; enabled: boolean; intervalMinutes: number };

export interface TestNotificationResult {
  ok: boolean;
  permissionLevel?: string;
  error?: string;
}

export interface UpdateCheckSummary {
  checkedMangas: number;
  newChaptersCount: number;
  errors: Array<{
    mangaTitle: string;
    sourceId: string;
    message: string;
    isCloudflare?: boolean;
    probeUrl?: string;
  }>;
}

interface ExtensionRuntimeLike {
  runtime?: {
    id?: string;
    getURL(path: string): string;
    sendMessage(message: unknown): Promise<unknown>;
  };
  tabs?: {
    query?: (queryInfo: Record<string, unknown>) => Promise<unknown[]>;
    create(opts: { url: string; active?: boolean }): Promise<unknown>;
  };
  scripting?: {
    executeScript?: (opts: unknown) => Promise<unknown[]>;
  };
  permissions?: {
    contains(perms: { origins?: string[] }): Promise<boolean>;
    request(perms: { origins?: string[] }): Promise<boolean>;
    onAdded?: {
      addListener(cb: (perms: { origins?: string[] }) => void): void;
      removeListener(cb: (perms: { origins?: string[] }) => void): void;
    };
    onRemoved?: {
      addListener(cb: (perms: { origins?: string[] }) => void): void;
      removeListener(cb: (perms: { origins?: string[] }) => void): void;
    };
  };
  storage?: {
    local?: {
      get(keys: string | string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
    session?: {
      get(keys: string | string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
    onChanged?: {
      addListener(
        cb: (
          changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
          areaName: string,
        ) => void,
      ): void;
    };
  };
  identity?: {
    getRedirectURL(path?: string): string;
    launchWebAuthFlow(details: { url: string; interactive?: boolean }): Promise<string>;
  };
}

function getApi(): ExtensionRuntimeLike | null {
  const g = globalThis as unknown as {
    browser?: ExtensionRuntimeLike;
    chrome?: ExtensionRuntimeLike;
  };
  if (g.browser?.runtime?.id) return g.browser;
  if (g.chrome?.runtime?.id) return g.chrome;
  return null;
}

export function isExtensionContext(): boolean {
  return getApi() !== null;
}

export async function sendBackgroundMessage<T = unknown>(
  message: BackgroundMessage,
): Promise<T | undefined> {
  const api = getApi();
  if (!api?.runtime) return undefined;
  try {
    return (await api.runtime.sendMessage(message)) as T;
  } catch {
    return undefined;
  }
}

export async function checkGlobalOriginPermission(): Promise<boolean> {
  const api = getApi();
  if (!api?.permissions) return true;
  try {
    return await api.permissions.contains({ origins: ['https://*/*', 'http://*/*'] });
  } catch {
    return true;
  }
}

export function requestGlobalOriginPermission(): Promise<boolean> {
  const api = getApi();
  if (!api?.permissions) return Promise.resolve(true);
  try {
    return api.permissions
      .request({ origins: ['https://*/*', 'http://*/*'] })
      .catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

export async function checkOriginPermission(baseUrl: string): Promise<boolean> {
  const api = getApi();
  if (!api?.permissions) return true;
  try {
    const origin = new URL(baseUrl).origin;
    return await api.permissions.contains({ origins: [`${origin}/*`] });
  } catch {
    return true;
  }
}

export function requestGoogleApisOriginPermission(): Promise<boolean> {
  const api = getApi();
  if (!api?.permissions) return Promise.resolve(true);
  try {
    return api.permissions
      .request({ origins: ['https://www.googleapis.com/*', 'https://oauth2.googleapis.com/*'] })
      .catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

export function requestOriginPermission(baseUrl: string): Promise<boolean> {
  const api = getApi();
  if (!api?.permissions) return Promise.resolve(true);
  try {
    const parsed = new URL(baseUrl);
    const root = getSiteRootDomain(parsed.hostname);
    const includeSubdomains =
      root.includes('.') &&
      !/^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname) &&
      parsed.hostname !== 'localhost';
    const origins = [
      `${parsed.origin}/*`,
      ...(includeSubdomains ? [`https://*.${root}/*`, `http://*.${root}/*`] : []),
    ];
    return api.permissions.request({ origins }).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

export function requestRepositoryOriginPermission(rawUrl: string): Promise<boolean> {
  const api = getApi();
  if (!api?.permissions) return Promise.resolve(true);
  try {
    const trimmed = rawUrl.trim();
    if (!trimmed) return Promise.resolve(false);
    const origins = trimmed.includes('github.com')
      ? [
          'https://raw.githubusercontent.com/*',
          'https://api.github.com/*',
          'https://github.com/*',
        ]
      : [`${new URL(trimmed).origin}/*`];
    return api.permissions.request({ origins }).catch(() => false);
  } catch {
    return Promise.resolve(false);
  }
}

export function requestBatchOriginPermissions(rawUrls: string[]): Promise<boolean> {
  const api = getApi();
  if (!api?.permissions) return Promise.resolve(true);
  const origins = new Set<string>([
    'https://github.com/*',
    'https://api.github.com/*',
    'https://raw.githubusercontent.com/*',
  ]);
  for (const rawUrl of rawUrls) {
    try {
      const parsed = new URL(rawUrl);
      origins.add(`${parsed.origin}/*`);
      const root = getSiteRootDomain(parsed.hostname);
      if (root.includes('.') && !/^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname)) {
        origins.add(`https://*.${root}/*`);
      }
    } catch {
      // Ignore malformed origin
    }
  }
  return api.permissions.request({ origins: Array.from(origins) }).catch(() => false);
}

export interface CloudflarePopupResult {
  unlocked: boolean;
  cancelled?: boolean;
  error?: string;
  mode?: 'direct' | 'hidden_tab' | 'pinned_tab' | 'minimized' | 'external_tab';
}

export function onHostPermissionsChanged(cb: () => void): () => void {
  const perms = getApi()?.permissions;
  if (!perms) return () => {};
  const handler = () => cb();
  perms.onAdded?.addListener(handler);
  perms.onRemoved?.addListener(handler);
  return () => {
    perms.onAdded?.removeListener(handler);
    perms.onRemoved?.removeListener(handler);
  };
}

export async function requestCloudflareVerificationPopup(
  siteUrl: string,
  options?: { probeUrl?: string; autoTriggered?: boolean; strictProbe?: boolean },
): Promise<CloudflarePopupResult> {
  const api = getApi();
  if (api !== null) {
    try {
      const { openCloudflareVerificationPopup } = await import('@/src/core/extension/cfPopup');
      return await openCloudflareVerificationPopup(siteUrl, options);
    } catch {
      // Repli sur l'ouverture d'onglet si le module fenêtre est indisponible
    }
  }
  await openExternalTab(siteUrl);
  return { unlocked: false, mode: 'external_tab' };
}

export async function openExternalTab(url: string): Promise<void> {
  const api = getApi();
  if (api?.tabs) {
    await api.tabs.create({ url, active: true });
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

type InProcessTabProxyHandler = (
  request: TabProxyFetchRequest,
) => Promise<TabProxyFetchResult>;

let inProcessTabProxyHandler: InProcessTabProxyHandler | null = null;

/** Permet au worker d'arrière-plan d'exécuter le proxy onglet sans passer par runtime.sendMessage. */
export function registerInProcessTabProxyHandler(
  handler: InProcessTabProxyHandler | null,
): void {
  inProcessTabProxyHandler = handler;
}

type InProcessBadgeHandler = (count: number) => Promise<void>;
let inProcessBadgeHandler: InProcessBadgeHandler | null = null;

/** Allows the MV3 background worker to update the action badge directly without self-messaging. */
export function registerInProcessBadgeHandler(
  handler: ((count: number) => Promise<void>) | null,
): void {
  inProcessBadgeHandler = handler;
}

export async function notifyBadgeCount(count: number): Promise<void> {
  if (inProcessBadgeHandler) {
    await inProcessBadgeHandler(count);
    return;
  }
  await sendBackgroundMessage({ type: 'SET_BADGE_COUNT', count });
}

const MULTI_PART_TLDS = new Set([
  'co.uk',
  'org.uk',
  'co.jp',
  'ne.jp',
  'com.au',
  'com.br',
  'com.mx',
  'com.tr',
  'co.kr',
]);

export function getSiteRootDomain(hostname: string): string {
  const parts = hostname.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

const TAB_PROXY_TTL_MS = 30 * 60 * 1000;
const TAB_PROXY_SESSION_KEY = 'kumoyomi:tab_proxied_domains_v2';
const LEGACY_TAB_PROXY_SESSION_KEY = 'kumoyomi:tab_proxied_domains';
const LEGACY_TAB_PROXY_LOCAL_KEY = 'kumoyomi:tab_proxied_domains_persist';

// Clean up legacy permanent localStorage persistence from older versions
try {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(LEGACY_TAB_PROXY_LOCAL_KEY);
  }
  if (typeof sessionStorage !== 'undefined') {
    sessionStorage.removeItem(LEGACY_TAB_PROXY_SESSION_KEY);
  }
} catch {
  // Ignore storage errors in restricted contexts
}

function parseSessionProxyMap(raw: unknown, now = Date.now()): Map<string, number> {
  const result = new Map<string, number>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return result;
  }
  for (const [domain, expiresAt] of Object.entries(raw as Record<string, unknown>)) {
    if (
      typeof domain === 'string' &&
      domain.length > 0 &&
      typeof expiresAt === 'number' &&
      Number.isFinite(expiresAt) &&
      expiresAt > now
    ) {
      result.set(domain, expiresAt);
    }
  }
  return result;
}

function loadFromWebSessionStorage(): Map<string, number> {
  try {
    if (typeof sessionStorage === 'undefined') return new Map();
    const raw = sessionStorage.getItem(TAB_PROXY_SESSION_KEY);
    if (!raw) return new Map();
    return parseSessionProxyMap(JSON.parse(raw));
  } catch {
    return new Map();
  }
}

function writeToWebSessionStorage(domains: Map<string, number>): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (domains.size === 0) {
      sessionStorage.removeItem(TAB_PROXY_SESSION_KEY);
      return;
    }
    const obj: Record<string, number> = {};
    for (const [root, exp] of domains.entries()) {
      obj[root] = exp;
    }
    sessionStorage.setItem(TAB_PROXY_SESSION_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage errors in restricted contexts or private mode
  }
}

const tabProxiedRootDomains = loadFromWebSessionStorage();
const lastUnlockedAtByRoot = new Map<string, number>();
const cfUnlockListeners = new Set<(rootDomain: string) => void>();

let sessionHydrated = false;
let sessionHydrationInFlight = false;
let sessionStorageListenerAttached = false;
let sessionMutationVersion = 0;
let sessionWriteChain: Promise<void> = Promise.resolve();

function pruneExpiredProxyHints(now = Date.now()): boolean {
  let changed = false;
  for (const [root, exp] of tabProxiedRootDomains.entries()) {
    if (exp <= now) {
      tabProxiedRootDomains.delete(root);
      changed = true;
    }
  }
  return changed;
}

function attachSessionStorageChangeListener(): void {
  if (sessionStorageListenerAttached) return;
  const api = getApi();
  if (!api?.storage?.onChanged?.addListener) return;
  sessionStorageListenerAttached = true;
  try {
    api.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'session') return;
      const change = changes[TAB_PROXY_SESSION_KEY];
      if (!change) return;
      const incoming = parseSessionProxyMap(change.newValue);
      tabProxiedRootDomains.clear();
      for (const [root, exp] of incoming.entries()) {
        tabProxiedRootDomains.set(root, exp);
      }
      writeToWebSessionStorage(tabProxiedRootDomains);
    });
  } catch {
    sessionStorageListenerAttached = false;
  }
}

function ensureSessionProxyHintsHydrated(): void {
  attachSessionStorageChangeListener();
  if (sessionHydrated || sessionHydrationInFlight) return;
  const sessionApi = getApi()?.storage?.session;
  if (!sessionApi?.get) return;

  sessionHydrationInFlight = true;
  const startVersion = sessionMutationVersion;
  void sessionApi
    .get(TAB_PROXY_SESSION_KEY)
    .then((res) => {
      sessionHydrated = true;
      // If a local mutation occurred while reading, skip overwriting with stale snapshot
      if (sessionMutationVersion !== startVersion) return;
      const incoming = parseSessionProxyMap(res?.[TAB_PROXY_SESSION_KEY]);
      for (const [root, exp] of incoming.entries()) {
        const current = tabProxiedRootDomains.get(root) ?? 0;
        if (exp > current) {
          tabProxiedRootDomains.set(root, exp);
        }
      }
      pruneExpiredProxyHints();
      writeToWebSessionStorage(tabProxiedRootDomains);
    })
    .catch(() => {})
    .finally(() => {
      sessionHydrationInFlight = false;
    });
}

function queueSessionStoragePatch(
  patch: { kind: 'set'; root: string; expiresAt: number } | { kind: 'delete'; root: string } | { kind: 'clear' },
): void {
  const sessionApi = getApi()?.storage?.session;
  if (!sessionApi) return;

  sessionWriteChain = sessionWriteChain
    .then(async () => {
      if (patch.kind === 'clear') {
        await sessionApi.remove(TAB_PROXY_SESSION_KEY);
        return;
      }
      const res = await sessionApi.get(TAB_PROXY_SESSION_KEY);
      const current = parseSessionProxyMap(res?.[TAB_PROXY_SESSION_KEY]);
      if (patch.kind === 'set') {
        current.set(patch.root, patch.expiresAt);
      } else {
        current.delete(patch.root);
      }
      if (current.size === 0) {
        await sessionApi.remove(TAB_PROXY_SESSION_KEY);
      } else {
        const obj: Record<string, number> = {};
        for (const [k, v] of current.entries()) {
          obj[k] = v;
        }
        await sessionApi.set({ [TAB_PROXY_SESSION_KEY]: obj });
      }
    })
    .catch(() => {});
}

// Kick off non-blocking hydration on module startup when running in extension context
ensureSessionProxyHintsHydrated();

function extractSiteRootFromUrl(rawUrl: string): string | null {
  try {
    return getSiteRootDomain(new URL(rawUrl).hostname);
  } catch {
    if (rawUrl && !/\s/.test(rawUrl) && rawUrl.includes('.')) {
      return getSiteRootDomain(rawUrl);
    }
    return null;
  }
}

export function markSiteTabProxied(rawUrl: string): void {
  const root = extractSiteRootFromUrl(rawUrl);
  if (!root) return;
  const expiresAt = Date.now() + TAB_PROXY_TTL_MS;
  sessionMutationVersion += 1;
  tabProxiedRootDomains.set(root, expiresAt);
  pruneExpiredProxyHints();
  writeToWebSessionStorage(tabProxiedRootDomains);
  queueSessionStoragePatch({ kind: 'set', root, expiresAt });
}

export function clearSiteTabProxied(rawUrl: string): void {
  const root = extractSiteRootFromUrl(rawUrl);
  if (!root) return;
  sessionMutationVersion += 1;
  tabProxiedRootDomains.delete(root);
  pruneExpiredProxyHints();
  writeToWebSessionStorage(tabProxiedRootDomains);
  queueSessionStoragePatch({ kind: 'delete', root });
}

export function isSiteTabProxied(rawUrl: string): boolean {
  ensureSessionProxyHintsHydrated();
  const root = extractSiteRootFromUrl(rawUrl);
  if (!root) return false;
  const expiresAt = tabProxiedRootDomains.get(root);
  if (expiresAt === undefined) return false;
  if (expiresAt <= Date.now()) {
    tabProxiedRootDomains.delete(root);
    writeToWebSessionStorage(tabProxiedRootDomains);
    queueSessionStoragePatch({ kind: 'delete', root });
    return false;
  }
  return true;
}

export function notifyCloudflareDomainUnlocked(rawUrl: string): void {
  const root = extractSiteRootFromUrl(rawUrl);
  if (!root) return;
  lastUnlockedAtByRoot.set(root, Date.now());
  for (const listener of Array.from(cfUnlockListeners)) {
    try {
      listener(root);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getLastCloudflareUnlockTime(rawUrl: string): number {
  const root = extractSiteRootFromUrl(rawUrl);
  if (!root) return 0;
  return lastUnlockedAtByRoot.get(root) ?? 0;
}

export function onCloudflareDomainUnlocked(rawUrl: string, cb: () => void): () => void {
  const expectedRoot = extractSiteRootFromUrl(rawUrl);
  if (!expectedRoot) return () => {};
  const listener = (unlockedRoot: string) => {
    if (unlockedRoot === expectedRoot) {
      cb();
    }
  };
  cfUnlockListeners.add(listener);
  return () => {
    cfUnlockListeners.delete(listener);
  };
}

export function onAnyCloudflareDomainUnlocked(cb: (rootDomain: string) => void): () => void {
  cfUnlockListeners.add(cb);
  return () => {
    cfUnlockListeners.delete(cb);
  };
}

export function clearAllSiteTabProxyHints(): void {
  sessionMutationVersion += 1;
  tabProxiedRootDomains.clear();
  lastUnlockedAtByRoot.clear();
  writeToWebSessionStorage(tabProxiedRootDomains);
  queueSessionStoragePatch({ kind: 'clear' });
}

export async function requestTabProxyFetch(
  request: TabProxyFetchRequest,
): Promise<TabProxyFetchResult | undefined> {
  if (inProcessTabProxyHandler) {
    return inProcessTabProxyHandler(request);
  }
  const api = getApi();
  if (api?.tabs?.query && api?.scripting?.executeScript) {
    try {
      const { proxyFetchInOpenTab } = await import('@/src/core/extension/tabProxy');
      return await proxyFetchInOpenTab(request);
    } catch {
      // Repli sur sendBackgroundMessage si l'appel direct échoue
    }
  }
  if (api !== null) {
    return sendBackgroundMessage<TabProxyFetchResult>({
      type: 'PROXY_FETCH_IN_TAB',
      payload: request,
    });
  }
  return undefined;
}
