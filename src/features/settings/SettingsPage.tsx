import { useLiveQuery } from 'dexie-react-hooks';
import {
  BellRing,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudDownload,
  CloudUpload,
  Copy,
  Download,
  Globe,
  HardDrive,
  Loader2,
  LogOut,
  Palette,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { type ChangeEvent, useEffect, useState } from 'react';
import { PortableExchange } from './PortableExchange';
import { CustomSelect } from '@/src/components/CustomSelect';
import { PreloadControl } from '@/src/components/PreloadControl';
import { ToggleSwitch } from '@/src/components/ToggleSwitch';
import {
  type BackupPreviewSummary,
  exportBackupPayload,
  importBackupJson,
  inspectBackupJson,
  triggerJsonDownload,
} from '@/src/core/db/backup';
import { DEFAULT_APP_SETTINGS, db, getOrCreateSettings } from '@/src/core/db/db';
import { syncUnreadNewBadge } from '@/src/core/db/mangaRepository';
import {
  isExtensionContext,
  requestGoogleApisOriginPermission,
  sendBackgroundMessage,
  type TestNotificationResult,
} from '@/src/core/extension/browserBridge';
import { LOCALE_OPTIONS, useTranslation } from '@/src/core/i18n';
import {
  clearCoverBlobCache,
  clearPageBlobCache,
  getCoverCacheStats,
  getPageCacheStats,
} from '@/src/core/image-loader/blobImageLoader';
import { runPageCacheEvictionNow } from '@/src/core/image-loader/pageCache';
import { clearAllOfflineChapters, formatBytes } from '@/src/core/offline/offlineCache';
import { clearTabProxyCache } from '@/src/core/parser/httpClient';
import { syncAllSourceRulesToBackground } from '@/src/core/parser/repositoryService';
import {
  DEFAULT_GOOGLE_DRIVE_CLIENT_ID,
  GoogleDriveAuthError,
  getGoogleOAuthRedirectUri,
  resolveEffectiveGoogleClientId,
} from '@/src/core/sync/googleAuth';
import {
  DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES,
  connectGoogleDriveAccount,
  disconnectGoogleDriveAccount,
  syncWithGoogleDrive,
  updateGoogleDriveSyncSettings,
} from '@/src/core/sync/googleDriveSync';
import { scheduleDebouncedCloudSync } from '@/src/core/sync/syncTriggers';
import {
  ACCENT_PRESETS,
  CUSTOM_ACCENT_SWATCHES,
  THEME_MODES,
  applyThemeToDocument,
  normalizeHexColor,
} from '@/src/core/theme/theme';
import type {
  AccentPreset,
  AppLocale,
  AppSettings,
  LibraryStatus,
  PageFitMode,
  ReaderMode,
  ReadingDirection,
  ThemeMode,
} from '@/src/core/types/manga';

const ALL_LIBRARY_STATUSES: LibraryStatus[] = [
  'reading',
  'plan_to_read',
  'on_hold',
  'completed',
  'dropped',
];

const DEVICE_LOCAL_SETTING_KEYS = new Set<keyof AppSettings>([
  'id',
  'lastGlobalUpdateCheck',
  'lastBackgroundUpdateEvent',
  'googleDriveSync',
  'syncTombstones',
]);

export function SettingsPage() {
  const { locale, t, formatDate, formatTime, setLocale } = useTranslation();
  const settings = useLiveQuery(
    async () => {
      const row = await db.settings.get('default');
      return row ? { ...DEFAULT_APP_SETTINGS, ...row } : DEFAULT_APP_SETTINGS;
    },
    [],
    null,
  );
  const mangasCount = useLiveQuery(() => db.mangas.filter((m) => m.favorite).count(), [], 0) ?? 0;
  const sourcesCount = useLiveQuery(() => db.sources.count(), [], 0) ?? 0;
  const coverCacheStats =
    useLiveQuery(() => getCoverCacheStats(), [], { count: 0, totalBytes: 0 }) ?? {
      count: 0,
      totalBytes: 0,
    };
  const coverCacheCount = coverCacheStats.count;
  const pageCacheStats =
    useLiveQuery(() => getPageCacheStats(), [], { count: 0, totalBytes: 0 }) ?? {
      count: 0,
      totalBytes: 0,
    };
  const offlineChapters = useLiveQuery(() => db.offlineChapters.toArray(), [], []) ?? [];

  const offlineBytes = offlineChapters.reduce((sum, ch) => sum + ch.totalBytes, 0);
  const [storageEstimate, setStorageEstimate] = useState<{ usage: number; quota: number } | null>(
    null,
  );
  const [testingNotif, setTestingNotif] = useState(false);
  const [notifPermLevel, setNotifPermLevel] = useState<string | null>(null);
  const [customHexDraft, setCustomHexDraft] = useState('#6366f1');
  const [pendingBackup, setPendingBackup] = useState<{
    rawJson: string;
    preview: BackupPreviewSummary;
  } | null>(null);
  const [gdriveClientIdDraft, setGdriveClientIdDraft] = useState('');
  const [gdriveBusy, setGdriveBusy] = useState(false);
  const [gdriveCustomOAuthOpen, setGdriveCustomOAuthOpen] = useState(
    () => !DEFAULT_GOOGLE_DRIVE_CLIENT_ID,
  );
  const [gdriveGuideOpen, setGdriveGuideOpen] = useState(false);
  const [gdriveAdvancedOpen, setGdriveAdvancedOpen] = useState(false);
  const [pendingGdriveForceMode, setPendingGdriveForceMode] = useState<'push' | 'pull' | null>(
    null,
  );
  const [copiedRedirectUri, setCopiedRedirectUri] = useState(false);
  const [gdriveFeedback, setGdriveFeedback] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (settings?.customAccentHex) {
      setCustomHexDraft(settings.customAccentHex);
    }
  }, [settings?.customAccentHex]);

  useEffect(() => {
    setGdriveClientIdDraft(settings?.googleDriveSync?.clientId ?? '');
  }, [settings?.googleDriveSync?.clientId]);

  useEffect(() => {
    if (!isExtensionContext()) return;
    void sendBackgroundMessage<{ permissionLevel?: string }>({
      type: 'GET_NOTIFICATION_PERMISSION',
    }).then((res) => {
      if (res?.permissionLevel) setNotifPermLevel(res.permissionLevel);
    });
  }, []);

  useEffect(() => {
    if (!navigator.storage?.estimate) return;
    void navigator.storage
      .estimate()
      .then((est) => {
        if (est.usage !== undefined && est.quota !== undefined) {
          setStorageEstimate({ usage: est.usage, quota: est.quota });
        }
      })
      .catch(() => {});
  }, [coverCacheCount, offlineChapters.length, pageCacheStats.count]);

  const [statusMessage, setStatusMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null,
  );

  async function updateSettings(patch: Partial<AppSettings>) {
    const current = await getOrCreateSettings();
    const next = { ...current, ...patch };
    if (
      patch.themeMode !== undefined ||
      patch.accentColor !== undefined ||
      patch.customAccentHex !== undefined
    ) {
      applyThemeToDocument(
        next.themeMode ?? 'midnight',
        next.accentColor ?? 'aurora',
        next.customAccentHex,
      );
    }
    await db.settings.put(next);
    if (patch.pageCacheMaxMb !== undefined || patch.pageCacheTtlDays !== undefined) {
      void runPageCacheEvictionNow();
    }
    if (patch.updateIntervalMinutes !== undefined) {
      await sendBackgroundMessage({
        type: 'SET_UPDATE_ALARM',
        intervalMinutes: patch.updateIntervalMinutes,
      });
    }
    if (
      Object.keys(patch).some(
        (key) => !DEVICE_LOCAL_SETTING_KEYS.has(key as keyof AppSettings),
      )
    ) {
      scheduleDebouncedCloudSync();
    }
  }

  async function handleExportBackup() {
    const payload = await exportBackupPayload();
    const dateSlug = new Date().toISOString().slice(0, 10);
    triggerJsonDownload(`kumoyomi-backup-${dateSlug}.json`, payload);
    setStatusMessage({
      kind: 'ok',
      text: t('settings.backupExported', {
        mangas: payload.mangas.length,
        sources: payload.sources.length,
      }),
    });
  }

  async function handleImportBackup(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const preview = inspectBackupJson(text);
      setPendingBackup({ rawJson: text, preview });
      setStatusMessage(null);
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : t('settings.backupError'),
      });
    }
  }

  async function confirmImportBackup(mode: 'replace' | 'merge') {
    if (!pendingBackup) return;
    const rawJson = pendingBackup.rawJson;
    setPendingBackup(null);
    try {
      const summary = await importBackupJson(rawJson, { mode });
      const nextSettings = await getOrCreateSettings();
      applyThemeToDocument(
        nextSettings.themeMode ?? 'midnight',
        nextSettings.accentColor ?? 'aurora',
        nextSettings.customAccentHex,
      );
      await syncAllSourceRulesToBackground();
      await sendBackgroundMessage({
        type: 'SET_UPDATE_ALARM',
        intervalMinutes: nextSettings.updateIntervalMinutes ?? 120,
      });
      await syncUnreadNewBadge();
      void runPageCacheEvictionNow();
      setStatusMessage({
        kind: 'ok',
        text: t(mode === 'merge' ? 'settings.backupMerged' : 'settings.backupRestored', {
          mangas: summary.mangasCount,
          sources: summary.sourcesCount,
          chapters: summary.chaptersCount,
        }),
      });
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : t('settings.backupError'),
      });
    }
  }

  async function handleClearCoverCache() {
    await clearCoverBlobCache();
    setStatusMessage({
      kind: 'ok',
      text: t('settings.coversCleared'),
    });
  }

  async function handleClearPageCache() {
    await clearPageBlobCache();
    setStatusMessage({
      kind: 'ok',
      text: t('settings.pageCacheCleared'),
    });
  }

  async function handleTestNotification() {
    if (!isExtensionContext()) {
      setStatusMessage({
        kind: 'error',
        text: t('settings.testNotificationUnsupported'),
      });
      return;
    }
    setTestingNotif(true);
    try {
      const res = await sendBackgroundMessage<TestNotificationResult>({
        type: 'TEST_NOTIFICATION',
      });
      if (res?.permissionLevel === 'denied') {
        setStatusMessage({
          kind: 'error',
          text: t('settings.testNotificationDenied'),
        });
      } else if (res?.ok) {
        setStatusMessage({
          kind: 'ok',
          text: t('settings.testNotificationOk'),
        });
      } else {
        setStatusMessage({
          kind: 'error',
          text: t('settings.testNotificationError', { error: res?.error ?? 'Unknown error' }),
        });
      }
    } finally {
      setTestingNotif(false);
    }
  }

  async function handleClearOfflineCache() {
    await clearAllOfflineChapters();
    setStatusMessage({
      kind: 'ok',
      text: t('settings.offlineCleared'),
    });
  }

  function handleResetCloudflareCache() {
    clearTabProxyCache();
    void sendBackgroundMessage({ type: 'CLEAR_CF_PROXY_TABS' });
    setStatusMessage({
      kind: 'ok',
      text: t('settings.cfResetDone'),
    });
  }

  const currentSettings = settings ?? DEFAULT_APP_SETTINGS;
  const gdriveCfg = currentSettings.googleDriveSync;
  const isGdriveConnected = Boolean(gdriveCfg?.connected);
  const isGdriveSyncing = gdriveBusy || gdriveCfg?.lastSyncStatus === 'syncing';
  const isGdriveNeedsReauth = isGdriveConnected && gdriveCfg?.lastSyncStatus === 'needs_reauth';
  const isGdriveError = isGdriveConnected && gdriveCfg?.lastSyncStatus === 'error';

  const inExtension = isExtensionContext();
  const redirectUri = inExtension ? getGoogleOAuthRedirectUri() : '';
  const customClientId = gdriveClientIdDraft.trim();
  const effectiveGdriveClientId = resolveEffectiveGoogleClientId(customClientId);
  const hasCustomClientId = Boolean(gdriveCfg?.clientId?.trim());

  async function handleCopyRedirectUri() {
    if (!redirectUri) return;
    try {
      await navigator.clipboard.writeText(redirectUri);
      setCopiedRedirectUri(true);
      setTimeout(() => setCopiedRedirectUri(false), 2000);
    } catch {
      // Ignore clipboard errors in restricted contexts
    }
  }

  async function handlePersistGdriveClientId(rawValue: string) {
    const trimmed = rawValue.trim();
    const existing = currentSettings.googleDriveSync?.clientId ?? '';
    if (trimmed === existing) return;
    await updateGoogleDriveSyncSettings({ clientId: trimmed || undefined });
  }

  async function handleConnectGoogleDrive(permPromise: Promise<boolean>) {
    if (!effectiveGdriveClientId) {
      setGdriveFeedback({ kind: 'error', text: t('sync.errorMissingClientId') });
      setGdriveCustomOAuthOpen(true);
      return;
    }
    setGdriveBusy(true);
    setGdriveFeedback(null);
    setPendingGdriveForceMode(null);
    try {
      const granted = await permPromise;
      if (!granted) {
        setGdriveFeedback({ kind: 'error', text: t('sync.errorPermissionDenied') });
        return;
      }
      await updateGoogleDriveSyncSettings({ clientId: customClientId || undefined });
      const { syncResult } = await connectGoogleDriveAccount(effectiveGdriveClientId);
      if (syncResult.ok) {
        setGdriveFeedback({
          kind: 'ok',
          text: t('sync.connectedAndSynced', {
            mangas: syncResult.mangasCount,
            sources: syncResult.sourcesCount,
          }),
        });
      } else {
        setGdriveFeedback({
          kind: 'error',
          text: syncResult.error ?? t('sync.syncFailed'),
        });
      }
    } catch (err) {
      if (err instanceof GoogleDriveAuthError && err.code === 'cancelled') {
        setGdriveFeedback({ kind: 'error', text: t('sync.errorCancelled') });
      } else if (err instanceof GoogleDriveAuthError && err.code === 'missing_scope') {
        setGdriveFeedback({ kind: 'error', text: t('sync.errorMissingScope') });
      } else if (err instanceof GoogleDriveAuthError && err.code === 'identity_unavailable') {
        setGdriveFeedback({ kind: 'error', text: t('sync.errorExtensionOnly') });
      } else {
        setGdriveFeedback({
          kind: 'error',
          text: err instanceof Error ? err.message : t('sync.syncFailed'),
        });
      }
    } finally {
      setGdriveBusy(false);
    }
  }

  async function handleSyncGoogleDrive(
    mode: 'merge' | 'push' | 'pull',
    permPromise: Promise<boolean>,
  ) {
    setPendingGdriveForceMode(null);
    setGdriveBusy(true);
    setGdriveFeedback(null);
    try {
      const granted = await permPromise;
      if (!granted) {
        setGdriveFeedback({ kind: 'error', text: t('sync.errorPermissionDenied') });
        return;
      }
      const res = await syncWithGoogleDrive({ mode, interactive: false });
      if (!res.ok) {
        setGdriveFeedback({
          kind: 'error',
          text: res.error ?? t('sync.syncFailed'),
        });
        return;
      }
      if (mode === 'push') {
        setGdriveFeedback({
          kind: 'ok',
          text: t('sync.pushSuccess', {
            mangas: res.mangasCount,
            sources: res.sourcesCount,
          }),
        });
      } else if (mode === 'pull') {
        setGdriveFeedback({
          kind: 'ok',
          text: t('sync.pullSuccess', {
            mangas: res.mangasCount,
            sources: res.sourcesCount,
          }),
        });
      } else if (!res.changedLocal && !res.changedRemote) {
        setGdriveFeedback({
          kind: 'ok',
          text: t('sync.syncSuccessUpToDate'),
        });
      } else {
        setGdriveFeedback({
          kind: 'ok',
          text: t('sync.syncSuccessMerged', {
            mangas: res.mangasCount,
            sources: res.sourcesCount,
            chapters: res.chaptersCount,
          }),
        });
      }
    } catch (err) {
      setGdriveFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : t('sync.syncFailed'),
      });
    } finally {
      setGdriveBusy(false);
    }
  }

  async function handleDisconnectGoogleDrive() {
    setPendingGdriveForceMode(null);
    setGdriveBusy(true);
    setGdriveFeedback(null);
    try {
      await disconnectGoogleDriveAccount();
      setGdriveFeedback({ kind: 'ok', text: t('sync.disconnectedOk') });
    } finally {
      setGdriveBusy(false);
    }
  }

  async function handleToggleGdriveAutoSync(enabled: boolean) {
    const intervalMinutes =
      currentSettings.googleDriveSync?.syncIntervalMinutes ?? DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES;
    await updateGoogleDriveSyncSettings({ autoSync: enabled });
    await sendBackgroundMessage({
      type: 'GDRIVE_SET_ALARM',
      enabled: Boolean(currentSettings.googleDriveSync?.connected && enabled),
      intervalMinutes,
    });
  }

  async function handleChangeGdriveInterval(intervalMinutes: number) {
    const autoSync = currentSettings.googleDriveSync?.autoSync ?? true;
    await updateGoogleDriveSyncSettings({ syncIntervalMinutes: intervalMinutes });
    await sendBackgroundMessage({
      type: 'GDRIVE_SET_ALARM',
      enabled: Boolean(currentSettings.googleDriveSync?.connected && autoSync),
      intervalMinutes,
    });
  }

  const activeThemeMode: ThemeMode = currentSettings.themeMode ?? 'midnight';
  const activeAccent: AccentPreset = currentSettings.accentColor ?? 'aurora';
  const activeCustomHex = normalizeHexColor(currentSettings.customAccentHex) ?? '#6366f1';
  const activeUpdateStatuses: LibraryStatus[] =
    currentSettings.updateCheckStatuses && currentSettings.updateCheckStatuses.length > 0
      ? currentSettings.updateCheckStatuses
      : ['reading', 'plan_to_read', 'on_hold'];

  const toggleUpdateStatus = (status: LibraryStatus) => {
    const has = activeUpdateStatuses.includes(status);
    if (has && activeUpdateStatuses.length === 1) return;
    const next = has
      ? activeUpdateStatuses.filter((s) => s !== status)
      : [...activeUpdateStatuses, status];
    void updateSettings({ updateCheckStatuses: next });
  };

  const applyCustomHex = (raw: string) => {
    setCustomHexDraft(raw);
    const normalized = normalizeHexColor(raw);
    if (normalized) {
      void updateSettings({ accentColor: 'custom', customAccentHex: normalized });
    }
  };

  return (
    <div className="max-w-3xl space-y-5">
      <header>
        <h1 className="ky-heading text-2xl font-semibold tracking-tight">{t('settings.title')}</h1>
        <p className="ky-muted mt-1 text-sm">{t('settings.subtitle')}</p>
      </header>

      {statusMessage && (
        <div
          className={`rounded-2xl border px-4 py-3 text-sm ${
            statusMessage.kind === 'ok' ? 'ky-status-success' : 'ky-status-danger'
          }`}
        >
          {statusMessage.text}
        </div>
      )}

      {/* Langue de l'interface */}
      <section className="ky-surface space-y-3 rounded-2xl border p-4 sm:p-5">
        <h2 className="ky-heading flex items-center gap-2 text-sm font-semibold">
          <Globe className="ky-muted h-4 w-4 stroke-[1.75]" />
          {t('settings.languageSection')}
        </h2>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {LOCALE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                void setLocale(opt.value as AppLocale).then(() => {
                  scheduleDebouncedCloudSync();
                });
              }}
              className={`rounded-full px-3.5 py-2 text-xs font-semibold transition-all duration-200 ${
                locale === opt.value ? 'ky-chip-active' : 'ky-btn-secondary'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </section>

      {/* Apparence & Palettes de couleurs */}
      <section className="ky-surface space-y-4 rounded-2xl border p-4 sm:p-5">
        <h2 className="ky-heading flex items-center gap-2 text-sm font-semibold">
          <Palette className="ky-muted h-4 w-4 stroke-[1.75]" />
          {t('theme.sectionTitle')}
        </h2>

        <div className="space-y-2">
          <p className="ky-muted text-xs font-medium">{t('theme.surfaceLabel')}</p>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {THEME_MODES.map((mode) => {
              const selected = activeThemeMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => void updateSettings({ themeMode: mode.id })}
                  className={`flex items-center gap-2.5 rounded-full px-3 py-2 text-left text-xs font-semibold transition-all duration-200 ${
                    selected ? 'ky-chip-active' : 'ky-btn-secondary'
                  }`}
                >
                  <span
                    style={{ backgroundColor: mode.swatchBg }}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full ring-1 ring-white/15"
                  >
                    <span
                      style={{ backgroundColor: mode.swatchCard }}
                      className="h-3 w-3 rounded-full"
                    />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t(mode.labelKey)}</span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2.5">
          <p className="ky-muted text-xs font-medium">{t('theme.accentLabel')}</p>
          <div className="flex flex-wrap gap-2">
            {ACCENT_PRESETS.map((preset) => {
              const selected = activeAccent === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => void updateSettings({ accentColor: preset.id })}
                  className={`flex items-center gap-2 rounded-full px-3 py-2 text-xs font-semibold transition-all duration-200 ${
                    selected ? 'ky-chip-active' : 'ky-btn-secondary'
                  }`}
                >
                  <span
                    style={{ backgroundColor: preset.primary }}
                    className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-black/15"
                  />
                  <span className="truncate">{t(preset.labelKey)}</span>
                </button>
              );
            })}
            <button
              type="button"
              data-accent-custom-btn="true"
              onClick={() =>
                void updateSettings({ accentColor: 'custom', customAccentHex: activeCustomHex })
              }
              className={`flex items-center gap-2 rounded-full px-3 py-2 text-xs font-semibold transition-all duration-200 ${
                activeAccent === 'custom' ? 'ky-chip-active' : 'ky-btn-secondary'
              }`}
            >
              <span
                style={{ backgroundColor: activeCustomHex }}
                className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-black/15"
              />
              <span className="truncate">{t('theme.accentCustom')}</span>
            </button>
          </div>

          <div className="ky-surface-2 flex flex-wrap items-center gap-3 rounded-2xl border p-3">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="color"
                data-custom-accent-picker="true"
                aria-label={t('theme.accentCustomPicker')}
                value={activeCustomHex}
                onChange={(e) => applyCustomHex(e.target.value)}
                className="h-8 w-10 cursor-pointer rounded-lg border border-[var(--ky-border-strong)] bg-transparent p-0.5"
              />
              <span className="ky-muted">{t('theme.accentCustomPicker')}</span>
            </label>

            <input
              type="text"
              data-custom-accent-hex="true"
              value={customHexDraft}
              onChange={(e) => applyCustomHex(e.target.value)}
              placeholder="#6366f1"
              maxLength={7}
              aria-label="Hex accent color"
              className="ky-input h-8 w-24 rounded-full px-3 font-mono text-xs uppercase"
            />

            <div className="flex flex-wrap items-center gap-1.5">
              {CUSTOM_ACCENT_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  title={swatch}
                  aria-label={swatch}
                  onClick={() => applyCustomHex(swatch)}
                  style={{ backgroundColor: swatch }}
                  className={`h-5 w-5 rounded-full transition-transform hover:scale-110 ${
                    activeAccent === 'custom' && activeCustomHex === swatch
                      ? 'ring-2 ring-[var(--ky-text-heading)] ring-offset-2 ring-offset-[var(--ky-surface-2)]'
                      : 'ring-1 ring-black/20'
                  }`}
                />
              ))}
            </div>

            <span className="ky-btn-primary ml-auto inline-flex items-center rounded-full px-3 py-1 text-[11px] font-semibold">
              {t('theme.accentPreview')}
            </span>
          </div>
        </div>
      </section>

      {/* Lecteur par défaut */}
      <section className="ky-surface space-y-4 rounded-2xl border p-4 sm:p-5">
        <h2 className="ky-heading text-sm font-semibold">{t('settings.readerSection')}</h2>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5 text-xs">
            <span className="ky-muted block">{t('settings.readerMode')}</span>
            <CustomSelect
              ariaLabel={t('settings.readerMode')}
              className="w-full"
              value={currentSettings.readerMode}
              options={[
                { value: 'webtoon', label: t('settings.modeWebtoon') },
                { value: 'single', label: t('settings.modeSingle') },
                { value: 'double', label: t('settings.modeDouble') },
              ]}
              onChange={(val) => void updateSettings({ readerMode: val as ReaderMode })}
            />
          </div>

          <div className="space-y-1.5 text-xs">
            <span className="ky-muted block">{t('settings.readingDirection')}</span>
            <CustomSelect
              ariaLabel={t('settings.readingDirection')}
              className="w-full"
              value={currentSettings.readingDirection}
              options={[
                { value: 'ltr', label: t('settings.dirLtr') },
                { value: 'rtl', label: t('settings.dirRtl') },
              ]}
              onChange={(val) =>
                void updateSettings({ readingDirection: val as ReadingDirection })
              }
            />
          </div>

          <div className="space-y-1.5 text-xs">
            <span className="ky-muted block">{t('settings.fitMode')}</span>
            <CustomSelect
              ariaLabel={t('settings.fitMode')}
              className="w-full"
              value={currentSettings.pageFitMode ?? 'contain'}
              options={[
                { value: 'contain', label: t('settings.fitContain') },
                { value: 'width', label: t('settings.fitWidth') },
                { value: 'height', label: t('settings.fitHeight') },
                { value: 'original', label: t('settings.fitOriginal') },
              ]}
              onChange={(val) => void updateSettings({ pageFitMode: val as PageFitMode })}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="ky-muted space-y-1.5 text-xs">
            <div className="flex items-center justify-between">
              <span>
                {currentSettings.webtoonWidth === 0
                  ? t('settings.webtoonWidthFull')
                  : t('settings.webtoonWidth', { px: currentSettings.webtoonWidth })}
              </span>
              <button
                type="button"
                onClick={() =>
                  void updateSettings({
                    webtoonWidth: currentSettings.webtoonWidth === 0 ? 840 : 0,
                  })
                }
                className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold transition-all duration-200 ${
                  currentSettings.webtoonWidth === 0
                    ? 'ky-pill-active'
                    : 'ky-btn-secondary'
                }`}
              >
                100%
              </button>
            </div>
            <input
              type="range"
              min={480}
              max={1600}
              step={20}
              value={currentSettings.webtoonWidth === 0 ? 1600 : currentSettings.webtoonWidth}
              onChange={(e) =>
                void updateSettings({ webtoonWidth: Number.parseInt(e.target.value, 10) })
              }
              className="w-full accent-[var(--ky-accent)]"
            />
          </div>

          <label className="ky-muted block space-y-1.5 text-xs">
            <span>{t('settings.webtoonGap', { px: currentSettings.webtoonGap ?? 0 })}</span>
            <input
              type="range"
              min={0}
              max={32}
              step={4}
              value={currentSettings.webtoonGap ?? 0}
              onChange={(e) =>
                void updateSettings({ webtoonGap: Number.parseInt(e.target.value, 10) })
              }
              className="w-full accent-[var(--ky-accent)]"
            />
          </label>
        </div>

        <div className="border-t border-[var(--ky-border)] pt-3">
          <PreloadControl
            value={currentSettings.preloadPagesCount ?? 4}
            onChange={(next) => void updateSettings({ preloadPagesCount: next })}
            variant="settings"
          />
        </div>
      </section>

      {/* Cloudflare & Anti-bot */}
      <section className="ky-surface space-y-3 rounded-2xl border p-4 sm:p-5">
        <h2 className="ky-heading flex items-center gap-2 text-sm font-semibold">
          <ShieldCheck className="ky-muted h-4 w-4 stroke-[1.75]" />
          {t('settings.cfSection')}
        </h2>
        <div className="flex items-center justify-between gap-4 text-xs text-[var(--ky-text-secondary)]">
          <span>{t('settings.cfAutoPopupDesc')}</span>
          <ToggleSwitch
            checked={currentSettings.autoOpenCloudflarePopup ?? true}
            onChange={(checked) => void updateSettings({ autoOpenCloudflarePopup: checked })}
            ariaLabel={t('settings.cfAutoPopupDesc')}
          />
        </div>
        <div>
          <button
            type="button"
            onClick={handleResetCloudflareCache}
            className="ky-btn-secondary rounded-full px-4 py-2 text-xs font-medium"
          >
            {t('settings.cfResetBtn')}
          </button>
        </div>
      </section>

      {/* Mises à jour automatiques */}
      <section className="ky-surface space-y-3 rounded-2xl border p-4 sm:p-5">
        <h2 className="ky-heading text-sm font-semibold">{t('settings.updatesSection')}</h2>
        <div className="space-y-1.5 text-xs">
          <span className="ky-muted block">{t('settings.updateFrequency')}</span>
          <CustomSelect
            ariaLabel={t('settings.updateFrequency')}
            className="w-full sm:w-80"
            value={String(currentSettings.updateIntervalMinutes)}
            options={[
              { value: '30', label: t('settings.every30m') },
              { value: '60', label: t('settings.every1h') },
              { value: '120', label: t('settings.every2h') },
              { value: '360', label: t('settings.every6h') },
              { value: '1440', label: t('settings.every1d') },
            ]}
            onChange={(val) =>
              void updateSettings({
                updateIntervalMinutes: Number.parseInt(val, 10),
              })
            }
          />
        </div>
        <div className="space-y-2 pt-1 text-xs">
          <span className="ky-muted block">{t('settings.updateStatusesLabel')}</span>
          <div className="flex flex-wrap gap-2">
            {ALL_LIBRARY_STATUSES.map((st) => {
              const active = activeUpdateStatuses.includes(st);
              return (
                <button
                  key={st}
                  type="button"
                  data-update-status-pill={st}
                  aria-pressed={active}
                  onClick={() => toggleUpdateStatus(st)}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all ${
                    active ? 'ky-chip-active' : 'ky-btn-secondary'
                  }`}
                >
                  {active && <Check className="h-3 w-3" />}
                  <span>{t(`libStatus.${st}`)}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex items-center justify-between gap-4 pt-1 text-xs text-[var(--ky-text-secondary)]">
          <span>{t('settings.desktopNotificationsDesc')}</span>
          <ToggleSwitch
            checked={currentSettings.desktopNotifications ?? true}
            onChange={(checked) => void updateSettings({ desktopNotifications: checked })}
            ariaLabel={t('settings.desktopNotificationsDesc')}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            disabled={testingNotif}
            onClick={() => void handleTestNotification()}
            className="ky-btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium disabled:opacity-50"
          >
            <BellRing className="h-3.5 w-3.5" />
            {t('settings.testNotificationBtn')}
          </button>
          {notifPermLevel && (
            <span className="ky-badge rounded-full px-2.5 py-1 font-mono text-[10px]">
              {notifPermLevel}
            </span>
          )}
        </div>
        <p className="ky-soft text-[11px] leading-relaxed">{t('settings.notificationOsHint')}</p>
      </section>

      {/* Synchronisation Google Drive */}
      <section className="ky-surface space-y-4 rounded-2xl border p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="ky-heading flex items-center gap-2 text-sm font-semibold">
              <Cloud className="ky-muted h-4 w-4 stroke-[1.75]" />
              {t('sync.title')}
            </h2>
            <p className="ky-muted mt-1 text-xs leading-relaxed">{t('sync.subtitle')}</p>
          </div>

          <span
            data-gdrive-status-badge="true"
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold ${
              isGdriveSyncing
                ? 'ky-status-info'
                : isGdriveNeedsReauth
                  ? 'ky-status-warning'
                  : isGdriveError
                    ? 'ky-status-danger'
                    : isGdriveConnected
                      ? 'ky-status-success'
                      : 'ky-badge border-transparent'
            }`}
          >
            {isGdriveSyncing && <Loader2 className="h-3 w-3 animate-spin" />}
            {isGdriveSyncing
              ? t('sync.statusSyncing')
              : isGdriveNeedsReauth
                ? t('sync.statusNeedsReauth')
                : isGdriveError
                  ? t('sync.statusError')
                  : isGdriveConnected
                    ? t('sync.statusConnected')
                    : t('sync.statusDisconnected')}
          </span>
        </div>

        {isGdriveConnected && (
          <div className="ky-surface-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-3.5 py-2.5 text-xs">
            <div className="min-w-0 space-y-0.5">
              {gdriveCfg?.accountEmail && (
                <p className="ky-heading truncate font-medium">
                  <span className="ky-muted font-normal">{t('sync.accountLabel')}: </span>
                  {gdriveCfg.accountEmail}
                </p>
              )}
              <p className="ky-muted tabular-nums">
                {t('sync.lastSyncLabel', {
                  when: gdriveCfg?.lastSyncAt
                    ? `${formatDate(gdriveCfg.lastSyncAt)} · ${formatTime(gdriveCfg.lastSyncAt)}`
                    : t('sync.neverSynced'),
                })}
                {gdriveCfg?.remoteFileSizeBytes !== undefined
                  ? ` · ${t('sync.cloudSizeLabel', { size: formatBytes(gdriveCfg.remoteFileSizeBytes) })}`
                  : ''}
              </p>
            </div>
          </div>
        )}

        {gdriveFeedback && (
          <div
            className={`rounded-2xl border px-3.5 py-2.5 text-xs ${
              gdriveFeedback.kind === 'ok' ? 'ky-status-success' : 'ky-status-danger'
            }`}
          >
            {gdriveFeedback.text}
          </div>
        )}

        {!gdriveFeedback && gdriveCfg?.lastSyncError && (isGdriveNeedsReauth || isGdriveError) && (
          <div
            className={`rounded-2xl border px-3.5 py-2.5 text-xs ${
              isGdriveNeedsReauth ? 'ky-status-warning' : 'ky-status-danger'
            }`}
          >
            {gdriveCfg.lastSyncError}
          </div>
        )}

        {!inExtension && (
          <p className="ky-soft text-[11px] leading-relaxed">{t('sync.extensionOnlyHint')}</p>
        )}

        {/* Primary actions */}
        <div className="flex flex-wrap items-center gap-2">
          {(!isGdriveConnected || isGdriveNeedsReauth) && (
            <button
              type="button"
              data-gdrive-connect="true"
              disabled={isGdriveSyncing}
              onClick={() => {
                if (!effectiveGdriveClientId) {
                  setGdriveFeedback({ kind: 'error', text: t('sync.errorMissingClientId') });
                  setGdriveCustomOAuthOpen(true);
                  return;
                }
                const permPromise = requestGoogleApisOriginPermission();
                void handleConnectGoogleDrive(permPromise);
              }}
              className="ky-btn-primary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold disabled:opacity-50"
            >
              {isGdriveSyncing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Cloud className="h-4 w-4" />
              )}
              {isGdriveNeedsReauth ? t('sync.reconnectBtn') : t('sync.connectBtn')}
            </button>
          )}

          {isGdriveConnected && (
            <>
              <button
                type="button"
                data-gdrive-sync-now="true"
                disabled={isGdriveSyncing}
                onClick={() => {
                  const permPromise = requestGoogleApisOriginPermission();
                  void handleSyncGoogleDrive('merge', permPromise);
                }}
                className={`${
                  isGdriveNeedsReauth ? 'ky-btn-secondary font-medium' : 'ky-btn-primary font-semibold'
                } inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs disabled:opacity-50`}
              >
                {isGdriveSyncing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                {t('sync.syncNowBtn')}
              </button>

              <button
                type="button"
                data-gdrive-disconnect="true"
                disabled={isGdriveSyncing}
                onClick={() => void handleDisconnectGoogleDrive()}
                className="ky-btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium hover:text-[var(--ky-danger-text)] disabled:opacity-50"
              >
                <LogOut className="h-4 w-4" />
                {t('sync.disconnectBtn')}
              </button>
            </>
          )}
        </div>

        {/* Connected-only controls: Auto-sync, frequency, and advanced Push/Pull */}
        {isGdriveConnected && (
          <div className="space-y-3 border-t border-[var(--ky-border)] pt-3">
            <div className="flex items-center justify-between gap-4 text-xs text-[var(--ky-text-secondary)]">
              <span>{t('sync.autoSyncDesc')}</span>
              <ToggleSwitch
                checked={gdriveCfg?.autoSync ?? true}
                onChange={(checked) => void handleToggleGdriveAutoSync(checked)}
                ariaLabel={t('sync.autoSyncDesc')}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="ky-muted">{t('sync.frequencyLabel')}</span>
              <CustomSelect
                ariaLabel={t('sync.frequencyLabel')}
                className="w-52"
                value={String(
                  gdriveCfg?.syncIntervalMinutes ?? DEFAULT_GOOGLE_SYNC_INTERVAL_MINUTES,
                )}
                options={[
                  { value: '15', label: t('sync.every15m') },
                  { value: '30', label: t('sync.every30m') },
                  { value: '60', label: t('sync.every1h') },
                  { value: '180', label: t('sync.every3h') },
                ]}
                onChange={(val) =>
                  void handleChangeGdriveInterval(Number.parseInt(val, 10))
                }
              />
            </div>

            {/* Collapsible Advanced options */}
            <div className="rounded-2xl border border-[var(--ky-border)]">
              <button
                type="button"
                onClick={() => setGdriveAdvancedOpen((open) => !open)}
                aria-expanded={gdriveAdvancedOpen}
                className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-[var(--ky-text-secondary)] transition-colors hover:text-[var(--ky-text-heading)]"
              >
                <span>{t('sync.advancedToggle')}</span>
                {gdriveAdvancedOpen ? (
                  <ChevronUp className="h-4 w-4 shrink-0" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0" />
                )}
              </button>

              {gdriveAdvancedOpen && (
                <div className="space-y-3 border-t border-[var(--ky-border)] p-3.5">
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-gdrive-push="true"
                      disabled={isGdriveSyncing}
                      onClick={() => setPendingGdriveForceMode('push')}
                      className="ky-btn-secondary inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium disabled:opacity-50"
                    >
                      <CloudUpload className="h-3.5 w-3.5" />
                      {t('sync.pushBtn')}
                    </button>

                    <button
                      type="button"
                      data-gdrive-pull="true"
                      disabled={isGdriveSyncing}
                      onClick={() => setPendingGdriveForceMode('pull')}
                      className="ky-btn-secondary inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium disabled:opacity-50"
                    >
                      <CloudDownload className="h-3.5 w-3.5" />
                      {t('sync.pullBtn')}
                    </button>
                  </div>

                  {pendingGdriveForceMode && (
                    <div
                      data-gdrive-force-confirm={pendingGdriveForceMode}
                      className="ky-surface-2 space-y-2.5 rounded-2xl border border-[var(--ky-border-strong)] p-3 text-xs"
                    >
                      <p className="ky-heading font-semibold">
                        {pendingGdriveForceMode === 'push'
                          ? t('sync.confirmPushTitle')
                          : t('sync.confirmPullTitle')}
                      </p>
                      <p className="ky-muted leading-relaxed">
                        {pendingGdriveForceMode === 'push'
                          ? t('sync.confirmPushDesc')
                          : t('sync.confirmPullDesc')}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={isGdriveSyncing}
                          onClick={() => {
                            const mode = pendingGdriveForceMode;
                            const permPromise = requestGoogleApisOriginPermission();
                            void handleSyncGoogleDrive(mode, permPromise);
                          }}
                          className="ky-status-warning rounded-full border px-3.5 py-1.5 font-semibold"
                        >
                          {t('sync.confirmActionBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingGdriveForceMode(null)}
                          className="ky-btn-secondary rounded-full px-3.5 py-1.5 font-medium"
                        >
                          {t('common.close')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Quiet collapsible custom/self-hosted OAuth disclosure */}
        <div className="rounded-2xl border border-[var(--ky-border)]">
          <button
            type="button"
            data-gdrive-custom-oauth-toggle="true"
            onClick={() => setGdriveCustomOAuthOpen((open) => !open)}
            aria-expanded={gdriveCustomOAuthOpen}
            className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-[var(--ky-text-secondary)] transition-colors hover:text-[var(--ky-text-heading)]"
          >
            <span>{t('sync.customOAuthToggle')}</span>
            {gdriveCustomOAuthOpen ? (
              <ChevronUp className="h-4 w-4 shrink-0" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0" />
            )}
          </button>

          {gdriveCustomOAuthOpen && (
            <div className="space-y-3 border-t border-[var(--ky-border)] p-3.5">
              {inExtension && redirectUri && (
                <div className="space-y-1.5 text-xs">
                  <span className="ky-muted block">{t('sync.redirectUriLabel')}</span>
                  <div className="ky-surface-2 flex items-center gap-2 rounded-full border py-1.5 pl-3.5 pr-1.5">
                    <code className="ky-heading min-w-0 flex-1 truncate font-mono text-[11px] select-all">
                      {redirectUri}
                    </code>
                    <button
                      type="button"
                      data-gdrive-copy-uri="true"
                      onClick={() => void handleCopyRedirectUri()}
                      className="ky-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium"
                    >
                      {copiedRedirectUri ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[var(--ky-success-text)]" />
                          {t('sync.copiedUri')}
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          {t('sync.copyUri')}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5 text-xs">
                <label htmlFor="gdrive-client-id-input" className="ky-muted block">
                  {t('sync.clientIdLabel')}
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    id="gdrive-client-id-input"
                    type="text"
                    data-gdrive-client-id="true"
                    value={gdriveClientIdDraft}
                    onChange={(e) => setGdriveClientIdDraft(e.target.value)}
                    onBlur={(e) => void handlePersistGdriveClientId(e.target.value)}
                    placeholder={t('sync.customClientIdPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    className="ky-input h-9 min-w-[220px] flex-1 rounded-full px-3.5 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePersistGdriveClientId(gdriveClientIdDraft)}
                    disabled={customClientId === (gdriveCfg?.clientId ?? '')}
                    className="ky-btn-secondary h-9 shrink-0 rounded-full px-3.5 text-xs font-medium disabled:opacity-45"
                  >
                    {t('sync.saveClientId')}
                  </button>
                  {(hasCustomClientId || Boolean(customClientId)) && (
                    <button
                      type="button"
                      data-gdrive-reset-client-id="true"
                      onClick={() => {
                        setGdriveClientIdDraft('');
                        void handlePersistGdriveClientId('');
                      }}
                      className="ky-btn-secondary h-9 shrink-0 rounded-full px-3.5 text-xs font-medium"
                    >
                      {t('sync.resetClientId')}
                    </button>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-[var(--ky-border)]">
                <button
                  type="button"
                  onClick={() => setGdriveGuideOpen((open) => !open)}
                  aria-expanded={gdriveGuideOpen}
                  className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs font-medium text-[var(--ky-text-secondary)] transition-colors hover:text-[var(--ky-text-heading)]"
                >
                  <span>{t('sync.guideToggle')}</span>
                  {gdriveGuideOpen ? (
                    <ChevronUp className="h-4 w-4 shrink-0" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0" />
                  )}
                </button>
                {gdriveGuideOpen && (
                  <ol className="ky-muted list-decimal space-y-1.5 border-t border-[var(--ky-border)] px-8 py-3 text-xs leading-relaxed">
                    <li>{t('sync.guideStep1')}</li>
                    <li>{t('sync.guideStep2')}</li>
                    <li>{t('sync.guideStep3')}</li>
                    <li>{t('sync.guideStep4')}</li>
                  </ol>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      <PortableExchange connected={isGdriveConnected} syncing={isGdriveSyncing} />

      {/* Sauvegarde & Cache local */}
      <section className="ky-surface space-y-4 rounded-2xl border p-4 sm:p-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="ky-heading flex items-center gap-2 text-sm font-semibold">
              <HardDrive className="ky-muted h-4 w-4 stroke-[1.75]" />
              {t('settings.storageSection')}
            </h2>
            <p className="ky-muted mt-1 text-xs tabular-nums">
              {t('settings.storageStats', {
                mangas: mangasCount,
                sources: sourcesCount,
                covers: coverCacheCount,
                offline: offlineChapters.length,
                size: formatBytes(offlineBytes),
              })}
              {coverCacheStats.totalBytes > 0
                ? ` · ${t('settings.coverCacheSize', { size: formatBytes(coverCacheStats.totalBytes) })}`
                : ''}
              {storageEstimate
                ? ` · ${formatBytes(storageEstimate.usage)} / ${formatBytes(storageEstimate.quota)}`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void handleExportBackup()}
            className="ky-btn-primary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold"
          >
            <Download className="h-4 w-4" />
            {t('settings.exportBackup')}
          </button>

          <label className="ky-btn-secondary inline-flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-xs font-medium">
            <Upload className="h-4 w-4" />
            {t('settings.importBackup')}
            <input
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => void handleImportBackup(e)}
            />
          </label>

          <button
            type="button"
            onClick={() => void handleClearCoverCache()}
            className="ky-btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium"
          >
            <Trash2 className="h-4 w-4" />
            {t('settings.clearCovers')}
          </button>

          <button
            type="button"
            onClick={() => void handleClearPageCache()}
            className="ky-btn-secondary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-medium"
          >
            <Trash2 className="h-4 w-4" />
            {t('settings.clearPageCache')}
          </button>

          {offlineChapters.length > 0 && (
            <button
              type="button"
              onClick={() => void handleClearOfflineCache()}
              className="ky-status-danger inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-opacity hover:opacity-85"
            >
              <Trash2 className="h-4 w-4" />
              {t('settings.clearOffline')}
            </button>
          )}
        </div>

        {pendingBackup && (
          <div
            data-backup-confirm="true"
            className="ky-surface-2 space-y-2.5 rounded-2xl border border-[var(--ky-border-strong)] p-3.5 text-xs"
          >
            <p className="ky-heading font-semibold">{t('settings.backupConfirmTitle')}</p>
            <p className="ky-muted tabular-nums">
              {t('settings.backupConfirmPreview', {
                mangas: pendingBackup.preview.mangasCount,
                sources: pendingBackup.preview.sourcesCount,
                chapters: pendingBackup.preview.chaptersCount,
              })}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-backup-merge-btn="true"
                onClick={() => void confirmImportBackup('merge')}
                className="ky-btn-primary rounded-full px-3.5 py-1.5 font-semibold"
              >
                {t('settings.backupMergeBtn')}
              </button>
              <button
                type="button"
                data-backup-replace-btn="true"
                onClick={() => void confirmImportBackup('replace')}
                className="ky-status-danger rounded-full border px-3.5 py-1.5 font-semibold"
              >
                {t('settings.backupReplaceBtn')}
              </button>
              <button
                type="button"
                onClick={() => setPendingBackup(null)}
                className="ky-btn-secondary rounded-full px-3.5 py-1.5 font-medium"
              >
                {t('common.close')}
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2.5 border-t border-[var(--ky-border)] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="ky-heading font-semibold">{t('settings.pageCacheSection')}</span>
            <span className="ky-muted tabular-nums">
              {t('settings.pageCacheStats', {
                count: pageCacheStats.count,
                size: formatBytes(pageCacheStats.totalBytes),
              })}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="ky-muted">{t('settings.pageCacheBudget')}</span>
            <CustomSelect
              ariaLabel={t('settings.pageCacheBudget')}
              className="w-44"
              value={String(currentSettings.pageCacheMaxMb ?? 2048)}
              options={[
                { value: '0', label: t('settings.pageCacheOff') },
                { value: '250', label: '250 MB' },
                { value: '500', label: '500 MB' },
                { value: '1024', label: '1 GB' },
                { value: '2048', label: '2 GB' },
                { value: '3072', label: '3 GB' },
                { value: '5120', label: '5 GB' },
              ]}
              onChange={(val) =>
                void updateSettings({
                  pageCacheMaxMb: Number.parseInt(val, 10),
                })
              }
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="ky-muted">{t('settings.pageCacheTtl')}</span>
            <CustomSelect
              ariaLabel={t('settings.pageCacheTtl')}
              className="w-44"
              value={String(currentSettings.pageCacheTtlDays ?? 5)}
              options={[1, 3, 5, 7, 14, 30].map((days) => ({
                value: String(days),
                label: t('settings.cacheDays', { days }),
              }))}
              onChange={(val) =>
                void updateSettings({
                  pageCacheTtlDays: Number.parseInt(val, 10),
                })
              }
            />
          </div>
          <p className="ky-soft text-[11px] leading-relaxed">{t('settings.pageCacheHint')}</p>
        </div>

        <div className="flex items-center justify-between gap-4 pt-1 text-xs text-[var(--ky-text-secondary)]">
          <span>{t('settings.autoDeleteOfflineDesc')}</span>
          <ToggleSwitch
            checked={currentSettings.autoDeleteOfflineOnRead ?? false}
            onChange={(checked) => void updateSettings({ autoDeleteOfflineOnRead: checked })}
            ariaLabel={t('settings.autoDeleteOfflineDesc')}
          />
        </div>
      </section>
    </div>
  );
}
