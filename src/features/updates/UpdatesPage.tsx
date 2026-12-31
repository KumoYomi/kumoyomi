import { useLiveQuery } from 'dexie-react-hooks';
import {
  BookOpen,
  Check,
  CheckCheck,
  Compass,
  Loader2,
  MoreVertical,
  Play,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { navigate } from '@/src/app/router';
import { AntiHotlinkImage } from '@/src/components/AntiHotlinkImage';
import { UpdateCheckStatusBanner } from '@/src/components/UpdateCheckStatusBanner';
import { db } from '@/src/core/db/db';
import {
  sendBackgroundMessage,
  type UpdateCheckSummary,
} from '@/src/core/extension/browserBridge';
import { useTranslation } from '@/src/core/i18n';
import { recordSyncTombstone, scheduleDebouncedCloudSync } from '@/src/core/sync/syncTriggers';
import { checkLibraryUpdates } from '@/src/core/updater/updateChecker';

type ContextMenuPayload =
  | {
      kind: 'history';
      key: string;
      entryId: string;
      mangaId: string;
      sourceId?: string;
      title: string;
    }
  | {
      kind: 'chapter';
      key: string;
      chapterId: string;
      mangaId: string;
      sourceId?: string;
      title: string;
    };

type ContextMenuState = ContextMenuPayload & {
  x: number;
  y: number;
  alignRight?: boolean;
};

export function UpdatesPage() {
  const { t, formatDate } = useTranslation();
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [showAllNew, setShowAllNew] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [checkProgress, setCheckProgress] = useState<{
    current: number;
    total: number;
    title: string;
  } | null>(null);
  const [updateSummary, setUpdateSummary] = useState<UpdateCheckSummary | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const historyLimit = showAllHistory ? 100 : 12;
  const newLimit = showAllNew ? 250 : 60;

  const historyEntries =
    useLiveQuery(
      () => db.history.orderBy('readAt').reverse().limit(historyLimit).toArray(),
      [historyLimit],
      [],
    ) ?? [];

  const newChapters =
    useLiveQuery(
      () =>
        db.chapters
          .filter((c) => c.isNew && !c.read)
          .toArray()
          .then((list) =>
            list
              .sort((a, b) => {
                if (b.fetchedAt !== a.fetchedAt) return b.fetchedAt - a.fetchedAt;
                if (a.mangaId === b.mangaId && a.sourceId === b.sourceId) {
                  if (
                    a.chapterNumber !== null &&
                    b.chapterNumber !== null &&
                    Number.isFinite(a.chapterNumber) &&
                    Number.isFinite(b.chapterNumber) &&
                    a.chapterNumber !== b.chapterNumber
                  ) {
                    return b.chapterNumber - a.chapterNumber;
                  }
                  return a.orderIndex - b.orderIndex;
                }
                return a.orderIndex - b.orderIndex;
              })
              .slice(0, newLimit),
          ),
      [newLimit],
      [],
    ) ?? [];

  const totalNewChaptersCount =
    useLiveQuery(() => db.chapters.filter((c) => c.isNew && !c.read).count(), [], 0) ?? 0;
  const mangas = useLiveQuery(() => db.mangas.toArray(), [], []) ?? [];
  const sources = useLiveQuery(() => db.sources.toArray(), [], []) ?? [];
  const readChaptersCount =
    useLiveQuery(() => db.chapters.filter((c) => c.read).count(), [], 0) ?? 0;
  const totalHistoryCount = useLiveQuery(() => db.history.count(), [], 0) ?? 0;
  const offlineCount = useLiveQuery(() => db.offlineChapters.count(), [], 0) ?? 0;
  const followedCount = useMemo(() => mangas.filter((m) => m.favorite).length, [mangas]);

  const mangaMap = useMemo(() => new Map(mangas.map((m) => [m.id, m])), [mangas]);
  const sourceMap = useMemo(() => new Map(sources.map((s) => [s.id, s])), [sources]);

  useEffect(() => {
    if (!contextMenu) return;

    const close = () => setContextMenu(null);
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (targetEl?.closest('[data-history-menu-btn], [data-chapter-menu-btn]')) return;
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', close, { passive: true, capture: true });
    window.addEventListener('resize', close, { passive: true });
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [contextMenu]);

  async function syncNewBadgeCount() {
    const remaining = await db.chapters.filter((c) => c.isNew && !c.read).count();
    await sendBackgroundMessage({ type: 'SET_BADGE_COUNT', count: remaining });
  }

  async function handleCheckUpdates() {
    setCheckingUpdates(true);
    setUpdateSummary(null);
    setCheckProgress(null);
    try {
      const summary = await checkLibraryUpdates((current, total, title) => {
        setCheckProgress({ current, total, title });
      });
      setUpdateSummary(summary);
    } finally {
      setCheckingUpdates(false);
      setCheckProgress(null);
    }
  }

  async function handleDismissNewFlags() {
    await db.chapters.filter((c) => c.isNew).modify({ isNew: false });
    await sendBackgroundMessage({ type: 'SET_BADGE_COUNT', count: 0 });
  }

  async function handleRemoveHistoryEntry(entryId: string) {
    setContextMenu(null);
    await db.history.delete(entryId);
    await recordSyncTombstone('history', entryId);
    scheduleDebouncedCloudSync();
  }

  async function handleClearAllHistory() {
    const keys = await db.history.toCollection().primaryKeys();
    await db.history.clear();
    if (keys.length > 0) {
      await recordSyncTombstone('history', keys);
      scheduleDebouncedCloudSync();
    }
  }

  async function handleDismissSingleChapter(chapterId: string) {
    setContextMenu(null);
    await db.chapters.update(chapterId, { isNew: false });
    await syncNewBadgeCount();
  }

  async function handleDismissMangaUpdates(mangaId: string) {
    setContextMenu(null);
    await db.chapters.where('mangaId').equals(mangaId).modify({ isNew: false });
    await syncNewBadgeCount();
  }

  function openMenuFromPointer(
    e: ReactMouseEvent<HTMLElement>,
    menu: ContextMenuPayload,
  ) {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      ...menu,
      x: e.clientX,
      y: e.clientY,
      alignRight: false,
    });
  }

  function toggleMenuFromButton(
    e: ReactMouseEvent<HTMLButtonElement>,
    menu: ContextMenuPayload,
  ) {
    e.preventDefault();
    e.stopPropagation();
    if (contextMenu?.key === menu.key) {
      setContextMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    setContextMenu({
      ...menu,
      x: rect.right,
      y: rect.bottom + 6,
      alignRight: true,
    });
  }

  const menuPosition = useMemo(() => {
    if (!contextMenu) return null;
    const menuWidth = 248;
    const menuHeight = contextMenu.kind === 'chapter' ? 156 : 116;
    const vpW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vpH = typeof window !== 'undefined' ? window.innerHeight : 800;
    const rawLeft = contextMenu.alignRight ? contextMenu.x - menuWidth : contextMenu.x;
    const left = Math.max(12, Math.min(rawLeft, vpW - menuWidth - 12));
    const top = Math.max(
      12,
      contextMenu.y + menuHeight > vpH - 12 ? contextMenu.y - menuHeight - 8 : contextMenu.y,
    );
    return { left, top };
  }, [contextMenu]);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="ky-heading text-2xl font-semibold tracking-tight">
            {t('updates.title')}
          </h1>
          <p className="ky-muted mt-1 text-sm">{t('updates.subtitle')}</p>
        </div>

        <button
          type="button"
          disabled={checkingUpdates}
          onClick={() => void handleCheckUpdates()}
          className="ky-btn-primary inline-flex h-9 items-center gap-2 rounded-full px-4 text-xs font-semibold disabled:opacity-50"
        >
          {checkingUpdates ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          {t('library.checkUpdates')}
        </button>
      </header>

      <UpdateCheckStatusBanner
        progress={checkProgress}
        summary={updateSummary}
        sourceById={sourceMap}
        onRetry={() => void handleCheckUpdates()}
      />

      {/* Local reading statistics — clean numbers only */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="ky-surface rounded-2xl border px-4 py-3.5">
          <p className="ky-muted text-xs">{t('stats.followedSeries')}</p>
          <p className="ky-heading mt-1 text-2xl font-semibold tabular-nums">{followedCount}</p>
        </div>
        <div className="ky-surface rounded-2xl border px-4 py-3.5">
          <p className="ky-muted text-xs">{t('stats.chaptersRead')}</p>
          <p className="ky-heading mt-1 text-2xl font-semibold tabular-nums">{readChaptersCount}</p>
        </div>
        <div className="ky-surface rounded-2xl border px-4 py-3.5">
          <p className="ky-muted text-xs">{t('stats.historyEntries')}</p>
          <p className="ky-heading mt-1 text-2xl font-semibold tabular-nums">{totalHistoryCount}</p>
        </div>
        <div className="ky-surface rounded-2xl border px-4 py-3.5">
          <p className="ky-muted text-xs">{t('stats.offlineChapters')}</p>
          <p className="ky-heading mt-1 text-2xl font-semibold tabular-nums">{offlineCount}</p>
        </div>
      </section>

      {/* Historique de lecture */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="ky-muted text-sm font-medium">{t('updates.resumeSection')}</h2>
          {historyEntries.length > 0 && (
            <div className="flex items-center gap-2">
              {historyEntries.length >= 12 && (
                <button
                  type="button"
                  onClick={() => setShowAllHistory((v) => !v)}
                  className="ky-btn-secondary rounded-full px-3 py-1.5 text-xs font-medium"
                >
                  {showAllHistory ? t('updates.collapse') : t('updates.showAll')}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleClearAllHistory()}
                className="ky-btn-secondary inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium hover:text-[var(--ky-danger-text)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t('updates.clearHistory')}
              </button>
            </div>
          )}
        </div>

        {historyEntries.length === 0 ? (
          <div className="ky-surface flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-6">
            <p className="ky-soft text-sm">{t('updates.emptyHistory')}</p>
            <button
              type="button"
              onClick={() => navigate({ name: 'explore' })}
              className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium"
            >
              <Compass className="h-3.5 w-3.5" />
              {t('nav.explore')}
            </button>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {historyEntries.map((entry) => {
              const src = sourceMap.get(entry.sourceId);
              const menuKey = `hist:${entry.id}`;
              const isMenuOpen = contextMenu?.key === menuKey;
              return (
                <div
                  key={entry.id}
                  data-history-card={entry.mangaId}
                  onContextMenu={(e) =>
                    openMenuFromPointer(e, {
                      kind: 'history',
                      key: menuKey,
                      entryId: entry.id,
                      mangaId: entry.mangaId,
                      sourceId: entry.sourceId,
                      title: entry.mangaTitle,
                    })
                  }
                  className="ky-card flex items-center gap-3 rounded-2xl p-3"
                >
                  <button
                    type="button"
                    onClick={() =>
                      navigate({
                        name: 'manga',
                        mangaId: entry.mangaId,
                        sourceId: entry.sourceId,
                      })
                    }
                    className="h-20 w-14 shrink-0 overflow-hidden rounded-lg bg-[var(--ky-surface-2)]"
                  >
                    <AntiHotlinkImage
                      src={entry.coverUrl}
                      referer={src?.baseUrl}
                      alt={entry.mangaTitle}
                      className="h-full w-full object-cover"
                    />
                  </button>

                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() =>
                        navigate({
                          name: 'manga',
                          mangaId: entry.mangaId,
                          sourceId: entry.sourceId,
                        })
                      }
                      className="ky-heading block truncate text-left text-sm font-medium transition-colors hover:text-[var(--ky-accent-text)]"
                    >
                      {entry.mangaTitle}
                    </button>
                    <p className="ky-muted truncate text-xs">{entry.chapterTitle}</p>
                    <p className="ky-soft mt-1 text-[11px] tabular-nums">
                      {t('updates.pageProgress', { page: entry.pageIndex + 1 })}
                      {entry.totalPages > 0 ? ` / ${entry.totalPages}` : ''} ·{' '}
                      {formatDate(entry.readAt)}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        navigate({
                          name: 'reader',
                          mangaId: entry.mangaId,
                          chapterId: entry.chapterId,
                        })
                      }
                      className="ky-btn-primary shrink-0 rounded-full p-2.5"
                      title={t('updates.resumeBtn')}
                      aria-label={t('updates.resumeBtn')}
                    >
                      <Play className="h-4 w-4 fill-current" />
                    </button>
                    <button
                      type="button"
                      data-history-menu-btn={entry.mangaId}
                      aria-label={t('updates.moreActions')}
                      aria-haspopup="menu"
                      aria-expanded={isMenuOpen}
                      title={t('updates.moreActions')}
                      onClick={(e) =>
                        toggleMenuFromButton(e, {
                          kind: 'history',
                          key: menuKey,
                          entryId: entry.id,
                          mangaId: entry.mangaId,
                          sourceId: entry.sourceId,
                          title: entry.mangaTitle,
                        })
                      }
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                        isMenuOpen
                          ? 'bg-[var(--ky-surface-hover)] text-[var(--ky-text-heading)]'
                          : 'ky-soft hover:bg-[var(--ky-surface-2)] hover:text-[var(--ky-text-heading)]'
                      }`}
                    >
                      <MoreVertical className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Nouveaux chapitres détectés */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="ky-muted text-sm font-medium tabular-nums">
            {t('updates.newChaptersSection', { count: totalNewChaptersCount })}
          </h2>
          {totalNewChaptersCount > 0 && (
            <div className="flex items-center gap-2">
              {totalNewChaptersCount > 60 && (
                <button
                  type="button"
                  onClick={() => setShowAllNew((v) => !v)}
                  className="ky-btn-secondary rounded-full px-3 py-1.5 text-xs font-medium"
                >
                  {showAllNew ? t('updates.collapse') : t('updates.showAll')}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleDismissNewFlags()}
                className="ky-btn-secondary inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                {t('updates.markAllSeen')}
              </button>
            </div>
          )}
        </div>

        {newChapters.length === 0 ? (
          <div className="ky-surface ky-soft rounded-2xl border px-4 py-6 text-sm">
            {t('updates.emptyNew')}
          </div>
        ) : (
          <div className="ky-surface divide-y divide-[var(--ky-border)] overflow-hidden rounded-2xl border">
            {newChapters.map((ch) => {
              const m = mangaMap.get(ch.mangaId);
              const s = sourceMap.get(ch.sourceId);
              const menuKey = `ch:${ch.id}`;
              const isMenuOpen = contextMenu?.key === menuKey;
              return (
                <div
                  key={ch.id}
                  data-new-chapter-row={ch.id}
                  onContextMenu={(e) =>
                    openMenuFromPointer(e, {
                      kind: 'chapter',
                      key: menuKey,
                      chapterId: ch.id,
                      mangaId: ch.mangaId,
                      sourceId: ch.sourceId,
                      title: m?.title ?? t('common.series'),
                    })
                  }
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--ky-surface-hover)] sm:gap-4"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="h-12 w-9 shrink-0 overflow-hidden rounded-md bg-[var(--ky-surface-2)]">
                      <AntiHotlinkImage
                        src={m?.coverUrl}
                        referer={s?.baseUrl}
                        alt={m?.title ?? ''}
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          navigate({ name: 'manga', mangaId: ch.mangaId, sourceId: ch.sourceId })
                        }
                        className="ky-heading block truncate text-left text-sm font-medium transition-colors hover:text-[var(--ky-accent-text)]"
                      >
                        {m?.title ?? t('common.series')}
                      </button>
                      <p className="ky-muted truncate text-xs">
                        {ch.title} {s ? `· ${s.name}` : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        navigate({ name: 'reader', mangaId: ch.mangaId, chapterId: ch.id })
                      }
                      className="ky-btn-primary shrink-0 rounded-full px-4 py-1.5 text-xs font-semibold"
                    >
                      {t('common.read')}
                    </button>
                    <button
                      type="button"
                      data-chapter-menu-btn={ch.id}
                      aria-label={t('updates.moreActions')}
                      aria-haspopup="menu"
                      aria-expanded={isMenuOpen}
                      title={t('updates.moreActions')}
                      onClick={(e) =>
                        toggleMenuFromButton(e, {
                          kind: 'chapter',
                          key: menuKey,
                          chapterId: ch.id,
                          mangaId: ch.mangaId,
                          sourceId: ch.sourceId,
                          title: m?.title ?? t('common.series'),
                        })
                      }
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
                        isMenuOpen
                          ? 'bg-[var(--ky-surface-2)] text-[var(--ky-text-heading)]'
                          : 'ky-soft hover:bg-[var(--ky-surface-2)] hover:text-[var(--ky-text-heading)]'
                      }`}
                    >
                      <MoreVertical className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Menu contextuel / actions rapides (clic droit ou bouton ⋮) */}
      {contextMenu && menuPosition && (
        <div
          ref={menuRef}
          role="menu"
          data-updates-context-menu="true"
          style={{ left: `${menuPosition.left}px`, top: `${menuPosition.top}px` }}
          className="ky-dropdown-panel fixed z-50 w-[248px] rounded-2xl p-1.5 backdrop-blur-xl"
        >
          <p className="ky-soft truncate px-3 pb-1.5 pt-1 text-[11px] font-medium">
            {contextMenu.title}
          </p>

          {contextMenu.kind === 'history' ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetMangaId = contextMenu.mangaId;
                  const targetSourceId = contextMenu.sourceId;
                  setContextMenu(null);
                  navigate({
                    name: 'manga',
                    mangaId: targetMangaId,
                    ...(targetSourceId ? { sourceId: targetSourceId } : {}),
                  });
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--ky-text)] transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="truncate">{t('updates.openManga')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleRemoveHistoryEntry(contextMenu.entryId)}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--ky-danger-text)] transition-colors hover:bg-[var(--ky-danger-bg)]"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t('updates.removeFromHistory')}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleDismissSingleChapter(contextMenu.chapterId)}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--ky-text)] transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
              >
                <Check className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="truncate">{t('updates.dismissChapter')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleDismissMangaUpdates(contextMenu.mangaId)}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--ky-danger-text)] transition-colors hover:bg-[var(--ky-danger-bg)]"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{t('updates.dismissMangaUpdates')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const targetMangaId = contextMenu.mangaId;
                  const targetSourceId = contextMenu.sourceId;
                  setContextMenu(null);
                  navigate({
                    name: 'manga',
                    mangaId: targetMangaId,
                    ...(targetSourceId ? { sourceId: targetSourceId } : {}),
                  });
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-[var(--ky-text)] transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
              >
                <BookOpen className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="truncate">{t('updates.openManga')}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
