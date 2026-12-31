import { browser } from 'wxt/browser';
import { db, getOrCreateSettings } from '@/src/core/db/db';
import {
  type BackgroundMessage,
  registerInProcessBadgeHandler,
  registerInProcessTabProxyHandler,
  type TestNotificationResult,
  type UpdateCheckSummary,
} from '@/src/core/extension/browserBridge';
import {
  closeManagedProxyTabs,
  pruneClosedManagedProxyTab,
} from '@/src/core/extension/cfPopup';
import {
  ensureApiRefererOriginDnrRule,
  ensureImageRefererDnrRule,
  syncSourceDnrRules,
} from '@/src/core/extension/dnrRules';
import { proxyFetchInOpenTab } from '@/src/core/extension/tabProxy';
import { translate } from '@/src/core/i18n';
import {
  DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES,
  registerInProcessSyncPostApplyHook,
  syncWithGoogleDrive,
} from '@/src/core/sync/googleDriveSync';
import { checkLibraryUpdates } from '@/src/core/updater/updateChecker';

const UPDATE_ALARM_NAME = 'kumoyomi-check-updates';
const GDRIVE_SYNC_ALARM_NAME = 'kumoyomi-gdrive-sync';
const NEW_CHAPTERS_NOTIF_ID = 'kumoyomi-new-chapters';
const TEST_NOTIF_PREFIX = 'kumoyomi-test-notif';

let activeUpdateCheckPromise: Promise<UpdateCheckSummary> | null = null;

async function openOrFocusAppTab(hash = ''): Promise<void> {
  const appUrl = browser.runtime.getURL('/app.html');
  const targetUrl = hash ? `${appUrl}${hash}` : appUrl;
  try {
    const tabs = await browser.tabs.query({});
    const existing = tabs.find((t) => t.url?.startsWith(appUrl));
    if (existing?.id !== undefined) {
      await browser.tabs.update(existing.id, {
        active: true,
        ...(hash ? { url: targetUrl } : {}),
      });
      if (existing.windowId !== undefined) {
        await browser.windows.update(existing.windowId, { focused: true });
      }
      return;
    }
  } catch {
    // Fallback to creating a new tab
  }
  await browser.tabs.create({ url: targetUrl, active: true });
}

async function updateBadgeCount(count: number): Promise<void> {
  try {
    await browser.action.setBadgeBackgroundColor({ color: '#e11d48' });
    const text = count > 999 ? '999+' : count > 0 ? String(count) : '';
    await browser.action.setBadgeText({ text });
  } catch {
    // Ignore si l'action n'est pas disponible
  }
}

async function syncBadgeFromDb(): Promise<void> {
  try {
    const totalNew = await db.chapters.filter((c) => c.isNew && !c.read).count();
    await updateBadgeCount(totalNew);
  } catch {
    // Ignore if DB not ready
  }
}

async function configureUpdateAlarm(intervalMinutes?: number, forceReset = false): Promise<void> {
  const settings = await getOrCreateSettings();
  const minutes = Math.max(15, intervalMinutes ?? settings.updateIntervalMinutes ?? 120);

  if (!forceReset && browser.alarms?.get) {
    const existing = await browser.alarms.get(UPDATE_ALARM_NAME).catch(() => undefined);
    if (existing && existing.periodInMinutes === minutes) {
      return;
    }
  }

  let delayInMinutes = minutes;
  if (settings.lastGlobalUpdateCheck) {
    const nextRunAt = settings.lastGlobalUpdateCheck + minutes * 60_000;
    const remainingMs = nextRunAt - Date.now();
    delayInMinutes =
      remainingMs <= 60_000
        ? 1
        : Math.max(1, Math.min(minutes, Math.ceil(remainingMs / 60_000)));
  }

  await browser.alarms.clear(UPDATE_ALARM_NAME);
  await browser.alarms.create(UPDATE_ALARM_NAME, { delayInMinutes, periodInMinutes: minutes });
}

async function runUpdateCheckOnce(): Promise<UpdateCheckSummary> {
  if (!activeUpdateCheckPromise) {
    activeUpdateCheckPromise = checkLibraryUpdates().finally(() => {
      activeUpdateCheckPromise = null;
    });
  }
  return activeUpdateCheckPromise;
}

async function configureGoogleSyncAlarm(
  enabled?: boolean,
  intervalMinutes?: number,
  forceReset = false,
): Promise<void> {
  const settings = await getOrCreateSettings();
  const cfg = settings.googleDriveSync;
  const shouldRun =
    enabled !== undefined
      ? Boolean(enabled && cfg?.connected)
      : Boolean(cfg?.connected && cfg?.autoSync !== false);

  if (!shouldRun) {
    await browser.alarms.clear(GDRIVE_SYNC_ALARM_NAME);
    return;
  }

  const minutes = Math.max(
    15,
    intervalMinutes ?? cfg?.syncIntervalMinutes ?? DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES,
  );
  if (!forceReset && browser.alarms?.get) {
    const existing = await browser.alarms.get(GDRIVE_SYNC_ALARM_NAME).catch(() => undefined);
    if (existing && existing.periodInMinutes === minutes) {
      return;
    }
  }
  await browser.alarms.clear(GDRIVE_SYNC_ALARM_NAME);
  await browser.alarms.create(GDRIVE_SYNC_ALARM_NAME, {
    delayInMinutes: minutes,
    periodInMinutes: minutes,
  });
}

async function syncStoredSourcesDnr(): Promise<void> {
  try {
    const sources = await db.sources.toArray();
    await syncSourceDnrRules(sources.filter((s) => s.enabled).map((s) => ({ baseUrl: s.baseUrl })));
  } catch (err) {
    console.warn('[KumoYomi Background] Unable to sync DNR rules:', err);
  }
}

export default defineBackground(() => {
  registerInProcessTabProxyHandler(proxyFetchInOpenTab);
  registerInProcessBadgeHandler(updateBadgeCount);
  registerInProcessSyncPostApplyHook(async () => {
    await syncStoredSourcesDnr();
    await configureUpdateAlarm(undefined, false);
    await syncBadgeFromDb();
  });

  browser.tabs?.onRemoved?.addListener((tabId) => {
    void pruneClosedManagedProxyTab(tabId);
  });

  browser.notifications?.onClicked?.addListener((notificationId) => {
    if (notificationId.startsWith(NEW_CHAPTERS_NOTIF_ID)) {
      void browser.notifications.clear(notificationId).catch(() => {});
      void openOrFocusAppTab('#/updates');
    } else if (notificationId.startsWith(TEST_NOTIF_PREFIX)) {
      void browser.notifications.clear(notificationId).catch(() => {});
      void openOrFocusAppTab('#/settings');
    }
  });

  browser.runtime.onInstalled.addListener((details) => {
    void (async () => {
      await syncStoredSourcesDnr();
      await configureUpdateAlarm(undefined, false);
      await configureGoogleSyncAlarm(undefined, undefined, false);
      await syncBadgeFromDb();
      if (details.reason === 'install') {
        await openOrFocusAppTab();
      }
    })();
  });

  browser.runtime.onStartup.addListener(() => {
    void (async () => {
      await closeManagedProxyTabs();
      await syncStoredSourcesDnr();
      await configureUpdateAlarm(undefined, false);
      await configureGoogleSyncAlarm(undefined, undefined, false);
      await syncBadgeFromDb();
      const settings = await getOrCreateSettings();
      if (settings.googleDriveSync?.connected && settings.googleDriveSync.autoSync !== false) {
        void syncWithGoogleDrive({ mode: 'merge', interactive: false }).catch(() => {});
      }
    })();
  });

  browser.action.onClicked.addListener(() => {
    void openOrFocusAppTab();
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === GDRIVE_SYNC_ALARM_NAME) {
      void (async () => {
        try {
          const settings = await getOrCreateSettings();
          if (settings.googleDriveSync?.connected && settings.googleDriveSync.autoSync !== false) {
            await syncWithGoogleDrive({ mode: 'merge', interactive: false });
          }
        } catch (err) {
          console.warn('[KumoYomi Background] Google Drive sync alarm failed:', err);
        }
      })();
      return;
    }
    if (alarm.name !== UPDATE_ALARM_NAME) return;
    void (async () => {
      try {
        const summary = await runUpdateCheckOnce();
        await syncBadgeFromDb();

        const cfBlockedSourceIds = Array.from(
          new Set(summary.errors.filter((e) => e.isCloudflare).map((e) => e.sourceId)),
        );
        const failedCount = summary.errors.filter((e) => !e.isCloudflare).length;

        if (summary.newChaptersCount > 0 || cfBlockedSourceIds.length > 0 || failedCount > 0) {
          const settings = await getOrCreateSettings();
          await db.settings.put({
            ...settings,
            lastBackgroundUpdateEvent: {
              timestamp: Date.now(),
              newChaptersCount: summary.newChaptersCount,
              checkedMangas: summary.checkedMangas,
              cfBlockedSourceIds,
              failedCount,
            },
          });

          if (
            summary.newChaptersCount > 0 &&
            browser.notifications?.create &&
            settings.desktopNotifications !== false
          ) {
            const locale = settings.language ?? 'en';
            const notifId = `${NEW_CHAPTERS_NOTIF_ID}-${Date.now()}`;
            await browser.notifications
              .create(notifId, {
                type: 'basic',
                iconUrl: browser.runtime.getURL('/icon/128.png'),
                title: translate(locale, 'notifications.newChaptersTitle'),
                message: translate(locale, 'notifications.newChaptersBody', {
                  count: summary.newChaptersCount,
                }),
              })
              .catch((notifErr) => {
                console.warn('[KumoYomi Background] Notification failed:', notifErr);
              });
          }
        }
      } catch (err) {
        console.warn('[KumoYomi Background] Update check failed:', err);
      }
    })();
  });

  browser.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
    const message = rawMessage as BackgroundMessage | undefined;
    if (!message || typeof message !== 'object') return false;

    (async () => {
      switch (message.type) {
        case 'SYNC_SOURCE_RULES': {
          await syncSourceDnrRules(message.sources);
          sendResponse({ ok: true });
          break;
        }
        case 'ENSURE_IMAGE_REFERER': {
          await ensureImageRefererDnrRule(message.imageUrl, message.refererOrigin);
          sendResponse({ ok: true });
          break;
        }
        case 'ENSURE_API_REFERER_ORIGIN': {
          await ensureApiRefererOriginDnrRule(message.apiUrl, message.originUrl);
          sendResponse({ ok: true });
          break;
        }
        case 'PROXY_FETCH_IN_TAB': {
          const proxyResult = await proxyFetchInOpenTab(message.payload);
          sendResponse(proxyResult);
          break;
        }
        case 'CHECK_UPDATES_NOW': {
          const summary = await runUpdateCheckOnce();
          await syncBadgeFromDb();
          sendResponse(summary);
          break;
        }
        case 'SET_BADGE_COUNT': {
          await updateBadgeCount(message.count);
          sendResponse({ ok: true });
          break;
        }
        case 'SET_UPDATE_ALARM': {
          await configureUpdateAlarm(message.intervalMinutes, true);
          sendResponse({ ok: true });
          break;
        }
        case 'CLEAR_CF_PROXY_TABS': {
          await closeManagedProxyTabs();
          sendResponse({ ok: true });
          break;
        }
        case 'TEST_NOTIFICATION': {
          if (!browser.notifications?.create) {
            const result: TestNotificationResult = {
              ok: false,
              error: 'Notifications API unavailable',
            };
            sendResponse(result);
            break;
          }
          let permissionLevel: string | undefined;
          try {
            if (typeof browser.notifications.getPermissionLevel === 'function') {
              permissionLevel = await browser.notifications.getPermissionLevel();
            }
          } catch {
            // Optional API on some browsers
          }
          if (permissionLevel === 'denied') {
            const result: TestNotificationResult = {
              ok: false,
              permissionLevel: 'denied',
            };
            sendResponse(result);
            break;
          }
          try {
            const settings = await getOrCreateSettings();
            const locale = settings.language ?? 'en';
            await browser.notifications.create(`${TEST_NOTIF_PREFIX}-${Date.now()}`, {
              type: 'basic',
              iconUrl: browser.runtime.getURL('/icon/128.png'),
              title: translate(locale, 'notifications.testTitle'),
              message: translate(locale, 'notifications.testBody'),
            });
            const result: TestNotificationResult = { ok: true, permissionLevel };
            sendResponse(result);
          } catch (err) {
            const result: TestNotificationResult = {
              ok: false,
              permissionLevel,
              error: err instanceof Error ? err.message : 'Notification error',
            };
            sendResponse(result);
          }
          break;
        }
        case 'GET_NOTIFICATION_PERMISSION': {
          let permissionLevel: string | undefined;
          try {
            if (typeof browser.notifications?.getPermissionLevel === 'function') {
              permissionLevel = await browser.notifications.getPermissionLevel();
            }
          } catch {
            // Optional API
          }
          sendResponse({ permissionLevel });
          break;
        }
        case 'GDRIVE_SYNC_NOW': {
          const syncRes = await syncWithGoogleDrive({
            mode: message.mode ?? 'merge',
            interactive: Boolean(message.interactive),
          });
          sendResponse(syncRes);
          break;
        }
        case 'GDRIVE_SET_ALARM': {
          await configureGoogleSyncAlarm(message.enabled, message.intervalMinutes, true);
          sendResponse({ ok: true });
          break;
        }
        case 'OPEN_EXTENSION_APP': {
          const safeHash =
            typeof message.hash === 'string' && message.hash.startsWith('#/') ? message.hash : '';
          await openOrFocusAppTab(safeHash);
          sendResponse({ ok: true });
          break;
        }
        default: {
          sendResponse({ ok: false });
        }
      }
    })().catch((err) => {
      console.error('[KumoYomi Background] Message handler error:', err);
      sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Error' });
    });

    return true;
  });
});
