import { browser } from 'wxt/browser';
import {
  type CloudflarePopupResult,
  clearSiteTabProxied,
  getSiteRootDomain,
  markSiteTabProxied,
  notifyCloudflareDomainUnlocked,
  openExternalTab,
  requestTabProxyFetch,
} from '@/src/core/extension/browserBridge';
import {
  ensureCrossSubdomainCorsDnrRule,
  ensureImageRefererDnrRule,
} from '@/src/core/extension/dnrRules';
import {
  isCloudflareChallengeResponse,
  looksLikeCloudflareChallengeTitle,
} from '@/src/core/parser/cloudflareDetect';

const COOLDOWN_MS = 60_000;
const POPUP_WIDTH = 520;
const POPUP_HEIGHT = 660;
const POLL_BACKOFF_MS = [1200, 2000, 3200] as const;
export const MANAGED_PROXY_TABS_KEY = 'kumoyomi_cf_proxy_tabs';

const inFlightPopups = new Map<string, Promise<CloudflarePopupResult>>();
const activePopupWindowIdByRoot = new Map<string, number>();
const cancelledUntilByDomain = new Map<string, number>();
let activePopupMutex: Promise<void> = Promise.resolve();

type TabsApiWithExtensions = typeof browser.tabs & {
  hide?: (tabIds: number | number[]) => Promise<number[]>;
};

async function loadManagedProxyTabs(): Promise<Record<string, number>> {
  try {
    const area = browser.storage?.session ?? browser.storage?.local;
    if (!area) return {};
    const res = await area.get(MANAGED_PROXY_TABS_KEY);
    const raw = res?.[MANAGED_PROXY_TABS_KEY];
    return raw && typeof raw === 'object' ? (raw as Record<string, number>) : {};
  } catch {
    return {};
  }
}

async function saveManagedProxyTabs(map: Record<string, number>): Promise<void> {
  try {
    const area = browser.storage?.session ?? browser.storage?.local;
    if (!area) return;
    await area.set({ [MANAGED_PROXY_TABS_KEY]: map });
  } catch {
    // Ignore storage write errors
  }
}

async function registerManagedProxyTab(root: string, tabId: number): Promise<void> {
  const map = await loadManagedProxyTabs();
  const prevId = map[root];
  if (prevId !== undefined && prevId !== tabId) {
    await browser.tabs.remove(prevId).catch(() => {});
  }
  map[root] = tabId;
  await saveManagedProxyTabs(map);
}

export async function pruneClosedManagedProxyTab(tabId: number): Promise<void> {
  const map = await loadManagedProxyTabs();
  const removedRoots: string[] = [];
  for (const [root, id] of Object.entries(map)) {
    if (id === tabId) {
      delete map[root];
      removedRoots.push(root);
    }
  }
  if (removedRoots.length === 0) return;
  await saveManagedProxyTabs(map);
  for (const root of removedRoots) {
    clearSiteTabProxied(`https://${root}`);
  }
}

export async function closeManagedProxyTabs(): Promise<void> {
  const map = await loadManagedProxyTabs();
  const roots = Object.keys(map);
  const ids = Object.values(map).filter((id) => typeof id === 'number');
  if (ids.length > 0) {
    await browser.tabs.remove(ids).catch(() => {});
  }
  await saveManagedProxyTabs({});
  for (const root of roots) {
    clearSiteTabProxied(`https://${root}`);
  }
}

function rootDomainOf(rawUrl: string): string {
  try {
    return getSiteRootDomain(new URL(rawUrl).hostname);
  } catch {
    return rawUrl;
  }
}

export function isVerificationPopupInCooldown(rawUrl: string): boolean {
  const root = rootDomainOf(rawUrl);
  const until = cancelledUntilByDomain.get(root);
  if (!until) return false;
  if (Date.now() >= until) {
    cancelledUntilByDomain.delete(root);
    return false;
  }
  return true;
}

/**
 * Passively inspects the popup tab (serialized into MAIN world via executeScript) to determine
 * whether the human verification challenge has completed without ever interacting with widgets.
 * Note: must remain self-contained (cannot close over imported module helpers).
 */
async function passiveChallengeCheckInTab(
  probeUrl: string,
  strictProbe = false,
): Promise<{ unlocked: boolean }> {
  if (document.readyState !== 'complete') {
    return { unlocked: false };
  }

  const trimmedTitle = (document.title ?? '').trim();
  const strictChallengeTitleRe =
    /^(?:just a moment|un instant|attention required!?|checking your browser|ddos-guard|one more step|please wait)\b/i;
  if (trimmedTitle && trimmedTitle.length <= 72 && strictChallengeTitleRe.test(trimmedTitle)) {
    return { unlocked: false };
  }

  const challengeSelector =
    '#challenge-running, #challenge-stage, #cf-challenge-running, form#challenge-form, .cf-browser-verification';
  if (document.querySelector(challengeSelector)) {
    return { unlocked: false };
  }

  const challengeTurnstile = document.querySelector<HTMLInputElement>(
    'form#challenge-form input[name="cf-turnstile-response"], #cf-turnstile input[name="cf-turnstile-response"]',
  );
  if (challengeTurnstile && !challengeTurnstile.value) {
    return { unlocked: false };
  }

  const bodyLower = (document.body?.innerText ?? '').toLowerCase();
  if (
    bodyLower.includes('enable javascript and cookies to continue') ||
    bodyLower.includes('checking if the site connection is secure') ||
    bodyLower.includes('verify you are human') ||
    bodyLower.includes('vérifiez que vous êtes humain') ||
    bodyLower.includes('vérification de la sécurité de votre connexion') ||
    bodyLower.includes('activez javascript et les cookies')
  ) {
    return { unlocked: false };
  }

  const runProbe = async (target: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const attemptFetch = async (credentials: RequestCredentials) =>
      fetch(target, {
        method: 'GET',
        credentials,
        cache: 'no-store',
        signal: controller.signal,
      });
    try {
      let res = await attemptFetch('include');
      if (!res.ok && (res.status === 403 || res.status === 500)) {
        try {
          if (new URL(target).origin !== location.origin) {
            const omitRes = await attemptFetch('omit');
            if (omitRes.ok) res = omitRes;
          }
        } catch {
          // Keep original response
        }
      }
      if (res.url && res.url.includes('/lelsec')) {
        return false;
      }
      if (res.headers.get('cf-mitigated')?.toLowerCase() === 'challenge') {
        return false;
      }
      if (res.status === 403 || res.status === 503 || res.status === 429) {
        const text = (await res.text()).toLowerCase();
        if (
          text.includes('<title>just a moment...</title>') ||
          text.includes('<title>un instant...</title>') ||
          text.includes('/cdn-cgi/challenge-platform/') ||
          text.includes('cf-browser-verification') ||
          text.includes('enable javascript and cookies to continue') ||
          text.includes('_cf_chl_opt') ||
          text.includes('id="challenge-running"') ||
          text.includes('id="challenge-stage"') ||
          text.includes('id="cf-challenge-running"') ||
          (res.status !== 429 &&
            (text.includes('challenges.cloudflare.com') ||
              text.includes('attention required! | cloudflare') ||
              text.includes('/cdn-cgi/styles/cf.errors.css')))
        ) {
          return false;
        }
      }
      return res.status < 500 && res.status !== 403 && res.status !== 429;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

  let ok = await runProbe(probeUrl);
  if (!ok && !strictProbe && location.href.startsWith('http') && location.href !== probeUrl) {
    try {
      if (new URL(probeUrl).origin !== location.origin) {
        ok = await runProbe(location.href);
      }
    } catch {
      ok = await runProbe(location.href);
    }
  }
  return { unlocked: ok };
}

async function probeDirectFetch(targetUrl: string): Promise<{ ok: boolean; status: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    let res: Response;
    try {
      res = await fetch(targetUrl, {
        method: 'GET',
        credentials: 'include',
        signal: controller.signal,
      });
    } catch {
      res = await fetch(targetUrl, {
        method: 'GET',
        credentials: 'omit',
        signal: controller.signal,
      });
    }
    if (res.url && res.url.includes('/lelsec')) {
      return { ok: false, status: 403 };
    }
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    const isBinaryImage = contentType.startsWith('image/');
    const text = isBinaryImage ? '' : await res.text();
    if (!isBinaryImage && isCloudflareChallengeResponse(res.status, res.headers, text)) {
      return { ok: false, status: res.status };
    }
    const accepted = res.status < 500 && res.status !== 403 && res.status !== 429;
    return { ok: accepted, status: res.status };
  } catch {
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

async function canExtensionFetchDirectly(
  probeUrl: string,
  fallbackSiteUrl?: string,
): Promise<boolean> {
  const first = await probeDirectFetch(probeUrl);
  if (!first.ok) {
    return false;
  }
  if (fallbackSiteUrl && fallbackSiteUrl !== probeUrl) {
    // If probeUrl returned 400/405 (POST-only endpoint) or differs from site root, also probe fallbackSiteUrl
    if (first.status === 400 || first.status === 405) {
      const fallback = await probeDirectFetch(fallbackSiteUrl);
      return fallback.ok;
    }
    const siteRes = await probeDirectFetch(fallbackSiteUrl);
    return siteRes.ok;
  }
  return true;
}

async function focusCallerContext(callerWindowId?: number, callerTabId?: number): Promise<void> {
  try {
    if (callerTabId !== undefined) {
      await browser.tabs.update(callerTabId, { active: true });
    }
    if (callerWindowId !== undefined) {
      await browser.windows.update(callerWindowId, { focused: true });
    }
  } catch {
    // Ignore if caller tab or window is no longer available
  }
}

async function ensureProbeDnrRules(
  probeTarget: string,
  siteUrl: string,
  tabOriginOverride?: string,
): Promise<void> {
  try {
    const parsedProbe = new URL(probeTarget);
    const parsedSite = new URL(siteUrl);
    await ensureImageRefererDnrRule(probeTarget, siteUrl);
    const tabOrigin = tabOriginOverride || parsedSite.origin;
    if (parsedProbe.hostname.toLowerCase() !== new URL(tabOrigin).hostname.toLowerCase() || parsedSite.pathname !== '/') {
      await ensureCrossSubdomainCorsDnrRule(parsedProbe.hostname, tabOrigin, siteUrl);
    }
  } catch {
    // Ignore invalid URLs
  }
}

async function checkAlreadyUnlockedBeforePopup(
  siteUrl: string,
  probeTarget: string,
  root: string,
): Promise<CloudflarePopupResult | null> {
  try {
    await ensureProbeDnrRules(probeTarget, siteUrl);

    // Direct-first check on both Chrome and Firefox
    const directOk = await canExtensionFetchDirectly(probeTarget, siteUrl);
    if (directOk) {
      clearSiteTabProxied(probeTarget);
      clearSiteTabProxied(siteUrl);
      cancelledUntilByDomain.delete(root);
      notifyCloudflareDomainUnlocked(siteUrl);
      return { unlocked: true, mode: 'direct' };
    }

    let fallbackOrigin: string | undefined;
    try {
      fallbackOrigin = new URL(siteUrl).origin;
    } catch {
      fallbackOrigin = undefined;
    }
    const tabCheck = await requestTabProxyFetch({
      url: probeTarget,
      method: 'GET',
      timeoutMs: 4500,
      fallbackTabOrigin: fallbackOrigin,
      refererUrl: siteUrl,
    }).catch(() => undefined);

    if (tabCheck?.foundTab && !tabCheck.error && !tabCheck.finalUrl?.includes('/lelsec')) {
      const status = tabCheck.status ?? 0;
      const headers = new Headers(tabCheck.headers ?? {});
      if (
        status > 0 &&
        status < 500 &&
        status !== 403 &&
        status !== 429 &&
        !isCloudflareChallengeResponse(status, headers, tabCheck.bodyText ?? '')
      ) {
        markSiteTabProxied(probeTarget);
        markSiteTabProxied(siteUrl);
        cancelledUntilByDomain.delete(root);
        notifyCloudflareDomainUnlocked(siteUrl);
        return { unlocked: true, mode: 'pinned_tab' };
      }
    }
  } catch {
    // Fall through to opening popup window
  }
  return null;
}

async function runPopupVerificationFlow(
  siteUrl: string,
  probeTarget: string,
  root: string,
  strictProbe = false,
): Promise<CloudflarePopupResult> {
  const preflight = await checkAlreadyUnlockedBeforePopup(siteUrl, probeTarget, root);
  if (preflight) {
    return preflight;
  }

  if (!browser.windows?.create || !browser.tabs?.query || !browser.scripting?.executeScript) {
    await openExternalTab(siteUrl);
    return { unlocked: false, mode: 'external_tab' };
  }

  // Pick caller window exclusively from normal browser windows (never popups/devtools)
  const normalWins = await browser.windows
    .getAll({ windowTypes: ['normal'] })
    .catch(() => []);
  const callerWin = normalWins.find((w) => w.focused) ?? normalWins[0] ?? null;
  const callerTabs = callerWin?.id
    ? await browser.tabs.query({ windowId: callerWin.id, active: true }).catch(() => [])
    : [];
  const callerWindowId = callerWin?.id;
  const callerTabId = callerTabs[0]?.id;

  const left =
    callerWin?.left !== undefined && callerWin?.width !== undefined
      ? Math.round(callerWin.left + (callerWin.width - POPUP_WIDTH) / 2)
      : undefined;
  const top =
    callerWin?.top !== undefined && callerWin?.height !== undefined
      ? Math.round(callerWin.top + (callerWin.height - POPUP_HEIGHT) / 2)
      : undefined;

  let popupWin: { id?: number; tabs?: Array<{ id?: number }> } | null | undefined = null;
  try {
    popupWin = await browser.windows.create({
      url: siteUrl,
      type: 'popup',
      width: POPUP_WIDTH,
      height: POPUP_HEIGHT,
      ...(left !== undefined && top !== undefined ? { left, top } : {}),
      focused: true,
    });
  } catch {
    // Bounds can be rejected on multi-monitor / scaled displays; retry letting the OS place the popup
    try {
      popupWin = await browser.windows.create({
        url: siteUrl,
        type: 'popup',
        width: POPUP_WIDTH,
        height: POPUP_HEIGHT,
        focused: true,
      });
    } catch {
      popupWin = null;
    }
  }

  const popupWinId = popupWin?.id;
  if (popupWinId === undefined) {
    await openExternalTab(siteUrl);
    return { unlocked: false, mode: 'external_tab' };
  }
  activePopupWindowIdByRoot.set(root, popupWinId);

  let popupTabId = popupWin?.tabs?.[0]?.id;
  if (popupTabId === undefined) {
    const winTabs = await browser.tabs.query({ windowId: popupWinId }).catch(() => []);
    popupTabId = winTabs[0]?.id;
  }

  return new Promise<CloudflarePopupResult>((resolve) => {
    let settled = false;
    let checking = false;
    let pollStep = 0;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      if (pollTimer !== undefined) {
        clearTimeout(pollTimer);
        pollTimer = undefined;
      }
      if (activePopupWindowIdByRoot.get(root) === popupWinId) {
        activePopupWindowIdByRoot.delete(root);
      }
      browser.windows.onRemoved.removeListener(onWindowRemoved);
      browser.tabs.onUpdated.removeListener(onTabUpdated);
    };

    const finish = (result: CloudflarePopupResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const scheduleNextPoll = () => {
      if (settled) return;
      if (pollTimer !== undefined) {
        clearTimeout(pollTimer);
      }
      const delay = POLL_BACKOFF_MS[Math.min(pollStep, POLL_BACKOFF_MS.length - 1)] ?? 3200;
      pollStep += 1;
      pollTimer = setTimeout(() => {
        pollTimer = undefined;
        void evaluatePopup().finally(() => {
          scheduleNextPoll();
        });
      }, delay);
    };

    const evaluatePopup = async () => {
      if (settled || checking) return;
      checking = true;
      try {
        if (popupTabId === undefined) {
          const winTabs = await browser.tabs.query({ windowId: popupWinId }).catch(() => []);
          popupTabId = winTabs[0]?.id;
        }
        if (popupTabId === undefined) return;

        const tab = await browser.tabs.get(popupTabId).catch(() => null);
        if (!tab || tab.status !== 'complete' || !tab.url?.startsWith('http')) return;
        if (looksLikeCloudflareChallengeTitle(tab.title)) return;

        let liveTabOrigin: string | undefined;
        let effectiveReferer = siteUrl;
        try {
          const parsedLive = new URL(tab.url);
          liveTabOrigin = parsedLive.origin;
          if (parsedLive.pathname && parsedLive.pathname !== '/') {
            effectiveReferer = parsedLive.toString();
          }
        } catch {
          liveTabOrigin = undefined;
        }
        await ensureProbeDnrRules(probeTarget, effectiveReferer, liveTabOrigin);

        let execPermDenied = false;
        const results = await browser.scripting
          .executeScript({
            target: { tabId: popupTabId },
            world: 'MAIN',
            func: passiveChallengeCheckInTab,
            args: [probeTarget, strictProbe],
          })
          .catch((execErr) => {
            const msg = execErr instanceof Error ? execErr.message : String(execErr ?? '');
            if (/missing host permission|cannot access contents|permission/i.test(msg)) {
              execPermDenied = true;
            }
            return [];
          });
        if (execPermDenied) {
          finish({ unlocked: false, error: 'missing_permission' });
          return;
        }
        const probe = results[0]?.result as { unlocked?: boolean } | undefined;
        if (!probe?.unlocked) return;

        // Allow brief settle time in case Cloudflare chains a post-verification redirect
        await new Promise((r) => setTimeout(r, 350));
        if (settled) return;

        cancelledUntilByDomain.delete(root);

        // Direct-first on BOTH Chrome and Firefox: if direct fetch now succeeds,
        // close popup completely without keeping any hidden/minimized proxy tab.
        const directOk = await canExtensionFetchDirectly(probeTarget, siteUrl);
        if (directOk) {
          clearSiteTabProxied(probeTarget);
          clearSiteTabProxied(siteUrl);
          await browser.windows.remove(popupWinId).catch(() => {});
          await focusCallerContext(callerWindowId, callerTabId);
          notifyCloudflareDomainUnlocked(siteUrl);
          finish({ unlocked: true, mode: 'direct' });
          return;
        }

        // Direct fetch still hits CF (e.g. partitioned cookies / TLS fingerprint): keep tab proxy alive
        markSiteTabProxied(probeTarget);
        markSiteTabProxied(siteUrl);

        const targetDockWindowId =
          callerWindowId !== undefined && callerWindowId !== popupWinId
            ? callerWindowId
            : (await browser.windows.getAll({ windowTypes: ['normal'] }).catch(() => [])).find(
                (w) => w.id !== popupWinId,
              )?.id;

        const tabsWithExt = browser.tabs as TabsApiWithExtensions;
        if (targetDockWindowId !== undefined && typeof tabsWithExt.hide === 'function') {
          let movedToDock = false;
          try {
            await browser.tabs.move(popupTabId, { windowId: targetDockWindowId, index: -1 });
            movedToDock = true;
            await browser.tabs.update(popupTabId, { pinned: false, active: false });
            if (callerTabId !== undefined) {
              await browser.tabs.update(callerTabId, { active: true }).catch(() => {});
            }
            const hiddenIds = await tabsWithExt.hide(popupTabId);
            if (Array.isArray(hiddenIds) && hiddenIds.includes(popupTabId)) {
              await registerManagedProxyTab(root, popupTabId);

              const remaining = await browser.tabs.query({ windowId: popupWinId }).catch(() => []);
              if (remaining.length === 0) {
                await browser.windows.remove(popupWinId).catch(() => {});
              }

              const settleDeadline = Date.now() + 300;
              while (Date.now() < settleDeadline) {
                const info = await browser.tabs.get(popupTabId).catch(() => null);
                if (!info || info.status === 'complete') break;
                await new Promise((r) => setTimeout(r, 75));
              }

              await focusCallerContext(callerWindowId ?? targetDockWindowId, callerTabId);
              notifyCloudflareDomainUnlocked(siteUrl);
              finish({ unlocked: true, mode: 'hidden_tab' });
              return;
            }
            // Hide declined or unsupported: move tab back to its own minimized popup window so it isn't left stranded in the user's tab strip
            await browser.tabs.move(popupTabId, { windowId: popupWinId, index: -1 }).catch(() => {});
          } catch {
            if (movedToDock) {
              await browser.tabs.move(popupTabId, { windowId: popupWinId, index: -1 }).catch(() => {});
            }
            // Fall through cleanly to minimize fallback below
          }
        }

        // Chrome / browsers without tabs.hide: prevent Chrome from discarding the proxy tab and minimize
        await (
          browser.tabs.update as unknown as (
            tabId: number,
            props: Record<string, unknown>,
          ) => Promise<unknown>
        )(popupTabId, { autoDiscardable: false }).catch(() => {});
        await registerManagedProxyTab(root, popupTabId);
        await browser.windows.update(popupWinId, { state: 'minimized' }).catch(() => {});
        await focusCallerContext(callerWindowId, callerTabId);
        notifyCloudflareDomainUnlocked(siteUrl);
        finish({ unlocked: true, mode: 'minimized' });
      } finally {
        checking = false;
      }
    };

    const onWindowRemoved = (removedWindowId: number) => {
      if (removedWindowId === popupWinId && !settled) {
        cancelledUntilByDomain.set(root, Date.now() + COOLDOWN_MS);
        finish({ unlocked: false, cancelled: true });
      }
    };

    const onTabUpdated = (tabId: number, changeInfo: { status?: string; title?: string }) => {
      if (tabId === popupTabId && (changeInfo.status === 'complete' || changeInfo.title)) {
        pollStep = 0;
        void evaluatePopup();
      }
    };

    browser.windows.onRemoved.addListener(onWindowRemoved);
    browser.tabs.onUpdated.addListener(onTabUpdated);
    scheduleNextPoll();
  });
}

/**
 * Ouvre une petite fenêtre navigateur dédiée pour permettre à l'utilisateur de valider
 * Cloudflare / captcha, puis la referme automatiquement dès que la session est débloquée.
 */
export async function openCloudflareVerificationPopup(
  siteUrl: string,
  options?: { probeUrl?: string; autoTriggered?: boolean; strictProbe?: boolean },
): Promise<CloudflarePopupResult> {
  const root = rootDomainOf(siteUrl);
  const existing = inFlightPopups.get(root);
  if (existing) {
    const existingWinId = activePopupWindowIdByRoot.get(root);
    if (existingWinId !== undefined && !options?.autoTriggered) {
      await browser.windows.update(existingWinId, { focused: true }).catch(() => {});
    }
    return existing;
  }

  if (options?.autoTriggered && isVerificationPopupInCooldown(siteUrl)) {
    return { unlocked: false, cancelled: true };
  }

  if (!options?.autoTriggered) {
    cancelledUntilByDomain.delete(root);
  }

  const probeTarget = options?.probeUrl || siteUrl;
  const strictProbe = Boolean(options?.strictProbe);
  const promise = (async (): Promise<CloudflarePopupResult> => {
    // Global mutex so at most 1 Cloudflare popup window opens at a time across all domains
    const prev = activePopupMutex;
    let release!: () => void;
    activePopupMutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev.catch(() => {});
    try {
      if (options?.autoTriggered && isVerificationPopupInCooldown(siteUrl)) {
        return { unlocked: false, cancelled: true };
      }
      return await runPopupVerificationFlow(siteUrl, probeTarget, root, strictProbe);
    } finally {
      release();
    }
  })().finally(() => {
    inFlightPopups.delete(root);
  });

  inFlightPopups.set(root, promise);
  return promise;
}
