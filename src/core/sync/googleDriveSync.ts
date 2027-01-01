import { DEFAULT_APP_SETTINGS, db, getOrCreateSettings } from '@/src/core/db/db';
import { syncUnreadNewBadge } from '@/src/core/db/mangaRepository';
import { sendBackgroundMessage } from '@/src/core/extension/browserBridge';
import { runPageCacheEvictionNow } from '@/src/core/image-loader/pageCache';
import { syncAllSourceRulesToBackground } from '@/src/core/parser/repositoryService';
import {
  getValidGoogleAccessToken,
  GoogleDriveAuthError,
  invalidateStoredGoogleAccessToken,
  normalizeGoogleClientId,
  resolveEffectiveGoogleClientId,
  revokeAndClearGoogleAuth,
  signInGoogleDrive,
} from '@/src/core/sync/googleAuth';
import {
  downloadDriveSyncFile,
  findDriveSyncFile,
  uploadDriveSyncFile,
} from '@/src/core/sync/googleDriveClient';
import {
  extractSyncableSettings,
  mergeSyncPayloads,
  normalizeTombstones,
  parseSyncPayload,
} from '@/src/core/sync/syncMerge';
import { applyThemeToDocument } from '@/src/core/theme/theme';
import type {
  GoogleDriveSyncSettings,
  KumoYomiSyncPayload,
} from '@/src/core/types/manga';

export const DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES = 30;

export interface GoogleDriveSyncResult {
  ok: boolean;
  mode: 'merge' | 'push' | 'pull';
  changedLocal: boolean;
  changedRemote: boolean;
  uploadedBytes?: number;
  mangasCount: number;
  sourcesCount: number;
  chaptersCount: number;
  needsReauth?: boolean;
  error?: string;
}

let activeSyncPromise: Promise<GoogleDriveSyncResult> | null = null;
let inProcessPostApplyHook: (() => Promise<void>) | null = null;

export function registerInProcessSyncPostApplyHook(hook: () => Promise<void>): void {
  inProcessPostApplyHook = hook;
}

function readCurrentAppVersion(): string {
  try {
    const g = globalThis as unknown as {
      browser?: { runtime?: { getManifest?: () => { version?: string } } };
      chrome?: { runtime?: { getManifest?: () => { version?: string } } };
    };
    return (
      g.browser?.runtime?.getManifest?.().version ??
      g.chrome?.runtime?.getManifest?.().version ??
      '0.6.0'
    );
  } catch {
    return '0.6.0';
  }
}

function generateDeviceId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `dev_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

async function ensureDeviceId(): Promise<string> {
  const settings = await getOrCreateSettings();
  if (settings.googleDriveSync?.deviceId) {
    return settings.googleDriveSync.deviceId;
  }
  const deviceId = generateDeviceId();
  await db.settings.put({
    ...settings,
    googleDriveSync: {
      connected: false,
      autoSync: true,
      syncIntervalMinutes: DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES,
      ...settings.googleDriveSync,
      deviceId,
    },
  });
  return deviceId;
}

export async function updateGoogleDriveSyncSettings(
  patch: Partial<GoogleDriveSyncSettings>,
): Promise<GoogleDriveSyncSettings> {
  const settings = await getOrCreateSettings();
  const next: GoogleDriveSyncSettings = {
    connected: false,
    autoSync: true,
    syncIntervalMinutes: DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES,
    ...settings.googleDriveSync,
    ...patch,
  };
  await db.settings.put({
    ...settings,
    googleDriveSync: next,
  });
  return next;
}

export async function exportLocalSyncPayload(): Promise<KumoYomiSyncPayload> {
  const deviceId = await ensureDeviceId();
  const [repositories, templates, sources, mangas, mangaSources, chapters, history, settings] =
    await Promise.all([
      db.repositories.toArray(),
      db.templates.toArray(),
      db.sources.toArray(),
      db.mangas.toArray(),
      db.mangaSources.toArray(),
      db.chapters.toArray(),
      db.history.toArray(),
      getOrCreateSettings(),
    ]);

  const now = Date.now();
  return {
    schemaVersion: 2,
    syncedAt: now,
    deviceId,
    appVersion: readCurrentAppVersion(),
    repositories,
    templates,
    sources,
    mangas,
    mangaSources,
    chapters,
    history,
    settings: extractSyncableSettings(settings),
    tombstones: normalizeTombstones(settings.syncTombstones, now),
  };
}

export async function applySyncPayloadToDb(payload: KumoYomiSyncPayload): Promise<void> {
  const currentSettings = await getOrCreateSettings();

  await db.transaction(
    'rw',
    [
      db.repositories,
      db.templates,
      db.sources,
      db.mangas,
      db.mangaSources,
      db.chapters,
      db.history,
      db.settings,
    ],
    async () => {
      await Promise.all([
        db.repositories.clear(),
        db.templates.clear(),
        db.sources.clear(),
        db.mangas.clear(),
        db.mangaSources.clear(),
        db.chapters.clear(),
        db.history.clear(),
      ]);

      if (payload.repositories.length) await db.repositories.bulkPut(payload.repositories);
      if (payload.templates.length) await db.templates.bulkPut(payload.templates);
      if (payload.sources.length) await db.sources.bulkPut(payload.sources);
      if (payload.mangas.length) await db.mangas.bulkPut(payload.mangas);
      if (payload.mangaSources.length) await db.mangaSources.bulkPut(payload.mangaSources);
      if (payload.chapters.length) await db.chapters.bulkPut(payload.chapters);
      if (payload.history.length) await db.history.bulkPut(payload.history);

      await db.settings.put({
        ...DEFAULT_APP_SETTINGS,
        ...currentSettings,
        ...payload.settings,
        id: 'default',
        // Preserve device-local fields
        lastGlobalUpdateCheck: currentSettings.lastGlobalUpdateCheck,
        lastBackgroundUpdateEvent: currentSettings.lastBackgroundUpdateEvent,
        googleDriveSync: currentSettings.googleDriveSync,
        syncTombstones: normalizeTombstones(payload.tombstones),
      });
    },
  );

  if (typeof document !== 'undefined') {
    applyThemeToDocument(
      payload.settings.themeMode ?? 'midnight',
      payload.settings.accentColor ?? 'aurora',
      payload.settings.customAccentHex,
    );
  }

  if (inProcessPostApplyHook) {
    await inProcessPostApplyHook();
  } else {
    await syncAllSourceRulesToBackground();
    await sendBackgroundMessage({
      type: 'SET_UPDATE_ALARM',
      intervalMinutes: payload.settings.updateIntervalMinutes ?? 120,
    });
    await syncUnreadNewBadge();
  }
  void runPageCacheEvictionNow();
}

async function runSyncOnceWithToken(
  accessToken: string,
  mode: 'merge' | 'push' | 'pull',
  knownRemoteFileId?: string,
): Promise<{
  result: GoogleDriveSyncResult;
  remoteFileId?: string;
  remoteFileSizeBytes?: number;
  remoteModifiedAt?: number;
}> {
  const localPayload = await exportLocalSyncPayload();
  const remoteFile = await findDriveSyncFile(accessToken);
  const effectiveRemoteId = remoteFile?.id ?? knownRemoteFileId;

  if (mode === 'push') {
    const serialized = JSON.stringify(localPayload);
    const uploaded = await uploadDriveSyncFile(accessToken, serialized, effectiveRemoteId);
    return {
      result: {
        ok: true,
        mode,
        changedLocal: false,
        changedRemote: true,
        uploadedBytes: uploaded.sizeBytes ?? serialized.length,
        mangasCount: localPayload.mangas.length,
        sourcesCount: localPayload.sources.length,
        chaptersCount: localPayload.chapters.length,
      },
      remoteFileId: uploaded.id,
      remoteFileSizeBytes: uploaded.sizeBytes ?? serialized.length,
      remoteModifiedAt: uploaded.modifiedTime ? Date.parse(uploaded.modifiedTime) : Date.now(),
    };
  }

  if (mode === 'pull') {
    if (!remoteFile) {
      throw new Error('No KumoYomi sync file found on Google Drive yet.');
    }
    const rawRemote = await downloadDriveSyncFile(accessToken, remoteFile.id);
    const remotePayload = parseSyncPayload(rawRemote);
    await applySyncPayloadToDb(remotePayload);
    return {
      result: {
        ok: true,
        mode,
        changedLocal: true,
        changedRemote: false,
        mangasCount: remotePayload.mangas.length,
        sourcesCount: remotePayload.sources.length,
        chaptersCount: remotePayload.chapters.length,
      },
      remoteFileId: remoteFile.id,
      remoteFileSizeBytes: remoteFile.sizeBytes ?? rawRemote.length,
      remoteModifiedAt: remoteFile.modifiedTime ? Date.parse(remoteFile.modifiedTime) : Date.now(),
    };
  }

  // Default: 2-way merge
  if (!remoteFile) {
    const serialized = JSON.stringify(localPayload);
    const uploaded = await uploadDriveSyncFile(accessToken, serialized);
    return {
      result: {
        ok: true,
        mode,
        changedLocal: false,
        changedRemote: true,
        uploadedBytes: uploaded.sizeBytes ?? serialized.length,
        mangasCount: localPayload.mangas.length,
        sourcesCount: localPayload.sources.length,
        chaptersCount: localPayload.chapters.length,
      },
      remoteFileId: uploaded.id,
      remoteFileSizeBytes: uploaded.sizeBytes ?? serialized.length,
      remoteModifiedAt: uploaded.modifiedTime ? Date.parse(uploaded.modifiedTime) : Date.now(),
    };
  }

  const rawRemote = await downloadDriveSyncFile(accessToken, remoteFile.id);
  const remotePayload = parseSyncPayload(rawRemote);
  const { merged, changedLocal, changedRemote } = mergeSyncPayloads(localPayload, remotePayload);

  if (changedLocal) {
    await applySyncPayloadToDb(merged);
  }

  let finalFileId = remoteFile.id;
  let finalSize = remoteFile.sizeBytes ?? rawRemote.length;
  let finalModAt = remoteFile.modifiedTime ? Date.parse(remoteFile.modifiedTime) : Date.now();

  if (changedRemote) {
    const serialized = JSON.stringify(merged);
    const uploaded = await uploadDriveSyncFile(accessToken, serialized, remoteFile.id);
    finalFileId = uploaded.id;
    finalSize = uploaded.sizeBytes ?? serialized.length;
    finalModAt = uploaded.modifiedTime ? Date.parse(uploaded.modifiedTime) : Date.now();
  }

  return {
    result: {
      ok: true,
      mode,
      changedLocal,
      changedRemote,
      uploadedBytes: changedRemote ? finalSize : undefined,
      mangasCount: merged.mangas.length,
      sourcesCount: merged.sources.length,
      chaptersCount: merged.chapters.length,
    },
    remoteFileId: finalFileId,
    remoteFileSizeBytes: finalSize,
    remoteModifiedAt: finalModAt,
  };
}

export async function syncWithGoogleDrive(options?: {
  mode?: 'merge' | 'push' | 'pull';
  interactive?: boolean;
}): Promise<GoogleDriveSyncResult> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  const mode = options?.mode ?? 'merge';
  const interactive = Boolean(options?.interactive);

  const task = (async (): Promise<GoogleDriveSyncResult> => {
    const settings = await getOrCreateSettings();
    const syncCfg = settings.googleDriveSync;
    const clientId = resolveEffectiveGoogleClientId(syncCfg?.clientId);

    if (!clientId) {
      return {
        ok: false,
        mode,
        changedLocal: false,
        changedRemote: false,
        mangasCount: 0,
        sourcesCount: 0,
        chaptersCount: 0,
        error: 'Google OAuth Client ID is not configured.',
      };
    }

    await updateGoogleDriveSyncSettings({
      lastSyncStatus: 'syncing',
      lastSyncError: undefined,
    });

    const executeWithRetry = async () => {
      const tokenRes = await getValidGoogleAccessToken(clientId, {
        allowInteractive: interactive,
        loginHint: syncCfg?.accountEmail,
      });

      try {
        return {
          tokenEmail: tokenRes.email,
          ...(await runSyncOnceWithToken(tokenRes.accessToken, mode, syncCfg?.remoteFileId)),
        };
      } catch (err) {
        if (err instanceof GoogleDriveAuthError && err.code === 'needs_reauth') {
          await invalidateStoredGoogleAccessToken();
          const refreshed = await getValidGoogleAccessToken(clientId, {
            allowInteractive: interactive,
            loginHint: tokenRes.email ?? syncCfg?.accountEmail,
          });
          return {
            tokenEmail: refreshed.email,
            ...(await runSyncOnceWithToken(refreshed.accessToken, mode, syncCfg?.remoteFileId)),
          };
        }
        throw err;
      }
    };

    try {
      const outcome = await executeWithRetry();
      await updateGoogleDriveSyncSettings({
        connected: true,
        accountEmail: outcome.tokenEmail ?? syncCfg?.accountEmail,
        lastSyncAt: Date.now(),
        lastSyncStatus: 'ok',
        lastSyncError: undefined,
        remoteFileId: outcome.remoteFileId,
        remoteFileSizeBytes: outcome.remoteFileSizeBytes,
        remoteModifiedAt: outcome.remoteModifiedAt,
      });
      return outcome.result;
    } catch (err) {
      const isMissingScope = err instanceof GoogleDriveAuthError && err.code === 'missing_scope';
      const isReauth =
        isMissingScope || (err instanceof GoogleDriveAuthError && err.code === 'needs_reauth');
      if (isMissingScope) {
        await invalidateStoredGoogleAccessToken();
      }
      const message = err instanceof Error ? err.message : 'Google Drive sync failed.';
      await updateGoogleDriveSyncSettings({
        lastSyncStatus: isReauth ? 'needs_reauth' : 'error',
        lastSyncError: message,
      });
      return {
        ok: false,
        mode,
        changedLocal: false,
        changedRemote: false,
        mangasCount: 0,
        sourcesCount: 0,
        chaptersCount: 0,
        needsReauth: isReauth,
        error: message,
      };
    }
  })().finally(() => {
    activeSyncPromise = null;
  });

  activeSyncPromise = task;
  return task;
}

export async function connectGoogleDriveAccount(rawClientId?: string): Promise<{
  email?: string;
  syncResult: GoogleDriveSyncResult;
}> {
  const settings = await getOrCreateSettings();
  const effectiveClientId =
    normalizeGoogleClientId(rawClientId) ||
    resolveEffectiveGoogleClientId(settings.googleDriveSync?.clientId);

  const auth = await signInGoogleDrive(effectiveClientId, { interactive: true });

  const intervalMinutes =
    settings.googleDriveSync?.syncIntervalMinutes ?? DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES;
  const autoSync = settings.googleDriveSync?.autoSync ?? true;

  await updateGoogleDriveSyncSettings({
    connected: true,
    clientId: normalizeGoogleClientId(rawClientId) || settings.googleDriveSync?.clientId,
    accountEmail: auth.email,
    autoSync,
    syncIntervalMinutes: intervalMinutes,
    lastSyncStatus: 'idle',
    lastSyncError: undefined,
  });

  await sendBackgroundMessage({
    type: 'GDRIVE_SET_ALARM',
    enabled: autoSync,
    intervalMinutes,
  });

  const syncResult = await syncWithGoogleDrive({ mode: 'merge', interactive: false });
  return { email: auth.email, syncResult };
}

export async function disconnectGoogleDriveAccount(): Promise<void> {
  await revokeAndClearGoogleAuth();
  await updateGoogleDriveSyncSettings({
    connected: false,
    accountEmail: undefined,
    remoteFileId: undefined,
    remoteFileSizeBytes: undefined,
    remoteModifiedAt: undefined,
    lastSyncStatus: 'idle',
    lastSyncError: undefined,
  });
  await sendBackgroundMessage({
    type: 'GDRIVE_SET_ALARM',
    enabled: false,
    intervalMinutes: DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES,
  });
}
