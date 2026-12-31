import { useLiveQuery } from 'dexie-react-hooks';
import {
  Bell,
  BookMarked,
  Cloud,
  Compass,
  FolderGit2,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  ShieldAlert,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { type AppRoute, buildHashUrl, navigate } from '@/src/app/router';
import { CustomSelect } from '@/src/components/CustomSelect';
import { db, getOrCreateSettings } from '@/src/core/db/db';
import {
  checkGlobalOriginPermission,
  isExtensionContext,
  onHostPermissionsChanged,
  requestGlobalOriginPermission,
} from '@/src/core/extension/browserBridge';
import { LOCALE_OPTIONS, useTranslation } from '@/src/core/i18n';
import {
  migrateLegacyInstalledSources,
  syncAllSourceRulesToBackground,
} from '@/src/core/parser/repositoryService';
import { applyThemeToDocument } from '@/src/core/theme/theme';
import type { AppLocale } from '@/src/core/types/manga';

const SIDEBAR_COLLAPSE_KEY = 'kumoyomi:sidebar_collapsed';

function KumoLogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 48"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M17.5 40h30.2c6.8 0 12.3-5.2 12.3-11.6 0-5.8-4.4-10.6-10.2-11.5C48.1 9.5 41.3 4 33 4c-7.6 0-14 4.8-16.2 11.4-.4 0-.8-.1-1.3-.1C9.1 15.3 4 20.8 4 27.6 4 34.5 10 40 17.5 40Z"
        fill="var(--ky-text-heading)"
      />
      <rect x="26" y="20" width="12" height="16" rx="2.6" fill="#e11d48" />
    </svg>
  );
}

function readExtensionVersion(): string {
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

interface AppShellProps {
  route: AppRoute;
  children: ReactNode;
}

export function AppShell({ route, children }: AppShellProps) {
  const { locale, t, formatTime, setLocale } = useTranslation();
  const favoritesCount =
    useLiveQuery(() => db.mangas.filter((m) => m.favorite).count(), [], 0) ?? 0;
  const newChaptersCount =
    useLiveQuery(() => db.chapters.filter((c) => c.isNew && !c.read).count(), [], 0) ?? 0;
  const enabledSourcesCount =
    useLiveQuery(() => db.sources.filter((s) => s.enabled).count(), [], 0) ?? 0;
  const settings = useLiveQuery(() => db.settings.get('default'), [], undefined);

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [hasGlobalPerm, setHasGlobalPerm] = useState(true);

  useEffect(() => {
    void migrateLegacyInstalledSources().catch(() => {});
  }, []);

  useEffect(() => {
    if (!isExtensionContext()) return;
    let active = true;
    const check = () => {
      void checkGlobalOriginPermission().then((ok) => {
        if (active) setHasGlobalPerm(ok);
      });
    };
    check();
    const unsub = onHostPermissionsChanged(check);
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [route.name]);

  useEffect(() => {
    if (!settings) return;
    applyThemeToDocument(
      settings.themeMode ?? 'midnight',
      settings.accentColor ?? 'aurora',
      settings.customAccentHex,
    );
  }, [settings?.themeMode, settings?.accentColor, settings?.customAccentHex]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (route.name === 'reader') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        navigate({ name: 'explore' });
        requestAnimationFrame(() => {
          const el = document.getElementById('global-search-input');
          el?.focus();
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [route.name]);

  const bgEvent = settings?.lastBackgroundUpdateEvent;
  const showBgToast = Boolean(
    bgEvent &&
      (!bgEvent.dismissedAt || bgEvent.dismissedAt < bgEvent.timestamp) &&
      (bgEvent.newChaptersCount > 0 || bgEvent.cfBlockedSourceIds.length > 0),
  );

  const dismissBgToast = async () => {
    const current = await getOrCreateSettings();
    if (!current.lastBackgroundUpdateEvent) return;
    await db.settings.put({
      ...current,
      lastBackgroundUpdateEvent: {
        ...current.lastBackgroundUpdateEvent,
        dismissedAt: Date.now(),
      },
    });
  };

  if (route.name === 'reader') {
    return (
      <div className="min-h-dvh bg-[var(--ky-reader-bg)] text-slate-100">{children}</div>
    );
  }

  const navItems: Array<{
    key: AppRoute['name'];
    label: string;
    icon: typeof BookMarked;
    badge?: number;
    href: string;
  }> = [
    {
      key: 'library',
      label: t('nav.library'),
      icon: BookMarked,
      badge: favoritesCount > 0 ? favoritesCount : undefined,
      href: buildHashUrl({ name: 'library' }),
    },
    {
      key: 'explore',
      label: t('nav.explore'),
      icon: Compass,
      href: buildHashUrl({ name: 'explore' }),
    },
    {
      key: 'updates',
      label: t('nav.updates'),
      icon: Bell,
      badge: newChaptersCount > 0 ? newChaptersCount : undefined,
      href: buildHashUrl({ name: 'updates' }),
    },
    {
      key: 'sources',
      label: t('nav.sources'),
      icon: FolderGit2,
      badge: enabledSourcesCount > 0 ? enabledSourcesCount : undefined,
      href: buildHashUrl({ name: 'sources' }),
    },
    {
      key: 'settings',
      label: t('nav.settings'),
      icon: Settings,
      href: buildHashUrl({ name: 'settings' }),
    },
  ];

  const extVersion = readExtensionVersion();

  const sidebarContent = (isMobileDrawer: boolean) => {
    const isRail = collapsed && !isMobileDrawer;

    return (
      <>
        {isRail ? (
          <div className="flex flex-col items-center gap-2 border-b border-[var(--ky-border)] px-2 py-3">
            <KumoLogoMark className="h-7 w-9 shrink-0" />
            <button
              type="button"
              onClick={toggleCollapsed}
              title={t('shell.expandSidebar')}
              aria-label={t('shell.expandSidebar')}
              className="ky-muted inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
            >
              <PanelLeftOpen className="h-4 w-4 stroke-[1.75]" />
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 border-b border-[var(--ky-border)] px-4 py-3.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <KumoLogoMark className="h-6 w-8 shrink-0" />
              <span className="ky-heading truncate text-[16px] font-semibold leading-tight tracking-tight">
                KumoYomi
              </span>
            </div>

            {isMobileDrawer ? (
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="ky-muted inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
                aria-label={t('shell.closeMenu')}
              >
                <X className="h-4 w-4 stroke-[1.75]" />
              </button>
            ) : (
              <button
                type="button"
                onClick={toggleCollapsed}
                title={t('shell.collapseSidebar')}
                aria-label={t('shell.collapseSidebar')}
                className="ky-muted hidden h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)] lg:inline-flex"
              >
                <PanelLeftClose className="h-4 w-4 stroke-[1.75]" />
              </button>
            )}
          </div>
        )}

        <div className={isRail ? 'px-2 pt-3' : 'px-3 pt-3'}>
          {isRail ? (
            <button
              type="button"
              onClick={() => {
                navigate({ name: 'explore' });
                requestAnimationFrame(() => {
                  document.getElementById('global-search-input')?.focus();
                });
              }}
              title={t('shell.searchTooltip')}
              aria-label={t('shell.searchTooltip')}
              className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[var(--ky-surface-2)] text-[var(--ky-text-muted)] transition-all duration-200 hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
            >
              <Search className="h-[18px] w-[18px] stroke-[1.75]" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                navigate({ name: 'explore' });
                requestAnimationFrame(() => {
                  document.getElementById('global-search-input')?.focus();
                });
              }}
              title={t('shell.searchTooltip')}
              className="flex h-9 w-full items-center justify-between gap-2 rounded-full bg-[var(--ky-surface-2)] px-3.5 text-xs text-[var(--ky-text-muted)] transition-all duration-200 hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <Search className="h-4 w-4 shrink-0 stroke-[1.75]" />
                <span className="truncate">{t('shell.searchPlaceholder')}</span>
              </span>
              <kbd className="ky-badge shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 font-mono text-[10px] font-medium leading-none">
                Ctrl K
              </kbd>
            </button>
          )}
        </div>

        <nav
          className={
            isRail
              ? 'flex flex-1 flex-col items-center space-y-1.5 px-2 py-3'
              : 'flex-1 space-y-1 px-3 py-3'
          }
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = route.name === item.key;

            if (isRail) {
              return (
                <a
                  key={item.key}
                  href={item.href}
                  title={item.label}
                  aria-label={item.label}
                  className={`relative flex h-10 w-10 items-center justify-center rounded-full transition-all duration-200 ${
                    isActive
                      ? 'ky-pill-active'
                      : 'text-[var(--ky-text-muted)] hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]'
                  }`}
                >
                  <Icon className="h-[18px] w-[18px] stroke-[1.75]" />
                  {item.badge !== undefined && (
                    <span
                      className={`absolute -right-1 -top-1 min-w-[16px] rounded-full px-1 text-center font-mono text-[9px] font-semibold leading-4 tabular-nums ring-2 ring-[var(--ky-sidebar)] ${
                        item.key === 'updates' ? 'ky-accent-badge' : 'ky-badge'
                      }`}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </a>
              );
            }

            return (
              <a
                key={item.key}
                href={item.href}
                className={`flex h-9 items-center justify-between gap-2 rounded-full px-3.5 text-[13px] font-medium transition-all duration-200 ${
                  isActive
                    ? 'ky-pill-active'
                    : 'text-[var(--ky-text-muted)] hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0 stroke-[1.75]" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[11px] font-medium leading-none tabular-nums ${
                      item.key === 'updates' ? 'ky-accent-badge' : 'ky-badge'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </a>
            );
          })}
        </nav>

        {isRail ? (
          <div className="flex flex-col items-center gap-2 border-t border-[var(--ky-border)] py-3">
            {settings?.googleDriveSync?.connected && (
              <a
                href={buildHashUrl({ name: 'settings' })}
                data-sidebar-sync-status="true"
                title={
                  settings.googleDriveSync.lastSyncStatus === 'needs_reauth'
                    ? `${t('sync.sidebarLabel')} — ${t('sync.statusNeedsReauth')}`
                    : settings.googleDriveSync.lastSyncAt
                      ? `${t('sync.sidebarLabel')} · ${formatTime(settings.googleDriveSync.lastSyncAt)}`
                      : t('sync.sidebarLabel')
                }
                aria-label={t('sync.sidebarLabel')}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-[var(--ky-surface-hover)] ${
                  settings.googleDriveSync.lastSyncStatus === 'needs_reauth' ||
                  settings.googleDriveSync.lastSyncStatus === 'error'
                    ? 'text-[var(--ky-warning-text)]'
                    : settings.googleDriveSync.lastSyncStatus === 'syncing'
                      ? 'animate-pulse text-[var(--ky-info-text)]'
                      : 'text-[var(--ky-success-text)]'
                }`}
              >
                <Cloud className="h-3.5 w-3.5 stroke-[1.75]" />
              </a>
            )}
            <div className="ky-soft text-center font-mono text-[10px]">v{extVersion}</div>
          </div>
        ) : (
          <div className="space-y-2 border-t border-[var(--ky-border)] px-4 py-3 text-xs text-[var(--ky-text-muted)]">
            <div className="flex items-center justify-between">
              <span>{t('shell.activeSources')}</span>
              <span className="ky-heading font-mono font-semibold tabular-nums">
                {enabledSourcesCount}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>{t('shell.lastCheck')}</span>
              <span className="tabular-nums">
                {settings?.lastGlobalUpdateCheck
                  ? formatTime(settings.lastGlobalUpdateCheck)
                  : t('shell.never')}
              </span>
            </div>
            {settings?.googleDriveSync?.connected && (
              <a
                href={buildHashUrl({ name: 'settings' })}
                data-sidebar-sync-status="true"
                title={
                  settings.googleDriveSync.accountEmail
                    ? `${t('sync.sidebarLabel')} · ${settings.googleDriveSync.accountEmail}`
                    : t('sync.sidebarLabel')
                }
                className="-mx-1.5 flex items-center justify-between gap-2 rounded-lg px-1.5 py-1 transition-colors hover:bg-[var(--ky-surface-hover)]"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Cloud
                    className={`h-3.5 w-3.5 shrink-0 stroke-[1.75] ${
                      settings.googleDriveSync.lastSyncStatus === 'needs_reauth' ||
                      settings.googleDriveSync.lastSyncStatus === 'error'
                        ? 'text-[var(--ky-warning-text)]'
                        : settings.googleDriveSync.lastSyncStatus === 'syncing'
                          ? 'animate-pulse text-[var(--ky-info-text)]'
                          : 'text-[var(--ky-success-text)]'
                    }`}
                  />
                  <span className="truncate">{t('sync.sidebarLabel')}</span>
                </span>
                <span
                  className={`shrink-0 truncate text-[11px] font-medium tabular-nums ${
                    settings.googleDriveSync.lastSyncStatus === 'needs_reauth' ||
                    settings.googleDriveSync.lastSyncStatus === 'error'
                      ? 'text-[var(--ky-warning-text)]'
                      : settings.googleDriveSync.lastSyncStatus === 'syncing'
                        ? 'text-[var(--ky-info-text)]'
                        : 'text-[var(--ky-success-text)]'
                  }`}
                >
                  {settings.googleDriveSync.lastSyncStatus === 'syncing'
                    ? t('sync.statusSyncing')
                    : settings.googleDriveSync.lastSyncStatus === 'needs_reauth'
                      ? t('sync.sidebarReconnect')
                      : settings.googleDriveSync.lastSyncStatus === 'error'
                        ? t('common.error')
                        : settings.googleDriveSync.lastSyncAt
                          ? formatTime(settings.googleDriveSync.lastSyncAt)
                          : t('sync.statusConnected')}
                </span>
              </a>
            )}
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span>{t('shell.languageLabel')}</span>
              <CustomSelect
                ariaLabel={t('settings.languageLabel')}
                size="xs"
                align="right"
                value={locale}
                options={LOCALE_OPTIONS.map((opt) => ({
                  value: opt.value as AppLocale,
                  label: opt.nativeLabel,
                }))}
                onChange={(val) => void setLocale(val)}
              />
            </div>
            <div className="flex items-center justify-between">
              <span>{t('shell.version')}</span>
              <span className="ky-soft font-mono text-[11px]">v{extVersion}</span>
            </div>
          </div>
        )}
      </>
    );
  };

  return (
    <div className="ky-app-shell flex min-h-dvh flex-col lg:flex-row">
      {/* En-tête mobile / fenêtre étroite */}
      <header className="ky-sidebar sticky top-0 z-30 flex items-center justify-between gap-2 border-b px-4 py-2.5 lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className="ky-btn-secondary rounded-full p-2"
            aria-label={t('shell.openMenu')}
          >
            <Menu className="h-4 w-4 stroke-[1.75]" />
          </button>
          <KumoLogoMark className="h-5 w-7 shrink-0" />
          <span className="ky-heading truncate text-sm font-semibold">KumoYomi</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              navigate({ name: 'explore' });
              requestAnimationFrame(() => {
                document.getElementById('global-search-input')?.focus();
              });
            }}
            aria-label={t('common.search')}
            className="ky-btn-secondary rounded-full p-2"
          >
            <Search className="h-4 w-4 stroke-[1.75]" />
          </button>
          {newChaptersCount > 0 && (
            <button
              type="button"
              onClick={() => navigate({ name: 'updates' })}
              className="ky-accent-badge rounded-full px-2.5 py-1 text-xs font-medium tabular-nums"
            >
              {t('shell.newCount', { count: newChaptersCount })}
            </button>
          )}
        </div>
      </header>

      {/* Tiroir mobile */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="ky-sidebar relative z-10 flex h-full w-64 max-w-[85vw] flex-col border-r">
            {sidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Barre latérale desktop */}
      <aside
        className={`ky-sidebar sticky top-0 hidden h-dvh shrink-0 flex-col border-r transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] lg:flex ${
          collapsed ? 'w-[68px]' : 'w-60'
        }`}
      >
        {sidebarContent(false)}
      </aside>

      <main className="min-w-0 flex-1 overflow-x-hidden pb-20 lg:pb-0">
        {showBgToast && bgEvent && (
          <div
            role="status"
            data-inapp-update-toast="true"
            className="ky-surface fixed right-4 top-4 z-40 flex max-w-sm items-start gap-3 rounded-2xl border border-[var(--ky-border-strong)] p-3.5 shadow-xl"
          >
            <Bell className="ky-accent-text mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1.5 text-xs">
              {bgEvent.newChaptersCount > 0 && (
                <p className="ky-heading font-semibold">
                  {t('notifications.newChaptersBody', { count: bgEvent.newChaptersCount })}
                </p>
              )}
              {bgEvent.cfBlockedSourceIds.length > 0 && (
                <p className="text-[var(--ky-warning-text)]">
                  {t('shell.inAppCfBlocked', { count: bgEvent.cfBlockedSourceIds.length })}
                </p>
              )}
              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    void dismissBgToast();
                    navigate({ name: 'updates' });
                  }}
                  className="ky-btn-primary rounded-full px-3 py-1 text-[11px] font-semibold"
                >
                  {t('shell.inAppViewUpdates')}
                </button>
                <button
                  type="button"
                  onClick={() => void dismissBgToast()}
                  className="ky-muted rounded-full px-2 py-1 text-[11px] hover:text-[var(--ky-text-heading)]"
                >
                  {t('common.close')}
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void dismissBgToast()}
              aria-label={t('common.close')}
              className="ky-soft hover:text-[var(--ky-text-heading)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <div className="mx-auto max-w-[1600px] px-4 py-5 sm:px-6 sm:py-6 lg:px-8">
          {!hasGlobalPerm && (
            <div className="ky-status-warning mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <p className="font-semibold">{t('shell.permBannerTitle')}</p>
                  <p className="mt-0.5 opacity-85">{t('shell.permBannerDesc')}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  void requestGlobalOriginPermission().then((granted) => {
                    if (granted) {
                      setHasGlobalPerm(true);
                      void syncAllSourceRulesToBackground();
                    }
                  });
                }}
                className="ky-btn-primary shrink-0 rounded-full px-4 py-1.5 font-semibold"
              >
                {t('shell.permGrantBtn')}
              </button>
            </div>
          )}
          {children}
        </div>
      </main>

      {/* Barre de navigation inférieure mobile / tablette */}
      <nav
        aria-label="Primary navigation"
        className="ky-sidebar fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t px-1 py-1.5 lg:hidden"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const isActive = route.name === item.key;
          return (
            <a
              key={item.key}
              href={item.href}
              className={`relative flex flex-col items-center justify-center gap-0.5 rounded-full py-1.5 text-[10px] font-medium transition-all duration-200 ${
                isActive
                  ? 'ky-pill-active'
                  : 'text-[var(--ky-text-muted)] hover:text-[var(--ky-text-heading)]'
              }`}
            >
              <Icon className="h-4 w-4 stroke-[1.75]" />
              <span className="max-w-full truncate px-1">{item.label}</span>
              {item.key === 'updates' && newChaptersCount > 0 && (
                <span className="ky-accent-badge absolute right-2 top-0.5 min-w-[16px] rounded-full px-1 text-center font-mono text-[9px] font-semibold leading-4 tabular-nums">
                  {newChaptersCount > 99 ? '99+' : newChaptersCount}
                </span>
              )}
            </a>
          );
        })}
      </nav>
    </div>
  );
}
