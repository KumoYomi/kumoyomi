import { useLiveQuery } from 'dexie-react-hooks';
import {
  BellRing,
  Check,
  Download,
  Globe,
  HardDrive,
  Palette,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { type ChangeEvent, useEffect, useState } from 'react';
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

export function SettingsPage() {
  const { locale, t, setLocale } = useTranslation();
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

  useEffect(() => {
    if (settings?.customAccentHex) {
      setCustomHexDraft(settings.customAccentHex);
    }
  }, [settings?.customAccentHex]);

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
              onClick={() => void setLocale(opt.value as AppLocale)}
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
