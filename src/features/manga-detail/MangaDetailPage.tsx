import { useLiveQuery } from 'dexie-react-hooks';
import {
  ArrowLeft,
  ArrowUpDown,
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  HardDrive,
  Heart,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { navigate, getLastNonReaderRoute, replaceHashSilently } from '@/src/app/router';
import { AntiHotlinkImage } from '@/src/components/AntiHotlinkImage';
import { CloudflareBanner } from '@/src/components/CloudflareBanner';
import { CustomSelect } from '@/src/components/CustomSelect';
import { SourceIcon } from '@/src/components/SourceIcon';
import { DEFAULT_APP_SETTINGS, db, normalizeMangaKey } from '@/src/core/db/db';
import {
  addCustomCategory,
  markChaptersReadState,
  saveMangaDetails,
  setMangaCategories,
  setPreferredSource,
  syncSourceChapters,
  toggleFavoriteManga,
  upsertMangaFromCatalogueItem,
} from '@/src/core/db/mangaRepository';
import { runWithAutoCloudflarePopup } from '@/src/core/extension/cfAutoVerify';
import { useTranslation } from '@/src/core/i18n';
import {
  downloadChapterOffline,
  formatBytes,
  removeAllOfflineChaptersForManga,
  removeOfflineChapter,
} from '@/src/core/offline/offlineCache';
import { sortChaptersDesc } from '@/src/core/parser/chapterOrder';
import { parserEngine } from '@/src/core/parser/engine';
import { CloudflareChallengeError } from '@/src/core/parser/httpClient';
import type { ChapterEntity, LibraryStatus } from '@/src/core/types/manga';

const LIBRARY_STATUS_KEYS: LibraryStatus[] = [
  'reading',
  'plan_to_read',
  'completed',
  'on_hold',
  'dropped',
];

const MAX_COLLAPSED_GENRES = 8;

export function MangaDetailPage({
  mangaId,
  initialSourceId,
}: {
  mangaId: string;
  initialSourceId?: string;
}) {
  const { t, formatDate } = useTranslation();
  const mangaQuery = useLiveQuery(
    async () => ({ id: mangaId, entity: (await db.mangas.get(mangaId)) ?? null }),
    [mangaId],
  );
  const mangaLoading = !mangaQuery || mangaQuery.id !== mangaId;
  const manga = !mangaLoading ? (mangaQuery.entity ?? undefined) : undefined;
  const links =
    useLiveQuery(() => db.mangaSources.where('mangaId').equals(mangaId).toArray(), [mangaId], []) ??
    [];
  const allSources = useLiveQuery(() => db.sources.toArray(), [], []) ?? [];
  const settings = useLiveQuery(() => db.settings.get('default'), [], DEFAULT_APP_SETTINGS);
  const customCategories = settings?.customCategories ?? [];
  const [newCatInput, setNewCatInput] = useState('');
  const [selectedSourceOverride, setSelectedSourceOverride] = useState<string | undefined>(
    initialSourceId,
  );

  useEffect(() => {
    setSelectedSourceOverride(initialSourceId);
  }, [mangaId, initialSourceId]);

  const activeSourceId =
    selectedSourceOverride && links.some((l) => l.sourceId === selectedSourceOverride)
      ? selectedSourceOverride
      : manga?.preferredSourceId && links.some((l) => l.sourceId === manga.preferredSourceId)
        ? manga.preferredSourceId
        : (links[0]?.sourceId ?? '');

  const expectedChaptersKey = `${mangaId}::${activeSourceId}`;
  const chaptersQuery = useLiveQuery(
    async () => ({
      key: expectedChaptersKey,
      rows: activeSourceId
        ? await db.chapters.where('[mangaId+sourceId]').equals([mangaId, activeSourceId]).toArray()
        : [],
    }),
    [mangaId, activeSourceId],
  );
  const chaptersFresh = Boolean(chaptersQuery && chaptersQuery.key === expectedChaptersKey);
  const chapters = chaptersFresh ? chaptersQuery!.rows : [];

  const sourceMap = useMemo(() => new Map(allSources.map((s) => [s.id, s])), [allSources]);
  const activeSource = activeSourceId ? sourceMap.get(activeSourceId) : undefined;
  const activeLink = links.find((l) => l.sourceId === activeSourceId);

  const offlineEntries =
    useLiveQuery(
      () => db.offlineChapters.where('mangaId').equals(mangaId).toArray(),
      [mangaId],
      [],
    ) ?? [];
  const activeSourceOfflineEntries = useMemo(
    () =>
      activeSourceId
        ? offlineEntries.filter((o) => o.sourceId === activeSourceId)
        : offlineEntries,
    [offlineEntries, activeSourceId],
  );
  const offlineByChapterId = useMemo(
    () => new Map(activeSourceOfflineEntries.map((o) => [o.chapterId, o])),
    [activeSourceOfflineEntries],
  );

  const [syncing, setSyncing] = useState(false);
  const [matchingOtherSources, setMatchingOtherSources] = useState(false);
  const [syncError, setSyncError] = useState<
    | { kind: 'cloudflare'; url: string; probeUrl?: string }
    | { kind: 'error'; message: string }
    | null
  >(null);
  const [chapterQuery, setChapterQuery] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [sortDesc, setSortDesc] = useState(true);
  const [downloadingProgress, setDownloadingProgress] = useState<
    Record<string, { done: number; total: number }>
  >({});
  const [batchDownloading, setBatchDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [descExpanded, setDescExpanded] = useState(false);
  const [descCanExpand, setDescCanExpand] = useState(false);
  const [genresExpanded, setGenresExpanded] = useState(false);
  const descRef = useRef<HTMLParagraphElement | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const autoFetchedKeyRef = useRef<string>('');

  const cleanDescription = useMemo(
    () => (manga?.description ?? '').replace(/\n{3,}/g, '\n\n').trim(),
    [manga?.description],
  );

  useEffect(() => {
    setDescExpanded(false);
    setGenresExpanded(false);
  }, [mangaId]);

  useEffect(() => {
    if (!cleanDescription) {
      setDescCanExpand(false);
      return;
    }
    const heuristic = cleanDescription.length > 260 || cleanDescription.split('\n').length > 4;
    if (descExpanded) return;

    const measure = () => {
      const el = descRef.current;
      if (!el) {
        setDescCanExpand(heuristic);
        return;
      }
      setDescCanExpand(el.scrollHeight > el.clientHeight + 2 || heuristic);
    };

    measure();
    const el = descRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [cleanDescription, descExpanded]);

  useEffect(() => {
    return () => {
      batchAbortRef.current?.abort();
    };
  }, []);

  async function refreshFromActiveSource() {
    if (!activeSource || !activeLink) return;
    setSyncing(true);
    setSyncError(null);
    try {
      const { details, parsedChapters } = await runWithAutoCloudflarePopup(async () => {
        const fetchedDetails = await parserEngine.getMangaDetails(
          activeSource.resolvedConfig,
          activeLink.sourceMangaUrl,
        );
        const fetchedChapters = await parserEngine.getChapters(
          activeSource.resolvedConfig,
          fetchedDetails.url || activeLink.sourceMangaUrl,
          fetchedDetails.rawHtml,
          fetchedDetails.rawJson,
        );
        return { details: fetchedDetails, parsedChapters: fetchedChapters };
      });
      await saveMangaDetails(mangaId, activeSource.id, details);
      await syncSourceChapters(mangaId, activeSource.id, parsedChapters);
    } catch (err) {
      if (err instanceof CloudflareChallengeError) {
        setSyncError({ kind: 'cloudflare', url: err.url, probeUrl: err.requestUrl });
      } else {
        setSyncError({
          kind: 'error',
          message: err instanceof Error ? err.message : t('manga.loadChaptersError'),
        });
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleDownloadSingleChapter(
    chapter: ChapterEntity,
    signal?: AbortSignal,
  ): Promise<'ok' | 'aborted' | 'cloudflare' | 'error'> {
    if (!activeSource) return 'error';
    setDownloadError(null);
    setDownloadingProgress((prev) => ({ ...prev, [chapter.id]: { done: 0, total: 0 } }));
    try {
      await runWithAutoCloudflarePopup(() =>
        downloadChapterOffline(
          chapter,
          activeSource,
          (prog) => {
            setDownloadingProgress((prev) => ({
              ...prev,
              [chapter.id]: { done: prog.completedPages, total: prog.totalPages },
            }));
          },
          signal,
        ),
      );
      return 'ok';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'aborted';
      }
      if (err instanceof CloudflareChallengeError) {
        setSyncError({ kind: 'cloudflare', url: err.url, probeUrl: err.requestUrl });
        return 'cloudflare';
      }
      setDownloadError(err instanceof Error ? err.message : t('manga.downloadFailed'));
      return 'error';
    } finally {
      setDownloadingProgress((prev) => {
        const next = { ...prev };
        delete next[chapter.id];
        return next;
      });
    }
  }

  const canonicalDescChapters = useMemo(() => sortChaptersDesc(chapters), [chapters]);

  async function handleDownloadUnreadChapters() {
    if (!activeSource || batchDownloading) return;
    const targets = [...canonicalDescChapters]
      .reverse()
      .filter((c) => !c.read && !offlineByChapterId.has(c.id));
    if (targets.length === 0) return;

    const controller = new AbortController();
    batchAbortRef.current = controller;
    setBatchDownloading(true);
    setDownloadError(null);
    try {
      for (const ch of targets) {
        if (controller.signal.aborted) break;
        const outcome = await handleDownloadSingleChapter(ch, controller.signal);
        if (outcome === 'cloudflare' || outcome === 'aborted') break;
      }
    } finally {
      batchAbortRef.current = null;
      setBatchDownloading(false);
    }
  }

  useEffect(() => {
    if (!activeSource || !activeLink || !chaptersFresh) return;
    const key = `${mangaId}::${activeSource.id}`;
    if (autoFetchedKeyRef.current === key) return;
    if (chapters.length === 0) {
      autoFetchedKeyRef.current = key;
      void refreshFromActiveSource();
    }
  }, [mangaId, activeSource?.id, activeLink?.sourceMangaUrl, chaptersFresh, chapters.length]);

  async function handleFindOtherSources() {
    if (!manga) return;
    setMatchingOtherSources(true);
    try {
      const linkedIds = new Set(links.map((l) => l.sourceId));
      const candidates = allSources.filter((s) => s.enabled && !linkedIds.has(s.id));
      await Promise.all(
        candidates.map(async (src) => {
          try {
            const res = await parserEngine.search(src.resolvedConfig, manga.title, 1);
            for (const item of res.items) {
              if (normalizeMangaKey(item.title) === manga.normalizedKey) {
                await upsertMangaFromCatalogueItem(item);
                break;
              }
            }
          } catch {
            // Ignore les erreurs individuelles des sources secondaires
          }
        }),
      );
    } finally {
      setMatchingOtherSources(false);
    }
  }

  const orderedChapters = useMemo(() => {
    const list = sortDesc ? canonicalDescChapters : [...canonicalDescChapters].reverse();
    const filteredUnread = onlyUnread ? list.filter((c) => !c.read) : list;
    if (!chapterQuery.trim()) return filteredUnread;
    const q = chapterQuery.trim().toLowerCase();
    return filteredUnread.filter((c) => c.title.toLowerCase().includes(q));
  }, [canonicalDescChapters, sortDesc, onlyUnread, chapterQuery]);

  const resumeChapter = useMemo(() => {
    if (canonicalDescChapters.length === 0) return undefined;
    const ascending = [...canonicalDescChapters].reverse();
    return ascending.find((c) => !c.read) ?? ascending[ascending.length - 1];
  }, [canonicalDescChapters]);

  if (mangaLoading) {
    return (
      <div className="ky-muted flex items-center justify-center gap-2 py-24 text-sm">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--ky-accent-text)]" />
      </div>
    );
  }

  if (!manga) {
    return (
      <div className="ky-muted py-20 text-center text-sm">
        {t('manga.notFound')}{' '}
        <button
          type="button"
          onClick={() => navigate({ name: 'explore' })}
          className="ky-accent-text font-medium underline"
        >
          {t('manga.exploreSources')}
        </button>
      </div>
    );
  }

  const handleBackNavigation = () => {
    const fallback = getLastNonReaderRoute();
    if (fallback.name !== 'manga' && fallback.name !== 'reader') {
      navigate(fallback);
      return;
    }
    navigate(manga.favorite ? { name: 'library' } : { name: 'explore', sourceId: activeSourceId || undefined });
  };

  const visibleGenres =
    genresExpanded || manga.genres.length <= MAX_COLLAPSED_GENRES
      ? manga.genres
      : manga.genres.slice(0, MAX_COLLAPSED_GENRES);
  const hiddenGenresCount = Math.max(0, manga.genres.length - MAX_COLLAPSED_GENRES);

  return (
    <div className="space-y-5">
      <button
        type="button"
        onClick={handleBackNavigation}
        className="ky-muted inline-flex items-center gap-1.5 text-xs font-medium transition-colors hover:text-[var(--ky-text-heading)]"
      >
        <ArrowLeft className="h-4 w-4 stroke-[1.75]" />
        {t('common.back')}
      </button>

      {/* En-tête fiche manga */}
      <section className="ky-surface rounded-3xl border p-5 sm:p-6">
        <div className="flex flex-col gap-5 md:flex-row md:gap-6">
          <div className="mx-auto h-64 w-44 shrink-0 overflow-hidden rounded-2xl border border-[var(--ky-border-strong)] bg-[var(--ky-surface-2)] md:mx-0 md:h-72 md:w-48">
            <AntiHotlinkImage
              src={manga.coverUrl}
              referer={activeSource?.baseUrl}
              alt={manga.title}
              className="h-full w-full object-cover"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full border px-3 py-0.5 text-xs font-medium ${
                    manga.publicationStatus === 'completed'
                      ? 'ky-status-success'
                      : manga.publicationStatus === 'hiatus'
                        ? 'ky-status-warning'
                        : manga.publicationStatus === 'cancelled'
                          ? 'ky-status-danger'
                          : 'ky-status-info'
                  }`}
                >
                  {t(`pubStatus.${manga.publicationStatus}`)}
                </span>
                {manga.author && (
                  <span className="ky-muted text-xs">
                    {t('manga.author')}{' '}
                    <span className="ky-heading font-medium">{manga.author}</span>
                  </span>
                )}
                {manga.artist && manga.artist !== manga.author && (
                  <span className="ky-muted text-xs">
                    · {t('manga.artist')}{' '}
                    <span className="ky-heading font-medium">{manga.artist}</span>
                  </span>
                )}
              </div>

              <h1 className="ky-heading text-xl font-semibold tracking-tight sm:text-2xl lg:text-3xl">
                {manga.title}
              </h1>

              {manga.altTitles.length > 0 && (
                <p className="ky-soft line-clamp-1 text-xs">{manga.altTitles.join(' · ')}</p>
              )}
            </div>

            {manga.genres.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {visibleGenres.map((genre) => (
                  <span
                    key={genre}
                    className="ky-badge rounded-full px-2.5 py-0.5 text-xs font-normal"
                  >
                    {genre}
                  </span>
                ))}
                {!genresExpanded && hiddenGenresCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setGenresExpanded(true)}
                    className="ky-chip rounded-full px-2.5 py-0.5 text-xs font-medium"
                  >
                    {t('manga.moreGenres', { count: hiddenGenresCount })}
                  </button>
                )}
              </div>
            )}

            {cleanDescription && (
              <div className="max-w-3xl">
                <p
                  ref={descRef}
                  data-manga-synopsis="true"
                  className={`whitespace-pre-line text-sm leading-relaxed text-[var(--ky-text-secondary)] ${
                    descExpanded ? '' : 'line-clamp-4'
                  }`}
                >
                  {cleanDescription}
                </p>
                {(descCanExpand || descExpanded) && (
                  <button
                    type="button"
                    data-synopsis-toggle="true"
                    onClick={() => setDescExpanded((v) => !v)}
                    className="ky-accent-text mt-1.5 inline-flex items-center gap-1 text-xs font-medium hover:underline"
                  >
                    <ChevronDown
                      className={`h-3.5 w-3.5 transition-transform duration-150 ${
                        descExpanded ? 'rotate-180' : ''
                      }`}
                    />
                    <span>{t(descExpanded ? 'manga.showLess' : 'manga.showMore')}</span>
                  </button>
                )}
              </div>
            )}

            {/* Actions */}
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              {resumeChapter && (() => {
                const compactChapterLabel =
                  resumeChapter.chapterNumber !== null
                    ? `Ch. ${resumeChapter.chapterNumber}`
                    : resumeChapter.title;
                const actionLabel =
                  resumeChapter.lastPageRead > 0
                    ? `${t('updates.resumeBtn')} : ${compactChapterLabel}`
                    : t('manga.readAction', { title: compactChapterLabel });
                return (
                  <button
                    type="button"
                    data-resume-chapter-btn="true"
                    title={resumeChapter.title}
                    onClick={() =>
                      navigate({
                        name: 'reader',
                        mangaId: manga.id,
                        chapterId: resumeChapter.id,
                      })
                    }
                    className="ky-btn-primary inline-flex w-full max-w-full items-center justify-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold sm:w-auto sm:max-w-[260px]"
                  >
                    <Play className="h-4 w-4 shrink-0 fill-current" />
                    <span className="truncate">{actionLabel}</span>
                  </button>
                );
              })()}

              <button
                type="button"
                onClick={() =>
                  void toggleFavoriteManga(manga.id, !manga.favorite, manga.libraryStatus)
                }
                className={`inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium transition-all duration-200 ${
                  manga.favorite ? 'ky-chip-active' : 'ky-btn-secondary'
                }`}
              >
                <Heart
                  className={`h-4 w-4 stroke-[1.75] ${manga.favorite ? 'fill-current' : ''}`}
                />
                {manga.favorite ? t('manga.inLibrary') : t('manga.addToLibrary')}
              </button>

              {manga.favorite && (
                <CustomSelect
                  ariaLabel={t('library.title')}
                  value={manga.libraryStatus}
                  options={LIBRARY_STATUS_KEYS.map((key) => ({
                    value: key,
                    label: t(`libStatus.${key}`),
                  }))}
                  onChange={(val) =>
                    void toggleFavoriteManga(manga.id, true, val as LibraryStatus)
                  }
                />
              )}
            </div>

            {manga.favorite && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span className="ky-muted inline-flex items-center gap-1.5 text-xs font-medium">
                  <Tag className="h-3.5 w-3.5 stroke-[1.75]" />
                  {t('categories.label')}:
                </span>
                {customCategories.map((cat) => {
                  const activeCats = manga.categories ?? [];
                  const assigned = activeCats.some(
                    (c) => c.toLowerCase() === cat.toLowerCase(),
                  );
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        const next = assigned
                          ? activeCats.filter((c) => c.toLowerCase() !== cat.toLowerCase())
                          : [...activeCats, cat];
                        void setMangaCategories(manga.id, next);
                      }}
                      className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition-all duration-200 ${
                        assigned ? 'ky-chip-active' : 'ky-chip'
                      }`}
                    >
                      {cat}
                    </button>
                  );
                })}
                <form
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    const trimmed = newCatInput.trim();
                    if (!trimmed) return;
                    setNewCatInput('');
                    void (async () => {
                      await addCustomCategory(trimmed);
                      await setMangaCategories(manga.id, [...(manga.categories ?? []), trimmed]);
                    })();
                  }}
                  className="inline-flex items-center gap-1"
                >
                  <input
                    type="text"
                    value={newCatInput}
                    onChange={(e) => setNewCatInput(e.target.value)}
                    placeholder={t('categories.newPlaceholder')}
                    className="ky-input w-44 rounded-full px-3.5 py-1 text-xs"
                  />
                  <button
                    type="submit"
                    disabled={!newCatInput.trim()}
                    title={t('categories.addBtn')}
                    className="ky-btn-secondary inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium disabled:opacity-40"
                  >
                    <Plus className="h-3 w-3" />
                    {t('categories.addBtn')}
                  </button>
                </form>
              </div>
            )}

            {/* Menu déroulant changement de source */}
            <div className="ky-surface-2 flex flex-wrap items-center gap-2 rounded-2xl p-2.5 sm:gap-2.5">
              <div className="ky-muted flex items-center gap-1.5 text-xs font-medium">
                <Layers className="h-4 w-4 stroke-[1.75]" />
                {t('manga.activeSource')}
              </div>
              <CustomSelect
                ariaLabel={t('manga.activeSource')}
                size="xs"
                value={activeSourceId}
                options={links.map((link) => {
                  const s = sourceMap.get(link.sourceId);
                  return {
                    value: link.sourceId,
                    label: s ? s.name : link.sourceId,
                    badge: s ? s.lang.toUpperCase() : undefined,
                    icon: s ? (
                      <SourceIcon
                        size="xs"
                        name={s.name}
                        iconUrl={s.resolvedConfig?.iconUrl}
                        baseUrl={s.baseUrl}
                      />
                    ) : undefined,
                  };
                })}
                onChange={(val) => {
                  autoFetchedKeyRef.current = '';
                  setSelectedSourceOverride(val);
                  replaceHashSilently({ name: 'manga', mangaId: manga.id, sourceId: val });
                  void setPreferredSource(manga.id, val);
                }}
              />

              <button
                type="button"
                onClick={() => void refreshFromActiveSource()}
                disabled={syncing}
                className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {t('common.refresh')}
              </button>

              <button
                type="button"
                onClick={() => void handleFindOtherSources()}
                disabled={matchingOtherSources}
                className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium"
              >
                {matchingOtherSources ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {t('manga.findOtherSources')}
              </button>
              {activeLink?.sourceMangaUrl && (
                <a
                  href={activeLink.sourceMangaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {t('manga.openOnWebsite')}
                </a>
              )}
            </div>
          </div>
        </div>
      </section>

      {syncError?.kind === 'cloudflare' && activeSource && (
        <CloudflareBanner
          sourceName={activeSource.name}
          url={syncError.url}
          probeUrl={syncError.probeUrl}
          onRetry={() => void refreshFromActiveSource()}
        />
      )}

      {(syncError?.kind === 'error' || downloadError) && (
        <div className="ky-status-danger rounded-xl border p-3.5 text-sm">
          {downloadError ?? (syncError?.kind === 'error' ? syncError.message : '')}
        </div>
      )}

      {/* Liste des chapitres */}
      <section className="ky-surface space-y-3 rounded-2xl border p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <BookOpen className="ky-muted h-4 w-4 stroke-[1.75]" />
            <h2 className="ky-heading text-sm font-semibold tabular-nums">
              {t('manga.chaptersTitle', { count: chapters.length })}
            </h2>
            {offlineEntries.length > 0 && (
              <span className="ky-status-success inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium tabular-nums">
                <HardDrive className="h-3 w-3" />
                {t('manga.offlineCount', { count: activeSourceOfflineEntries.length })}
              </span>
            )}
            {activeSourceOfflineEntries.length > 0 && (
              <button
                type="button"
                data-remove-all-offline="true"
                onClick={() => void removeAllOfflineChaptersForManga(manga.id, activeSourceId || undefined)}
                className="ky-status-danger inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-85"
              >
                <Trash2 className="h-3 w-3" />
                {t('manga.removeAllOffline', { count: activeSourceOfflineEntries.length })}
              </button>
            )}
            {syncing && <Loader2 className="ky-muted h-4 w-4 animate-spin" />}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={chapterQuery}
              onChange={(e) => setChapterQuery(e.target.value)}
              placeholder={t('manga.filterChapter')}
              className="ky-input w-full rounded-full px-3.5 py-1.5 text-xs sm:w-44"
            />
            <button
              type="button"
              onClick={() => setOnlyUnread((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all duration-200 ${
                onlyUnread ? 'ky-chip-active' : 'ky-btn-secondary'
              }`}
            >
              {t('manga.unreadOnly')}
            </button>
            <button
              type="button"
              onClick={() => setSortDesc((v) => !v)}
              className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium"
            >
              <ArrowUpDown className="h-3.5 w-3.5" />
              {sortDesc ? t('manga.sortNewest') : t('manga.sortOldest')}
            </button>
            {activeSource && chapters.some((c) => !c.read && !offlineByChapterId.has(c.id)) && (
              <button
                type="button"
                onClick={() => {
                  if (batchDownloading) {
                    batchAbortRef.current?.abort();
                  } else {
                    void handleDownloadUnreadChapters();
                  }
                }}
                className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium"
              >
                {batchDownloading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    {t('manga.cancelDownload')}
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    {t('manga.downloadUnread')}
                  </>
                )}
              </button>
            )}
            {chapters.length > 0 && activeSource && (
              <button
                type="button"
                onClick={() =>
                  void markChaptersReadState(
                    manga.id,
                    activeSource.id,
                    chapters.map((c) => c.id),
                    chapters.some((c) => !c.read),
                  )
                }
                className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium"
              >
                <CheckCheck className="h-3.5 w-3.5" />
                {chapters.some((c) => !c.read) ? t('manga.markAllRead') : t('manga.markAllUnread')}
              </button>
            )}
          </div>
        </div>

        {orderedChapters.length === 0 && !syncing ? (
          <p className="ky-soft py-6 text-center text-sm">{t('manga.noChapters')}</p>
        ) : (
          <div className="divide-y divide-[var(--ky-border)] overflow-hidden rounded-xl border border-[var(--ky-border)] bg-[var(--ky-surface-2)]">
            {orderedChapters.map((chapter) => (
              <div
                key={chapter.id}
                className={`flex items-center justify-between gap-2 px-3.5 py-2.5 transition-colors hover:bg-[var(--ky-surface-hover)] sm:gap-4 ${
                  chapter.read ? 'opacity-60' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() =>
                    navigate({ name: 'reader', mangaId: manga.id, chapterId: chapter.id })
                  }
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="ky-heading truncate text-xs font-medium sm:text-[13px]">
                      {chapter.title}
                    </span>
                    {chapter.isNew && !chapter.read && (
                      <span className="ky-accent-badge rounded px-1.5 py-0.5 text-[10px] font-medium">
                        {t('common.new')}
                      </span>
                    )}
                    {chapter.lastPageRead > 0 && !chapter.read && (
                      <span className="ky-accent-text font-mono text-[11px] font-medium tabular-nums">
                        {t('updates.pageProgress', { page: chapter.lastPageRead + 1 })}
                        {chapter.totalPages > 0 ? `/${chapter.totalPages}` : ''}
                      </span>
                    )}
                  </div>
                  {chapter.publishedAt && (
                    <p className="ky-soft mt-0.5 text-[11px] tabular-nums">
                      {formatDate(chapter.publishedAt, {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </p>
                  )}
                </button>

                <div className="flex shrink-0 items-center gap-1">
                  {activeSource && (
                    <>
                      {(() => {
                        const dl = downloadingProgress[chapter.id];
                        const offline = offlineByChapterId.get(chapter.id);
                        if (dl) {
                          return (
                            <span
                              className="ky-badge inline-flex h-7 items-center gap-1 rounded-md px-2 font-mono text-[11px] tabular-nums"
                              title={t('manga.downloadingOffline')}
                            >
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              {dl.total > 0 ? `${dl.done}/${dl.total}` : '...'}
                            </span>
                          );
                        }
                        if (offline) {
                          return (
                            <button
                              type="button"
                              title={t('manga.removeOffline', {
                                size: formatBytes(offline.totalBytes),
                              })}
                              onClick={() => void removeOfflineChapter(chapter.id)}
                              className="ky-status-success group inline-flex h-7 items-center gap-1 rounded-md border px-2 font-mono text-[11px] font-medium tabular-nums transition-colors hover:opacity-85"
                            >
                              <HardDrive className="h-3.5 w-3.5 group-hover:hidden" />
                              <Trash2 className="hidden h-3.5 w-3.5 group-hover:block" />
                              <span className="hidden sm:inline">
                                {formatBytes(offline.totalBytes)}
                              </span>
                            </button>
                          );
                        }
                        return (
                          <button
                            type="button"
                            title={t('manga.downloadOffline')}
                            aria-label={t('manga.downloadOffline')}
                            onClick={() => void handleDownloadSingleChapter(chapter)}
                            className="ky-muted inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
                          >
                            <Download className="h-4 w-4 stroke-[1.75]" />
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        title={t('manga.markUpToHere')}
                        aria-label={t('manga.markUpToHere')}
                        onClick={() => {
                          const idx = canonicalDescChapters.findIndex((c) => c.id === chapter.id);
                          const toMark =
                            idx >= 0
                              ? canonicalDescChapters.slice(idx).map((c) => c.id)
                              : [chapter.id];
                          void markChaptersReadState(manga.id, activeSource.id, toMark, true);
                        }}
                        className="ky-muted inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
                      >
                        <Check className="h-4 w-4 stroke-[1.75]" />
                      </button>
                      <button
                        type="button"
                        title={chapter.read ? t('manga.markUnread') : t('manga.markRead')}
                        aria-label={chapter.read ? t('manga.markUnread') : t('manga.markRead')}
                        onClick={() =>
                          void markChaptersReadState(
                            manga.id,
                            activeSource.id,
                            [chapter.id],
                            !chapter.read,
                          )
                        }
                        className="ky-muted inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
                      >
                        {chapter.read ? (
                          <EyeOff className="h-4 w-4 stroke-[1.75]" />
                        ) : (
                          <Eye className="h-4 w-4 stroke-[1.75]" />
                        )}
                      </button>
                    </>
                  )}
                  {chapter.sourceChapterUrl && (
                    <a
                      href={chapter.sourceChapterUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      title={t('manga.openChapterOnWebsite')}
                      aria-label={t('manga.openChapterOnWebsite')}
                      className="ky-muted inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--ky-surface-hover)] hover:text-[var(--ky-text-heading)]"
                    >
                      <ExternalLink className="h-4 w-4 stroke-[1.75]" />
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
