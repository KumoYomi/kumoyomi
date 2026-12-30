import { browser } from 'wxt/browser';

const SOURCE_RULE_ID_START = 10_000;
const IMAGE_RULE_ID_START = 20_000;
const CORS_RULE_ID_START = 30_000;
const API_REFERER_RULE_ID_START = 35_000;
const MAX_IMAGE_DNR_RULES = 200;

const SESSION_IMAGE_MAP_KEY = 'kumoyomi_dnr_image_hosts';
const SESSION_CORS_MAP_KEY = 'kumoyomi_dnr_cors_pairs';
const SESSION_API_REF_MAP_KEY = 'kumoyomi_dnr_api_referers';

const ensuredImageHostCache = new Map<string, string>();
const ensuredCorsPairCache = new Map<string, string>();
const ensuredApiRefererCache = new Map<string, string>();

let dnrLockChain: Promise<unknown> = Promise.resolve();

function withDnrLock<T>(task: () => Promise<T>): Promise<T> {
  const next = dnrLockChain.then(task, task);
  dnrLockChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

type DnrRule = Parameters<
  typeof browser.declarativeNetRequest.updateSessionRules
>[0]['addRules'] extends Array<infer R> | undefined
  ? R
  : never;

interface StoredImageRuleEntry {
  id: number;
  referer: string;
  lastUsedAt?: number;
}

interface StoredApiRefEntry {
  id: number;
  origin: string;
}

function getExtensionInitiatorDomain(): string | undefined {
  try {
    const extUrl = browser.runtime.getURL('/');
    const hostname = new URL(extUrl).hostname;
    return hostname || undefined;
  } catch {
    return undefined;
  }
}

async function applySessionRules(removeRuleIds: number[], addRules: DnrRule[]): Promise<void> {
  if (!browser.declarativeNetRequest?.updateSessionRules) return;
  try {
    await browser.declarativeNetRequest.updateSessionRules({
      removeRuleIds,
      addRules,
    });
  } catch (err) {
    console.warn('[KumoYomi DNR] updateSessionRules failed, falling back to updateDynamicRules:', err);
    if (browser.declarativeNetRequest.updateDynamicRules) {
      try {
        await browser.declarativeNetRequest.updateDynamicRules({
          removeRuleIds,
          addRules,
        });
      } catch (dynErr) {
        console.warn('[KumoYomi DNR] updateDynamicRules also failed:', dynErr);
      }
    }
  }
}

async function getAllActiveRuleIds(): Promise<Set<number> | null> {
  const ids = new Set<number>();
  let fetched = false;
  try {
    const sessionRules = await browser.declarativeNetRequest?.getSessionRules?.();
    if (Array.isArray(sessionRules)) {
      fetched = true;
      for (const r of sessionRules) ids.add(r.id);
    }
  } catch {
    // Ignore
  }
  try {
    const dynRules = await browser.declarativeNetRequest?.getDynamicRules?.();
    if (Array.isArray(dynRules)) {
      fetched = true;
      for (const r of dynRules) ids.add(r.id);
    }
  } catch {
    // Ignore
  }
  return fetched ? ids : null;
}

function pruneStaleStoredEntries<T extends { id: number }>(
  map: Record<string, T>,
  activeIds: Set<number> | null,
): Record<string, T> {
  if (!activeIds) return map;
  const cleaned: Record<string, T> = {};
  for (const [k, v] of Object.entries(map)) {
    if (activeIds.has(v.id)) cleaned[k] = v;
  }
  return cleaned;
}

function normalizeRecordKeys<T>(raw: Record<string, T> | undefined): Record<string, T> {
  const out: Record<string, T> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, val] of Object.entries(raw)) {
    out[key.toLowerCase()] = val;
  }
  return out;
}

function extractSameHostImagePrefix(pathname: string): string {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length >= 2) {
    return `/${segments.slice(0, -1).join('/')}/`;
  }
  if (pathname.startsWith('/')) {
    return pathname;
  }
  return `/${pathname}`;
}

export async function syncSourceDnrRules(sources: Array<{ baseUrl: string }>): Promise<void> {
  if (!browser.declarativeNetRequest) return;

  await withDnrLock(async () => {
    const existingSession = await browser.declarativeNetRequest.getSessionRules().catch(() => []);
    const existingDynamic = await browser.declarativeNetRequest.getDynamicRules?.().catch(() => []) ?? [];
    const removeIds = Array.from(
      new Set(
        [...existingSession, ...existingDynamic]
          .filter((r) => r.id >= SOURCE_RULE_ID_START && r.id < IMAGE_RULE_ID_START)
          .map((r) => r.id),
      ),
    );

    const initiator = getExtensionInitiatorDomain();
    const uniqueOrigins = new Map<string, string>();

    for (const src of sources) {
      try {
        const parsed = new URL(src.baseUrl);
        const host = parsed.host.toLowerCase();
        if (!uniqueOrigins.has(host)) {
          uniqueOrigins.set(host, parsed.origin);
        }
      } catch {
        // Ignore invalid URL
      }
    }

    const addRules: DnrRule[] = [];
    let idx = 0;
    let hasMangaDexSource = false;

    for (const [host, origin] of uniqueOrigins.entries()) {
      if (host === 'mangadex.org' || host === 'api.mangadex.org' || host.endsWith('.mangadex.org')) {
        hasMangaDexSource = true;
      }
      addRules.push(
        {
          id: SOURCE_RULE_ID_START + idx * 2,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Referer', operation: 'set', value: `${origin}/` },
              { header: 'Origin', operation: 'remove' },
            ],
          },
          condition: {
            urlFilter: `||${host}/`,
            ...(initiator ? { initiatorDomains: [initiator] } : {}),
            requestMethods: ['get', 'head'],
            resourceTypes: ['xmlhttprequest', 'image', 'other'],
          },
        },
        {
          id: SOURCE_RULE_ID_START + idx * 2 + 1,
          priority: 1,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'Referer', operation: 'set', value: `${origin}/` },
              { header: 'Origin', operation: 'set', value: origin },
            ],
          },
          condition: {
            urlFilter: `||${host}/`,
            ...(initiator ? { initiatorDomains: [initiator] } : {}),
            excludedRequestMethods: ['get', 'head'],
            resourceTypes: ['xmlhttprequest', 'image', 'other'],
          },
        },
      );
      idx += 1;
    }

    // MangaDex's official public API policy requires third-party API clients to identify themselves
    // honestly with an app User-Agent (not a spoofed/default browser UA) on api.mangadex.org & uploads.mangadex.org.
    if (hasMangaDexSource) {
      const extVersion = browser.runtime.getManifest?.()?.version || '0.5.0';
      const apiUa = `KumoYomi/${extVersion} (+https://github.com/KumoYomi/kumoyomi)`;
      for (const mdHost of ['api.mangadex.org', 'uploads.mangadex.org']) {
        addRules.push({
          id: SOURCE_RULE_ID_START + idx * 2,
          priority: 4,
          action: {
            type: 'modifyHeaders',
            requestHeaders: [
              { header: 'User-Agent', operation: 'set', value: apiUa },
              { header: 'Origin', operation: 'remove' },
            ],
          },
          condition: {
            urlFilter: `||${mdHost}/`,
            ...(initiator ? { initiatorDomains: [initiator] } : {}),
            resourceTypes: ['xmlhttprequest', 'image', 'other'],
          },
        });
        idx += 1;
      }
    }

    await applySessionRules(removeIds, addRules);
  });
}

export async function ensureImageRefererDnrRule(
  imageUrl: string,
  refererOriginOrUrl: string,
): Promise<void> {
  if (!browser.declarativeNetRequest) return;

  let parsedImg: URL;
  let parsedRef: URL;
  try {
    parsedImg = new URL(imageUrl);
    parsedRef = new URL(refererOriginOrUrl);
  } catch {
    return;
  }

  const normalizedHost = parsedImg.host.toLowerCase();
  const refHost = parsedRef.host.toLowerCase();
  const cleanRefererOrigin = parsedRef.origin;
  const hasChapterPath = Boolean(parsedRef.pathname && parsedRef.pathname !== '/');
  const refererHeaderValue = hasChapterPath
    ? parsedRef.toString()
    : `${cleanRefererOrigin}/`;

  if (!normalizedHost) return;

  const isSameHost = normalizedHost === refHost;
  // Same-host root referer is already handled by syncSourceDnrRules; allow same-host chapter path referers.
  if (isSameHost && !hasChapterPath) {
    return;
  }

  const sameHostPrefix = isSameHost ? extractSameHostImagePrefix(parsedImg.pathname) : '/';
  const urlFilter = isSameHost
    ? `||${normalizedHost}${sameHostPrefix}`
    : `||${normalizedHost}/`;
  const ruleKey = isSameHost
    ? `${normalizedHost}${sameHostPrefix}`.toLowerCase()
    : normalizedHost;

  if (ensuredImageHostCache.get(ruleKey) === refererHeaderValue) {
    return;
  }

  await withDnrLock(async () => {
    if (ensuredImageHostCache.get(ruleKey) === refererHeaderValue) {
      return;
    }

    const storageArea = browser.storage.session ?? browser.storage.local;
    const stored = await storageArea.get(SESSION_IMAGE_MAP_KEY);
    const rawHostMap = normalizeRecordKeys(
      stored[SESSION_IMAGE_MAP_KEY] as Record<string, StoredImageRuleEntry> | undefined,
    );
    const hostMap = browser.storage.session
      ? rawHostMap
      : pruneStaleStoredEntries(rawHostMap, await getAllActiveRuleIds());

    const now = Date.now();
    const existingEntry = hostMap[ruleKey];
    if (existingEntry && existingEntry.referer === refererHeaderValue) {
      existingEntry.lastUsedAt = now;
      ensuredImageHostCache.set(ruleKey, refererHeaderValue);
      await storageArea.set({ [SESSION_IMAGE_MAP_KEY]: hostMap });
      return;
    }

    const removeIds: number[] = [];

    // Cap stored session image rules (LRU max 200) so rule IDs never collide with CORS_RULE_ID_START
    if (!existingEntry) {
      const entries = Object.entries(hostMap);
      if (entries.length >= MAX_IMAGE_DNR_RULES) {
        entries.sort((a, b) => (a[1].lastUsedAt ?? 0) - (b[1].lastUsedAt ?? 0));
        const evictCount = entries.length - MAX_IMAGE_DNR_RULES + 1;
        for (let i = 0; i < evictCount; i += 1) {
          const item = entries[i];
          if (!item) break;
          const [evictedKey, evictedVal] = item;
          delete hostMap[evictedKey];
          ensuredImageHostCache.delete(evictedKey);
          removeIds.push(evictedVal.id);
        }
      }
    }

    const usedIds = new Set(Object.values(hostMap).map((e) => e.id));
    let ruleId = existingEntry?.id ?? removeIds[0] ?? IMAGE_RULE_ID_START;
    if (!existingEntry) {
      while (usedIds.has(ruleId) && ruleId < CORS_RULE_ID_START - 1) {
        ruleId += 1;
      }
      if (usedIds.has(ruleId)) {
        ruleId = IMAGE_RULE_ID_START;
      }
    }

    if (!removeIds.includes(ruleId)) {
      removeIds.push(ruleId);
    }

    const initiator = getExtensionInitiatorDomain();
    const rule: DnrRule = {
      id: ruleId,
      priority: 2,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Referer', operation: 'set', value: refererHeaderValue },
          { header: 'Origin', operation: 'remove' },
        ],
      },
      condition: {
        urlFilter,
        ...(initiator ? { initiatorDomains: [initiator] } : {}),
        requestMethods: ['get', 'head'],
        resourceTypes: ['xmlhttprequest', 'image', 'other'],
      },
    };

    await applySessionRules(removeIds, [rule]);
    ensuredImageHostCache.set(ruleKey, refererHeaderValue);
    hostMap[ruleKey] = { id: ruleId, referer: refererHeaderValue, lastUsedAt: now };
    await storageArea.set({ [SESSION_IMAGE_MAP_KEY]: hostMap });
  });
}

export async function ensureApiRefererOriginDnrRule(
  apiUrl: string,
  originUrl: string,
): Promise<void> {
  if (!browser.declarativeNetRequest) return;

  let apiHost: string;
  let cleanOrigin: string;
  try {
    apiHost = new URL(apiUrl).host.toLowerCase();
    cleanOrigin = new URL(originUrl).origin;
  } catch {
    return;
  }

  if (!apiHost || !cleanOrigin || ensuredApiRefererCache.get(apiHost) === cleanOrigin) {
    return;
  }

  await withDnrLock(async () => {
    if (ensuredApiRefererCache.get(apiHost) === cleanOrigin) {
      return;
    }

    const storageArea = browser.storage.session ?? browser.storage.local;
    const stored = await storageArea.get(SESSION_API_REF_MAP_KEY);
    const rawHostMap = normalizeRecordKeys(
      stored[SESSION_API_REF_MAP_KEY] as Record<string, StoredApiRefEntry> | undefined,
    );
    const hostMap = browser.storage.session
      ? rawHostMap
      : pruneStaleStoredEntries(rawHostMap, await getAllActiveRuleIds());

    const existing = hostMap[apiHost];
    if (existing && existing.origin === cleanOrigin) {
      ensuredApiRefererCache.set(apiHost, cleanOrigin);
      return;
    }

    const usedIds = new Set(Object.values(hostMap).map((e) => e.id));
    let ruleId = existing?.id ?? API_REFERER_RULE_ID_START;
    if (!existing) {
      while (usedIds.has(ruleId)) ruleId += 1;
    }

    const initiator = getExtensionInitiatorDomain();
    const rule: DnrRule = {
      id: ruleId,
      priority: 3,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Referer', operation: 'set', value: `${cleanOrigin}/` },
          { header: 'Origin', operation: 'set', value: cleanOrigin },
        ],
      },
      condition: {
        urlFilter: `||${apiHost}/`,
        ...(initiator ? { initiatorDomains: [initiator] } : {}),
        excludedRequestMethods: ['get', 'head'],
        resourceTypes: ['xmlhttprequest', 'other'],
      },
    };

    await applySessionRules([ruleId], [rule]);
    ensuredApiRefererCache.set(apiHost, cleanOrigin);
    hostMap[apiHost] = { id: ruleId, origin: cleanOrigin };
    await storageArea.set({ [SESSION_API_REF_MAP_KEY]: hostMap });
  });
}

interface StoredCorsRuleEntry {
  id: number;
  referer: string;
}

/**
 * Injecte Access-Control-Allow-Origin (et éventuellement un Referer complet de chapitre)
 * pour les requêtes fetch déclenchées depuis un onglet déjà ouvert et débloqué du site.
 */
export async function ensureCrossSubdomainCorsDnrRule(
  targetHost: string,
  tabOrigin: string,
  refererUrl?: string,
): Promise<void> {
  if (!browser.declarativeNetRequest) return;

  let cleanTabOrigin: string;
  let tabHost: string;
  try {
    const u = new URL(tabOrigin);
    cleanTabOrigin = u.origin;
    tabHost = u.hostname.toLowerCase();
  } catch {
    return;
  }

  let refererHeaderValue = '';
  let hasChapterPath = false;
  if (refererUrl) {
    try {
      const parsedRef = new URL(refererUrl);
      hasChapterPath = Boolean(parsedRef.pathname && parsedRef.pathname !== '/');
      refererHeaderValue = hasChapterPath ? parsedRef.toString() : `${parsedRef.origin}/`;
    } catch {
      refererHeaderValue = '';
    }
  }

  const cleanTargetHost = targetHost.toLowerCase();
  if (!cleanTargetHost || !tabHost) {
    return;
  }

  const isCrossOrigin = cleanTargetHost !== tabHost;
  if (!isCrossOrigin && !hasChapterPath) {
    return;
  }

  const pairKey = `${cleanTargetHost}::${cleanTabOrigin}`.toLowerCase();
  if (ensuredCorsPairCache.get(pairKey) === refererHeaderValue) {
    return;
  }

  await withDnrLock(async () => {
    if (ensuredCorsPairCache.get(pairKey) === refererHeaderValue) {
      return;
    }

    const storageArea = browser.storage.session ?? browser.storage.local;
    const stored = await storageArea.get(SESSION_CORS_MAP_KEY);
    const rawMap = normalizeRecordKeys(
      stored[SESSION_CORS_MAP_KEY] as Record<string, number | StoredCorsRuleEntry> | undefined,
    );

    const parsedPairMap: Record<string, StoredCorsRuleEntry> = {};
    for (const [k, v] of Object.entries(rawMap)) {
      parsedPairMap[k] = typeof v === 'number' ? { id: v, referer: '' } : v;
    }
    const pairMap = browser.storage.session
      ? parsedPairMap
      : pruneStaleStoredEntries(parsedPairMap, await getAllActiveRuleIds());

    const existing = pairMap[pairKey];
    if (existing && existing.referer === refererHeaderValue) {
      ensuredCorsPairCache.set(pairKey, refererHeaderValue);
      return;
    }

    const usedIds = new Set(Object.values(pairMap).map((e) => e.id));
    let ruleId = existing?.id ?? CORS_RULE_ID_START;
    if (!existing) {
      while (usedIds.has(ruleId) && ruleId < API_REFERER_RULE_ID_START - 1) {
        ruleId += 1;
      }
    }

    const action: NonNullable<DnrRule['action']> = {
      type: 'modifyHeaders',
      ...(refererHeaderValue
        ? {
            requestHeaders: [{ header: 'Referer', operation: 'set', value: refererHeaderValue }],
          }
        : {}),
      ...(isCrossOrigin
        ? {
            responseHeaders: [
              { header: 'Access-Control-Allow-Origin', operation: 'set', value: cleanTabOrigin },
              { header: 'Access-Control-Allow-Credentials', operation: 'set', value: 'true' },
              { header: 'Cross-Origin-Resource-Policy', operation: 'remove' },
            ],
          }
        : {}),
    };

    const rule: DnrRule = {
      id: ruleId,
      priority: 3,
      action,
      condition: {
        urlFilter: `||${cleanTargetHost}/`,
        initiatorDomains: [tabHost],
        resourceTypes: ['xmlhttprequest', 'image', 'other'],
      },
    };

    await applySessionRules([ruleId], [rule]);
    ensuredCorsPairCache.set(pairKey, refererHeaderValue);
    pairMap[pairKey] = { id: ruleId, referer: refererHeaderValue };
    await storageArea.set({ [SESSION_CORS_MAP_KEY]: pairMap });
  });
}
