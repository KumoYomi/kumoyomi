import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Compass,
  FileJson,
  FolderGit2,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { type ChangeEvent, type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '@/src/app/router';
import { AntiHotlinkImage } from '@/src/components/AntiHotlinkImage';
import { CloudflareBanner } from '@/src/components/CloudflareBanner';
import { CustomSelect } from '@/src/components/CustomSelect';
import { SourceIcon } from '@/src/components/SourceIcon';
import { db } from '@/src/core/db/db';
import {
  checkGlobalOriginPermission,
  checkOriginPermission,
  clearSiteTabProxied,
  isExtensionContext,
  isSiteTabProxied,
  onHostPermissionsChanged,
  requestBatchOriginPermissions,
  requestOriginPermission,
  requestRepositoryOriginPermission,
} from '@/src/core/extension/browserBridge';
import { runWithAutoCloudflarePopup } from '@/src/core/extension/cfAutoVerify';
import { useTranslation } from '@/src/core/i18n';
import { revokeScopeBlobUrls } from '@/src/core/image-loader/blobImageLoader';
import { parserEngine } from '@/src/core/parser/engine';
import { CloudflareChallengeError } from '@/src/core/parser/httpClient';
import {
  createInstalledSourceMatcher,
  importSelectedKeiyoushiSources,
  KEIYOUSHI_DEFAULT_REPO_URL,
  type KeiyoushiCatalogEntry,
  type KeiyoushiCatalogScanResult,
  parseKeiyoushiRepoUrl,
  scanKeiyoushiCatalog,
} from '@/src/core/parser/keiyoushiImporter';
import {
  importLocalJsonConfig,
  installSelectedJsonRepoSources,
  isManualLocalRepoId,
  type JsonRepoCatalogScanResult,
  KUMOYOMI_OFFICIAL_REPO_URL,
  refreshInstalledJsonRepoSources,
  removeRepository,
  removeSource,
  scanJsonRepositoryCatalog,
  setSourceEnabled,
  setSourceFavorite,
} from '@/src/core/parser/repositoryService';
import type { InstalledSourceRecord } from '@/src/core/types/manga';
import type {
  ParsedCataloguePage,
  ParsedChapterItem,
  ParsedMangaDetails,
  ParsedPageItem,
} from '@/src/core/types/source';

type TestResult =
  | { status: 'loading' }
  | { status: 'ok'; count: number; sampleTitle?: string }
  | { status: 'cloudflare'; url: string; probeUrl?: string }
  | { status: 'error'; message: string };

interface SourceInspectorPanelProps {
  source: InstalledSourceRecord;
  onClose: () => void;
}

function SourceInspectorPanel({ source, onClose }: SourceInspectorPanelProps) {
  const { t } = useTranslation();
  const [catMode, setCatMode] = useState<'popular' | 'latest' | 'search'>('popular');
  const [searchQuery, setSearchQuery] = useState('');
  const [catRunning, setCatRunning] = useState(false);
  const [catResult, setCatResult] = useState<{ ms: number; page: ParsedCataloguePage } | null>(null);
  const [catError, setCatError] = useState<string | null>(null);

  const [mangaUrl, setMangaUrl] = useState('');
  const [detailsRunning, setDetailsRunning] = useState(false);
  const [detailsResult, setDetailsResult] = useState<{
    ms: number;
    details: ParsedMangaDetails;
    chapters: ParsedChapterItem[];
  } | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  const [chapterUrl, setChapterUrl] = useState('');
  const [pagesRunning, setPagesRunning] = useState(false);
  const [pagesResult, setPagesResult] = useState<{ ms: number; pages: ParsedPageItem[] } | null>(
    null,
  );
  const [pagesError, setPagesError] = useState<string | null>(null);

  const previewScope = `inspector_${source.id}`;
  useEffect(() => {
    return () => {
      revokeScopeBlobUrls(previewScope);
    };
  }, [previewScope]);

  async function runCatalogueTest() {
    const permPromise = isExtensionContext() ? requestOriginPermission(source.baseUrl) : null;
    setCatRunning(true);
    setCatError(null);
    const t0 = performance.now();
    try {
      if (permPromise) await permPromise;
      const page = await runWithAutoCloudflarePopup(() => {
        if (catMode === 'latest') return parserEngine.getLatest(source.resolvedConfig, 1);
        if (catMode === 'search') {
          return parserEngine.search(source.resolvedConfig, searchQuery.trim() || 'a', 1);
        }
        return parserEngine.getPopular(source.resolvedConfig, 1);
      });
      setCatResult({ ms: Math.round(performance.now() - t0), page });
    } catch (err) {
      setCatError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setCatRunning(false);
    }
  }

  async function runDetailsTest(targetUrl = mangaUrl) {
    const clean = targetUrl.trim();
    if (!clean) return;
    setMangaUrl(clean);
    setDetailsRunning(true);
    setDetailsError(null);
    const t0 = performance.now();
    try {
      const data = await runWithAutoCloudflarePopup(async () => {
        const details = await parserEngine.getMangaDetails(source.resolvedConfig, clean);
        const chapters = await parserEngine.getChapters(
          source.resolvedConfig,
          details.url || clean,
          details.rawHtml,
          details.rawJson,
        );
        return { details, chapters };
      });
      setDetailsResult({ ms: Math.round(performance.now() - t0), ...data });
    } catch (err) {
      setDetailsError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setDetailsRunning(false);
    }
  }

  async function runPagesTest(targetUrl = chapterUrl) {
    const clean = targetUrl.trim();
    if (!clean) return;
    setChapterUrl(clean);
    setPagesRunning(true);
    setPagesError(null);
    const t0 = performance.now();
    try {
      const pages = await runWithAutoCloudflarePopup(() =>
        parserEngine.getChapterPages(source.resolvedConfig, clean),
      );
      setPagesResult({ ms: Math.round(performance.now() - t0), pages });
    } catch (err) {
      setPagesError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setPagesRunning(false);
    }
  }

  return (
    <div className="ky-surface-2 mt-3 space-y-4 rounded-xl border p-4 text-xs">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--ky-border)] pb-2">
        <span className="ky-heading flex items-center gap-2 font-semibold">
          <Wrench className="ky-muted h-3.5 w-3.5" />
          {t('sources.inspectorTitle')}
        </span>
        <button
          type="button"
          onClick={onClose}
          title={t('sources.inspectorClose')}
          aria-label={t('sources.inspectorClose')}
          className="ky-btn-secondary rounded-md p-1"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Step 1: Catalogue / Search */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <CustomSelect
            ariaLabel={t('sources.inspectorTitle')}
            size="xs"
            value={catMode}
            options={[
              { value: 'popular', label: t('sources.inspectorModePopular') },
              { value: 'latest', label: t('sources.inspectorModeLatest') },
              { value: 'search', label: t('sources.inspectorModeSearch') },
            ]}
            onChange={(val) => setCatMode(val as 'popular' | 'latest' | 'search')}
          />
          {catMode === 'search' && (
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('common.search')}
              className="ky-input w-44 rounded-lg px-2.5 py-1.5"
            />
          )}
          <button
            type="button"
            disabled={catRunning}
            onClick={() => void runCatalogueTest()}
            className="ky-btn-primary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-medium disabled:opacity-50"
          >
            {catRunning ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
            {t('sources.inspectorRunBtn')}
          </button>
          {catResult && (
            <span className="font-mono text-[11px] tabular-nums text-[var(--ky-success-text)]">
              {catResult.page.items.length} item(s) · {t('sources.inspectorDuration', { ms: catResult.ms })} ·{' '}
              {t('sources.inspectorHasNext', { val: String(catResult.page.hasNextPage) })}
            </span>
          )}
        </div>
        {catError && <p className="text-[var(--ky-danger-text)]">{catError}</p>}
        {catResult && catResult.page.items.length > 0 && (
          <div className="space-y-1">
            {catResult.page.items.slice(0, 3).map((item) => (
              <div
                key={item.url}
                className="ky-surface flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="ky-heading truncate font-medium">{item.title}</p>
                  <p className="ky-soft truncate font-mono text-[10px]">{item.url}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void runDetailsTest(item.url)}
                  className="ky-btn-secondary shrink-0 rounded-md px-2 py-1 text-[11px] font-medium"
                >
                  {t('sources.inspectorUseManga')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Step 2: Manga Details & Chapters */}
      <div className="space-y-2 border-t border-[var(--ky-border)] pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="url"
            value={mangaUrl}
            onChange={(e) => setMangaUrl(e.target.value)}
            placeholder={t('sources.inspectorMangaUrlPlaceholder')}
            className="ky-input min-w-[220px] flex-1 rounded-lg px-2.5 py-1.5 font-mono text-[11px]"
          />
          <button
            type="button"
            disabled={detailsRunning || !mangaUrl.trim()}
            onClick={() => void runDetailsTest()}
            className="ky-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-medium disabled:opacity-40"
          >
            {detailsRunning ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            {t('sources.inspectorRunBtn')}
          </button>
          {detailsResult && (
            <span className="font-mono text-[11px] tabular-nums text-[var(--ky-success-text)]">
              {t('sources.inspectorDetailsSection', { count: detailsResult.chapters.length })} ·{' '}
              {t('sources.inspectorDuration', { ms: detailsResult.ms })}
            </span>
          )}
        </div>
        {detailsError && <p className="text-[var(--ky-danger-text)]">{detailsError}</p>}
        {detailsResult && (
          <div className="ky-surface space-y-1.5 rounded-lg border p-2.5">
            <p className="text-[var(--ky-text-secondary)]">
              <strong className="ky-heading">{detailsResult.details.title}</strong> ·{' '}
              {detailsResult.details.status}
              {detailsResult.details.author ? ` · ${detailsResult.details.author}` : ''}
              {detailsResult.details.genres.length > 0
                ? ` · [${detailsResult.details.genres.slice(0, 4).join(', ')}]`
                : ''}
            </p>
            {detailsResult.chapters.slice(0, 3).map((ch) => (
              <div
                key={ch.url}
                className="ky-surface-2 flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1"
              >
                <div className="min-w-0 flex-1">
                  <p className="ky-heading truncate">{ch.title}</p>
                  <p className="ky-soft truncate font-mono text-[10px]">{ch.url}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void runPagesTest(ch.url)}
                  className="ky-btn-secondary shrink-0 rounded-md px-2 py-1 text-[11px] font-medium"
                >
                  {t('sources.inspectorUseChapter')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Step 3: Chapter Pages + Live Referer Preview */}
      <div className="space-y-2 border-t border-[var(--ky-border)] pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="url"
            value={chapterUrl}
            onChange={(e) => setChapterUrl(e.target.value)}
            placeholder={t('sources.inspectorChapterUrlPlaceholder')}
            className="ky-input min-w-[220px] flex-1 rounded-lg px-2.5 py-1.5 font-mono text-[11px]"
          />
          <button
            type="button"
            disabled={pagesRunning || !chapterUrl.trim()}
            onClick={() => void runPagesTest()}
            className="ky-btn-secondary inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-medium disabled:opacity-40"
          >
            {pagesRunning ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            {t('sources.inspectorRunBtn')}
          </button>
          {pagesResult && (
            <span className="font-mono text-[11px] tabular-nums text-[var(--ky-success-text)]">
              {t('sources.inspectorPagesCount', { count: pagesResult.pages.length })} ·{' '}
              {t('sources.inspectorDuration', { ms: pagesResult.ms })}
            </span>
          )}
        </div>
        {pagesError && <p className="text-[var(--ky-danger-text)]">{pagesError}</p>}
        {pagesResult && pagesResult.pages.length > 0 && (
          <div className="space-y-2">
            <ul className="ky-soft space-y-0.5 font-mono text-[10px]">
              {pagesResult.pages.slice(0, 3).map((p) => (
                <li key={p.index} className="truncate">
                  #{p.index + 1}: {p.imageUrl}
                </li>
              ))}
            </ul>
            <p className="ky-muted text-[11px] font-medium">
              {t('sources.inspectorPreviewLabel')}
            </p>
            <AntiHotlinkImage
              src={pagesResult.pages[0]!.imageUrl}
              referer={source.baseUrl}
              scopeId={previewScope}
              alt="Page 1"
              className="max-h-64 w-auto rounded-lg border border-[var(--ky-border)] object-contain"
              placeholderClassName="h-44 w-36 rounded-lg"
            />
          </div>
        )}
      </div>
    </div>
  );
}

const SOURCES_VIEW_STORAGE_KEY = 'kumoyomi:sources_view_mode';

function readStoredSourcesView(): 'list' | 'icons' {
  try {
    return localStorage.getItem(SOURCES_VIEW_STORAGE_KEY) === 'icons' ? 'icons' : 'list';
  } catch {
    return 'list';
  }
}

function formatHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return rawUrl;
  }
}

interface SourcesPageProps {
  initialRepoUrl?: string;
}

export function SourcesPage({ initialRepoUrl }: SourcesPageProps) {
  const { t } = useTranslation();
  const repositories = useLiveQuery(() => db.repositories.toArray(), [], []) ?? [];
  const sources = useLiveQuery(() => db.sources.toArray(), [], []) ?? [];

  const [repoUrlInput, setRepoUrlInput] = useState(initialRepoUrl ?? '');

  useEffect(() => {
    if (initialRepoUrl) {
      setRepoUrlInput(initialRepoUrl);
    }
  }, [initialRepoUrl]);
  const [addingRepo, setAddingRepo] = useState(false);
  const [refreshingRepoId, setRefreshingRepoId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pastedJson, setPastedJson] = useState('');
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});
  const [permissionsMap, setPermissionsMap] = useState<Record<string, boolean>>({});
  const [sourceQuery, setSourceQuery] = useState('');
  const [langFilter, setLangFilter] = useState<string>('all');
  const [sourceAgeFilter, setSourceAgeFilter] = useState<'all' | 'sfw' | 'nsfw'>('all');
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [sessionNonce, setSessionNonce] = useState(0);
  const [inspectingSourceId, setInspectingSourceId] = useState<string | null>(null);
  const [keiyoushiScan, setKeiyoushiScan] = useState<KeiyoushiCatalogScanResult | null>(null);
  const [jsonRepoScan, setJsonRepoScan] = useState<JsonRepoCatalogScanResult | null>(null);
  const [jsonRepoLangFilter, setJsonRepoLangFilter] = useState<string>('all');
  const [catalogScanKind, setCatalogScanKind] = useState<'keiyoushi' | 'json'>('keiyoushi');
  const [keiyoushiScanProgress, setKeiyoushiScanProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [keiyoushiSelected, setKeiyoushiSelected] = useState<Set<string>>(() => new Set());
  const [keiyoushiSearch, setKeiyoushiSearch] = useState('');
  const [keiyoushiFilter, setKeiyoushiFilter] = useState<'available' | 'installed' | 'all'>(
    'available',
  );
  const [keiyoushiAgeFilter, setKeiyoushiAgeFilter] = useState<'all' | 'sfw' | 'nsfw'>('all');
  const [keiyoushiSort, setKeiyoushiSort] = useState<'compat' | 'name-asc' | 'name-desc'>('compat');
  const [viewMode, setViewMode] = useState<'list' | 'icons'>(readStoredSourcesView);
  const [keiyoushiView, setKeiyoushiView] = useState<'list' | 'grid'>(() =>
    readStoredSourcesView() === 'icons' ? 'grid' : 'list',
  );

  function changeViewMode(nextMode: 'list' | 'icons') {
    setViewMode(nextMode);
    setKeiyoushiView(nextMode === 'icons' ? 'grid' : 'list');
    try {
      localStorage.setItem(SOURCES_VIEW_STORAGE_KEY, nextMode);
    } catch {
      // Ignore storage errors
    }
  }
  const [keiyoushiInstalling, setKeiyoushiInstalling] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const globalPermRef = useRef(true);

  const [permTick, setPermTick] = useState(0);

  useEffect(() => {
    if (!isExtensionContext()) return;
    const refreshGlobal = () => {
      void checkGlobalOriginPermission().then((ok) => {
        globalPermRef.current = ok;
      });
      setPermTick((n) => n + 1);
    };
    refreshGlobal();
    return onHostPermissionsChanged(refreshGlobal);
  }, []);

  const availableLangs = useMemo(
    () => Array.from(new Set(sources.map((s) => s.lang.toLowerCase()))).sort(),
    [sources],
  );

  const visibleSources = useMemo(() => {
    const q = sourceQuery.trim().toLowerCase();
    return sources.filter((s) => {
      if (langFilter !== 'all' && s.lang.toLowerCase() !== langFilter) return false;
      const isNsfw = Boolean(s.resolvedConfig?.nsfw ?? s.rawConfig?.nsfw);
      if (sourceAgeFilter === 'sfw' && isNsfw) return false;
      if (sourceAgeFilter === 'nsfw' && !isNsfw) return false;
      if (q && !s.name.toLowerCase().includes(q) && !s.baseUrl.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [sources, langFilter, sourceAgeFilter, sourceQuery]);

  useEffect(() => {
    let active = true;
    (async () => {
      const next: Record<string, boolean> = {};
      for (const src of sources) {
        next[src.id] = await checkOriginPermission(src.baseUrl);
      }
      if (active) setPermissionsMap(next);
    })();
    return () => {
      active = false;
    };
  }, [sources, permTick]);

  const isCatalogEntryInstalled = useMemo(
    () => createInstalledSourceMatcher(sources),
    [sources],
  );

  const hasActiveCatalog = Boolean(keiyoushiScan || jsonRepoScan);

  const jsonRepoLangs = useMemo(() => {
    if (!jsonRepoScan) return [];
    return Array.from(new Set(jsonRepoScan.entries.map((e) => e.lang.toLowerCase()))).sort();
  }, [jsonRepoScan]);

  const annotatedKeiyoushiEntries = useMemo<KeiyoushiCatalogEntry[]>(() => {
    if (keiyoushiScan) {
      return keiyoushiScan.entries.map((entry) => ({
        ...entry,
        alreadyInstalled: isCatalogEntryInstalled(entry),
      }));
    }
    if (jsonRepoScan) {
      return jsonRepoScan.entries.map((entry) => ({
        slug: entry.id,
        id: entry.id,
        name: entry.name,
        lang: entry.lang,
        baseUrl: entry.baseUrl,
        iconUrl: entry.iconUrl,
        nsfw: entry.nsfw,
        theme: entry.extendsId,
        compatible: true,
        compatReason: entry.extendsId ? 'supported_theme' : 'supported_recipe',
        alreadyInstalled: isCatalogEntryInstalled({ slug: entry.id, ...entry }),
      }));
    }
    return [];
  }, [keiyoushiScan, jsonRepoScan, isCatalogEntryInstalled]);

  const keiyoushiAvailableCount = useMemo(
    () =>
      annotatedKeiyoushiEntries.filter((e) => e.compatible && !e.alreadyInstalled).length,
    [annotatedKeiyoushiEntries],
  );

  const keiyoushiInstalledCount = useMemo(
    () => annotatedKeiyoushiEntries.filter((e) => e.alreadyInstalled).length,
    [annotatedKeiyoushiEntries],
  );

  useEffect(() => {
    if (!hasActiveCatalog) return;
    const selectableSlugs = new Set(
      annotatedKeiyoushiEntries
        .filter((e) => e.compatible && !e.alreadyInstalled)
        .map((e) => e.slug),
    );
    setKeiyoushiSelected((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const slug of prev) {
        if (selectableSlugs.has(slug)) {
          next.add(slug);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [hasActiveCatalog, annotatedKeiyoushiEntries]);

  const matchesKeiyoushiMeta = useMemo(() => {
    const q = keiyoushiSearch.trim().toLowerCase();
    return (entry: KeiyoushiCatalogEntry) => {
      if (jsonRepoScan && jsonRepoLangFilter !== 'all' && entry.lang.toLowerCase() !== jsonRepoLangFilter) {
        return false;
      }
      if (keiyoushiAgeFilter === 'sfw' && entry.nsfw) return false;
      if (keiyoushiAgeFilter === 'nsfw' && !entry.nsfw) return false;
      if (
        q &&
        !entry.name.toLowerCase().includes(q) &&
        !entry.baseUrl.toLowerCase().includes(q) &&
        !(entry.theme ?? '').toLowerCase().includes(q) &&
        !entry.slug.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    };
  }, [jsonRepoScan, jsonRepoLangFilter, keiyoushiSearch, keiyoushiAgeFilter]);

  const filteredKeiyoushiEntries = useMemo(() => {
    if (!hasActiveCatalog) return [];
    const list = annotatedKeiyoushiEntries.filter((entry) => {
      if (keiyoushiFilter === 'available' && (!entry.compatible || entry.alreadyInstalled)) {
        return false;
      }
      if (keiyoushiFilter === 'installed' && !entry.alreadyInstalled) return false;
      return matchesKeiyoushiMeta(entry);
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (keiyoushiSort === 'name-asc') {
        return a.name.localeCompare(b.name, 'fr');
      }
      if (keiyoushiSort === 'name-desc') {
        return b.name.localeCompare(a.name, 'fr');
      }
      const rank = (e: KeiyoushiCatalogEntry) =>
        e.compatible && !e.alreadyInstalled ? 0 : e.alreadyInstalled ? 1 : 2;
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return a.name.localeCompare(b.name, 'fr');
    });
    return sorted;
  }, [
    hasActiveCatalog,
    annotatedKeiyoushiEntries,
    keiyoushiFilter,
    keiyoushiSort,
    matchesKeiyoushiMeta,
  ]);

  const installedSearchMatches = useMemo(() => {
    if (keiyoushiFilter !== 'available' || !keiyoushiSearch.trim()) return [];
    return annotatedKeiyoushiEntries
      .filter((entry) => entry.alreadyInstalled && matchesKeiyoushiMeta(entry))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }, [
    annotatedKeiyoushiEntries,
    keiyoushiFilter,
    keiyoushiSearch,
    matchesKeiyoushiMeta,
  ]);

  const hasSelectableVisible = useMemo(
    () => filteredKeiyoushiEntries.some((e) => e.compatible && !e.alreadyInstalled),
    [filteredKeiyoushiEntries],
  );

  async function startKeiyoushiScan(rawUrl: string, langOverride?: string) {
    const normalized = rawUrl.trim();
    if (!normalized) return;
    const permPromise =
      isExtensionContext() && !globalPermRef.current
        ? requestRepositoryOriginPermission(normalized)
        : null;
    setRepoUrlInput(normalized);
    setAddingRepo(true);
    setFeedback(null);
    setCatalogScanKind('keiyoushi');
    setKeiyoushiScanProgress({ done: 0, total: 0 });
    try {
      if (permPromise) await permPromise;
      const scan = await scanKeiyoushiCatalog(
        normalized,
        (done, total) => {
          setKeiyoushiScanProgress({ done, total });
        },
        langOverride,
      );
      setJsonRepoScan(null);
      setKeiyoushiScan(scan);
      setRepoUrlInput(scan.target.canonicalRepoUrl);
      setKeiyoushiSearch('');
      setKeiyoushiFilter('available');
      // Pré-sélectionne rien par défaut pour un choix explicite propre
      setKeiyoushiSelected(new Set());
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : t('sources.repoAddError'),
      });
    } finally {
      setKeiyoushiScanProgress(null);
      setAddingRepo(false);
    }
  }

  async function startJsonRepoScan(rawUrl: string) {
    const normalized = rawUrl.trim();
    if (!normalized) return;
    const permPromise =
      isExtensionContext() && !globalPermRef.current
        ? requestRepositoryOriginPermission(normalized)
        : null;
    setRepoUrlInput(normalized);
    setAddingRepo(true);
    setFeedback(null);
    setCatalogScanKind('json');
    setKeiyoushiScanProgress({ done: 0, total: 0 });
    try {
      if (permPromise) await permPromise;
      const scan = await scanJsonRepositoryCatalog(normalized, (done, total) => {
        setKeiyoushiScanProgress({ done, total });
      });
      setKeiyoushiScan(null);
      setJsonRepoScan(scan);
      setJsonRepoLangFilter('all');
      setKeiyoushiSearch('');
      setKeiyoushiFilter('available');
      setKeiyoushiAgeFilter('all');
      setKeiyoushiSelected(new Set());
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : t('sources.repoAddError'),
      });
    } finally {
      setKeiyoushiScanProgress(null);
      setAddingRepo(false);
    }
  }

  function toggleKeiyoushiSelection(slug: string) {
    const target = annotatedKeiyoushiEntries.find((e) => e.slug === slug);
    if (!target || !target.compatible || target.alreadyInstalled) return;
    setKeiyoushiSelected((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) {
        next.delete(slug);
      } else {
        next.add(slug);
      }
      return next;
    });
  }

  function selectAllCompatibleKeiyoushi() {
    if (!hasActiveCatalog) return;
    const visibleCompat = filteredKeiyoushiEntries
      .filter((e) => e.compatible && !e.alreadyInstalled)
      .map((e) => e.slug);
    if (visibleCompat.length === 0) return;
    setKeiyoushiSelected((prev) => {
      const next = new Set(prev);
      for (const s of visibleCompat) next.add(s);
      return next;
    });
  }

  async function handleInstallSelectedKeiyoushi() {
    if (!hasActiveCatalog || keiyoushiSelected.size === 0) return;
    const eligibleEntries = annotatedKeiyoushiEntries.filter(
      (e) => keiyoushiSelected.has(e.slug) && e.compatible && !e.alreadyInstalled,
    );
    if (eligibleEntries.length === 0) {
      setKeiyoushiSelected(new Set());
      return;
    }
    const slugs = eligibleEntries.map((e) => e.slug);
    const chosenUrls = eligibleEntries.map((e) => e.baseUrl);
    const permPromise =
      isExtensionContext() && !globalPermRef.current
        ? requestBatchOriginPermissions(chosenUrls)
        : null;
    setKeiyoushiInstalling({ done: 0, total: slugs.length });
    setFeedback(null);
    try {
      if (permPromise) await permPromise;
      if (jsonRepoScan) {
        const res = await installSelectedJsonRepoSources(jsonRepoScan, slugs, {
          skipAlreadyInstalled: true,
        });
        setPermTick((n) => n + 1);
        setKeiyoushiSelected(new Set());
        setFeedback({
          kind: 'ok',
          text: t('sources.jsonCatalogImported', {
            name: res.repo.name,
            installed: res.installedCount,
          }),
        });
        return;
      }
      if (!keiyoushiScan) return;
      const res = await importSelectedKeiyoushiSources(
        keiyoushiScan,
        slugs,
        (done, total) => setKeiyoushiInstalling({ done, total }),
        { skipAlreadyInstalled: true },
      );
      const installedSlugs = new Set(slugs);
      const skippedNames = new Set(res.skipped.map((s) => s.name));
      setKeiyoushiScan((prev) =>
        prev
          ? {
              ...prev,
              entries: prev.entries.map((entry) =>
                installedSlugs.has(entry.slug) && !skippedNames.has(entry.name)
                  ? { ...entry, alreadyInstalled: true }
                  : entry,
              ),
            }
          : null,
      );
      setKeiyoushiSelected(new Set());
      setFeedback({
        kind: 'ok',
        text:
          res.skipped.length > 0
            ? t('sources.keiyoushiImportedWithSkip', {
                installed: res.installedCount,
                skipped: res.skipped.length,
              })
            : t('sources.keiyoushiImported', { installed: res.installedCount }),
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : t('sources.repoAddError'),
      });
    } finally {
      setKeiyoushiInstalling(null);
    }
  }

  async function handleAddRepository(e: FormEvent) {
    e.preventDefault();
    const rawUrl = repoUrlInput.trim();
    if (!rawUrl) return;
    if (parseKeiyoushiRepoUrl(rawUrl)) {
      await startKeiyoushiScan(rawUrl);
      return;
    }
    await startJsonRepoScan(rawUrl);
  }

  async function handleRefreshRepo(repoId: string, url: string) {
    if (url.startsWith('local://')) return;
    if (parseKeiyoushiRepoUrl(url)) {
      await startKeiyoushiScan(url);
      return;
    }
    const repoSourceUrls = sources
      .filter((s) => s.repoId === repoId)
      .map((s) => s.baseUrl);
    if (repoSourceUrls.length === 0) {
      await startJsonRepoScan(url);
      return;
    }
    const permPromise =
      isExtensionContext() && !globalPermRef.current
        ? requestBatchOriginPermissions([url, ...repoSourceUrls])
        : null;
    setRefreshingRepoId(repoId);
    setFeedback(null);
    try {
      if (permPromise) await permPromise;
      const res = await refreshInstalledJsonRepoSources(repoId, url);
      setPermTick((n) => n + 1);
      setFeedback({
        kind: 'ok',
        text: t('sources.repoRefreshed', {
          name: res.repo.name,
          sources: res.sourcesCount,
        }),
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : t('sources.repoRefreshError'),
      });
    } finally {
      setRefreshingRepoId(null);
    }
  }

  async function handleFileImport(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setFeedback(null);
    try {
      const contents = await Promise.all(
        files.map(async (f) => ({ name: f.name, text: await f.text() })),
      );
      // Importer les modèles / manifestes en premier afin que `extends` se résolve si plusieurs fichiers sont sélectionnés ensemble.
      contents.sort((a, b) => {
        const score = (text: string) => {
          try {
            const obj = JSON.parse(text) as Record<string, unknown>;
            if (Array.isArray(obj.sources)) return 0;
            if (!obj.baseUrl) return 1;
            return 2;
          } catch {
            return 3;
          }
        };
        return score(a.text) - score(b.text);
      });

      const importOrigins: string[] = [];
      for (const item of contents) {
        try {
          const obj = JSON.parse(item.text) as Record<string, unknown>;
          if (typeof obj.baseUrl === 'string') importOrigins.push(obj.baseUrl);
          if (Array.isArray(obj.sources)) {
            for (const s of obj.sources) {
              if (s && typeof s === 'object' && typeof (s as { baseUrl?: unknown }).baseUrl === 'string') {
                importOrigins.push((s as { baseUrl: string }).baseUrl);
              }
            }
          }
        } catch {
          // Ignore invalid JSON during permission pre-scan
        }
      }
      if (isExtensionContext() && !globalPermRef.current && importOrigins.length > 0) {
        await requestBatchOriginPermissions(importOrigins);
      }

      const messages: string[] = [];
      for (const item of contents) {
        const res = await importLocalJsonConfig(item.text, item.name);
        messages.push(res.message);
      }
      setPermTick((n) => n + 1);
      setFeedback({ kind: 'ok', text: messages.join(' ') });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : t('sources.importError'),
      });
    }
  }

  async function handlePasteImport() {
    if (!pastedJson.trim()) return;
    let pasteOrigins: string[] = [];
    try {
      const obj = JSON.parse(pastedJson) as Record<string, unknown>;
      if (typeof obj.baseUrl === 'string') pasteOrigins.push(obj.baseUrl);
      if (Array.isArray(obj.sources)) {
        for (const s of obj.sources) {
          if (s && typeof s === 'object' && typeof (s as { baseUrl?: unknown }).baseUrl === 'string') {
            pasteOrigins.push((s as { baseUrl: string }).baseUrl);
          }
        }
      }
    } catch {
      // Let importLocalJsonConfig raise parse error
    }
    const permPromise =
      isExtensionContext() && !globalPermRef.current && pasteOrigins.length > 0
        ? requestBatchOriginPermissions(pasteOrigins)
        : null;
    setFeedback(null);
    try {
      if (permPromise) await permPromise;
      const res = await importLocalJsonConfig(pastedJson, 'JSON');
      setPermTick((n) => n + 1);
      setPastedJson('');
      setShowPasteModal(false);
      setFeedback({ kind: 'ok', text: res.message });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : t('sources.invalidJson'),
      });
    }
  }

  async function handleRefreshAllRepos() {
    const remoteRepos = repositories.filter((r) => !r.url.startsWith('local://'));
    if (remoteRepos.length === 0) return;
    const permPromise =
      isExtensionContext() && !globalPermRef.current
        ? requestBatchOriginPermissions([
            ...remoteRepos.map((r) => r.url),
            ...sources.map((s) => s.baseUrl),
          ])
        : null;
    setRefreshingAll(true);
    setFeedback(null);
    let updatedSources = 0;
    try {
      if (permPromise) await permPromise;
      for (const repo of remoteRepos) {
        if (parseKeiyoushiRepoUrl(repo.url)) {
          const scan = await scanKeiyoushiCatalog(repo.url);
          const installedIdsForRepo = new Set(
            sources.filter((s) => s.repoId === repo.id).map((s) => s.id),
          );
          const slugsToRefresh = scan.entries
            .filter((e) => e.compatible && installedIdsForRepo.has(e.id))
            .map((e) => e.slug);
          if (slugsToRefresh.length > 0) {
            const res = await importSelectedKeiyoushiSources(scan, slugsToRefresh);
            updatedSources += res.installedCount;
          }
          continue;
        }
        const res = await refreshInstalledJsonRepoSources(repo.id, repo.url);
        updatedSources += res.sourcesCount;
      }
      setFeedback({
        kind: 'ok',
        text: t('sources.allReposRefreshed', {
          repos: remoteRepos.length,
          sources: updatedSources,
        }),
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : t('sources.syncError'),
      });
    } finally {
      setRefreshingAll(false);
    }
  }

  async function handleTestSource(source: InstalledSourceRecord) {
    // Request host permission synchronously inside the click handler before any await
    const permPromise =
      permissionsMap[source.id] === false ? requestOriginPermission(source.baseUrl) : null;
    setTestResults((prev) => ({ ...prev, [source.id]: { status: 'loading' } }));
    try {
      if (permPromise) {
        const granted = await permPromise;
        setPermissionsMap((prev) => ({ ...prev, [source.id]: granted }));
      }
      const page = await runWithAutoCloudflarePopup(() =>
        parserEngine.getPopular(source.resolvedConfig, 1),
      );
      setSessionNonce((n) => n + 1);
      setTestResults((prev) => ({
        ...prev,
        [source.id]: {
          status: 'ok',
          count: page.items.length,
          sampleTitle: page.items[0]?.title,
        },
      }));
    } catch (err) {
      if (err instanceof CloudflareChallengeError) {
        setTestResults((prev) => ({
          ...prev,
          [source.id]: { status: 'cloudflare', url: err.url, probeUrl: err.requestUrl },
        }));
      } else {
        setTestResults((prev) => ({
          ...prev,
          [source.id]: {
            status: 'error',
            message: err instanceof Error ? err.message : t('common.unknown'),
          },
        }));
      }
    }
  }

  function handleGrantPermission(source: InstalledSourceRecord) {
    void requestOriginPermission(source.baseUrl).then((granted) => {
      setPermissionsMap((prev) => ({ ...prev, [source.id]: granted }));
    });
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="ky-heading text-2xl font-semibold tracking-tight">
            {t('sources.title')}
          </h1>
          <p className="ky-muted mt-1 text-sm">{t('sources.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t('sources.title')}
            className="ky-surface inline-flex items-center gap-0.5 rounded-full border p-1 text-xs"
          >
            <button
              type="button"
              data-view-toggle="list"
              aria-pressed={viewMode === 'list'}
              onClick={() => changeViewMode('list')}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-semibold transition-all duration-200 ${
                viewMode === 'list'
                  ? 'ky-btn-primary'
                  : 'ky-muted hover:text-[var(--ky-text-heading)]'
              }`}
            >
              <List className="h-3.5 w-3.5" />
              <span>{t('sources.viewList')}</span>
            </button>
            <button
              type="button"
              data-view-toggle="icons"
              aria-pressed={viewMode === 'icons'}
              onClick={() => changeViewMode('icons')}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-semibold transition-all duration-200 ${
                viewMode === 'icons'
                  ? 'ky-btn-primary'
                  : 'ky-muted hover:text-[var(--ky-text-heading)]'
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>{t('sources.viewIcons')}</span>
            </button>
          </div>

          <label className="ky-btn-secondary inline-flex h-9 cursor-pointer items-center gap-2 rounded-full px-4 text-xs font-medium">
            <FileJson className="h-4 w-4 stroke-[1.75]" />
            {t('sources.importJson')}
            <input
              type="file"
              accept=".json,application/json"
              multiple
              className="hidden"
              onChange={(e) => void handleFileImport(e)}
            />
          </label>
          <button
            type="button"
            onClick={() => setShowPasteModal((v) => !v)}
            className="ky-btn-secondary inline-flex h-9 items-center gap-2 rounded-full px-4 text-xs font-medium"
          >
            <Plus className="h-4 w-4" />
            {t('sources.pasteJson')}
          </button>
        </div>
      </header>

      {feedback && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.kind === 'ok' ? 'ky-status-success' : 'ky-status-danger'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Ajouter un dépôt URL / GitHub */}
      <section className="ky-surface rounded-2xl border p-4 sm:p-5">
        <h2 className="ky-heading flex items-center gap-2 text-sm font-medium">
          <Link2 className="ky-muted h-4 w-4 stroke-[1.75]" />
          {t('sources.addRepoTitle')}
        </h2>
        <form
          onSubmit={(e) => void handleAddRepository(e)}
          className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-2.5"
        >
          <input
            type="text"
            inputMode="url"
            value={repoUrlInput}
            onChange={(e) => setRepoUrlInput(e.target.value)}
            placeholder={t('sources.repoPlaceholder')}
            className="ky-input h-10 min-w-0 w-full rounded-full px-4 text-sm sm:flex-1"
          />
          <button
            type="submit"
            disabled={addingRepo || !repoUrlInput.trim()}
            className="ky-btn-primary inline-flex h-10 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
          >
            {addingRepo ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            {t('sources.addRepoBtn')}
          </button>
        </form>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <p className="ky-soft text-xs">{t('sources.localHint')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-official-repo-chip="true"
              disabled={addingRepo}
              onClick={() => void startJsonRepoScan(KUMOYOMI_OFFICIAL_REPO_URL)}
              className="ky-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium disabled:opacity-50"
            >
              <BookOpen className="ky-muted h-3.5 w-3.5 stroke-[1.75]" />
              {t('sources.officialRepoChip')}
            </button>
            <button
              type="button"
              disabled={addingRepo}
              onClick={() => void startKeiyoushiScan(KEIYOUSHI_DEFAULT_REPO_URL)}
              className="ky-chip inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium disabled:opacity-50"
            >
              <FolderGit2 className="ky-muted h-3.5 w-3.5 stroke-[1.75]" />
              {t('sources.keiyoushiChip')}
            </button>
          </div>
        </div>
        {keiyoushiScanProgress && keiyoushiScanProgress.total > 0 && (
          <div className="ky-accent-text mt-3 flex items-center gap-2 text-xs tabular-nums">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>
              {t(
                catalogScanKind === 'json'
                  ? 'sources.scanningJsonRepo'
                  : 'sources.scanningKeiyoushi',
                {
                  done: keiyoushiScanProgress.done,
                  total: keiyoushiScanProgress.total,
                },
              )}
            </span>
          </div>
        )}
      </section>

      {hasActiveCatalog &&
        (() => {
          const renderKeiyoushiEntry = (entry: KeiyoushiCatalogEntry) => {
            const canSelect = entry.compatible && !entry.alreadyInstalled;
            const checked = canSelect && keiyoushiSelected.has(entry.slug);
            const reasonLabel =
              entry.compatReason === 'supported_theme'
                ? t('sources.keiyoushiReason.supported_theme', {
                    theme: entry.theme ?? 'theme',
                  })
                : t(`sources.keiyoushiReason.${entry.compatReason}`);
            const hostname = formatHostname(entry.baseUrl);

            if (keiyoushiView === 'list') {
              if (entry.alreadyInstalled) {
                return (
                  <div
                    key={entry.slug}
                    data-keiyoushi-installed="true"
                    className="flex cursor-default items-center gap-3 rounded-xl border border-[var(--ky-success-border)]/40 bg-[var(--ky-surface-2)]/60 px-3 py-2 text-xs opacity-80"
                  >
                    <CheckCircle2
                      className="h-4 w-4 shrink-0 text-[var(--ky-success-text)]"
                      aria-label={t('sources.keiyoushiInstalledBadge')}
                    />
                    <SourceIcon
                      size="sm"
                      name={entry.name}
                      iconUrl={entry.iconUrl}
                      baseUrl={entry.baseUrl}
                    />
                    <span className="ky-heading min-w-0 truncate font-medium">
                      {entry.name}
                    </span>
                    <span className="ky-status-success shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium">
                      {t('sources.keiyoushiInstalledBadge')}
                    </span>
                    {entry.nsfw && (
                      <span className="ky-status-danger shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium">
                        18+
                      </span>
                    )}
                    <span className="ky-soft ml-auto hidden truncate text-[11px] sm:inline sm:max-w-[180px]">
                      {hostname}
                    </span>
                    <span className="shrink-0 text-[10px]">
                      <span className="ky-status-info inline-flex items-center gap-1 rounded-full border px-2 py-0.5">
                        {reasonLabel}
                      </span>
                    </span>
                  </div>
                );
              }

              if (!entry.compatible) {
                return (
                  <div
                    key={entry.slug}
                    className="flex cursor-not-allowed items-center gap-3 rounded-xl border border-[var(--ky-border)] px-3 py-2 text-xs opacity-50"
                  >
                    <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--ky-text-soft)]" />
                    <SourceIcon
                      size="sm"
                      name={entry.name}
                      iconUrl={entry.iconUrl}
                      baseUrl={entry.baseUrl}
                    />
                    <span className="ky-heading min-w-0 flex-1 truncate font-medium">
                      {entry.name}
                    </span>
                    {entry.nsfw && (
                      <span className="ky-status-danger shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium">
                        18+
                      </span>
                    )}
                    <span className="ky-soft hidden truncate text-[11px] sm:inline sm:max-w-[180px]">
                      {hostname}
                    </span>
                    <span className="shrink-0 text-[10px]">
                      <span className="ky-status-warning inline-flex items-center gap-1 rounded-full border px-2 py-0.5">
                        <AlertTriangle className="h-3 w-3" />
                        {reasonLabel}
                      </span>
                    </span>
                  </div>
                );
              }

              return (
                <label
                  key={entry.slug}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-xs transition-colors ${
                    checked
                      ? 'ky-chip-active'
                      : 'border-[var(--ky-border)] hover:border-[var(--ky-accent-ring)] hover:bg-[var(--ky-surface-hover)]'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={Boolean(keiyoushiInstalling)}
                    checked={checked}
                    onChange={() => toggleKeiyoushiSelection(entry.slug)}
                    className="h-4 w-4 shrink-0 rounded accent-[var(--ky-accent)]"
                  />
                  <SourceIcon
                    size="sm"
                    name={entry.name}
                    iconUrl={entry.iconUrl}
                    baseUrl={entry.baseUrl}
                  />
                  <span className="ky-heading min-w-0 flex-1 truncate font-medium">
                    {entry.name}
                  </span>
                  {entry.nsfw && (
                    <span className="ky-status-danger shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium">
                      18+
                    </span>
                  )}
                  <span className="ky-soft hidden truncate text-[11px] sm:inline sm:max-w-[180px]">
                    {hostname}
                  </span>
                  <span className="shrink-0 text-[10px]">
                    <span className="ky-status-info inline-flex items-center gap-1 rounded-full border px-2 py-0.5">
                      <CheckCircle2 className="h-3 w-3" />
                      {reasonLabel}
                    </span>
                  </span>
                </label>
              );
            }

            if (entry.alreadyInstalled) {
              return (
                <div
                  key={entry.slug}
                  data-keiyoushi-installed="true"
                  title={reasonLabel}
                  className="relative flex cursor-default flex-col items-center gap-1.5 rounded-2xl border border-[var(--ky-success-border)]/50 bg-[var(--ky-surface-2)]/70 p-2.5 text-center text-xs"
                >
                  <CheckCircle2
                    className="absolute left-2 top-2 h-4 w-4 text-[var(--ky-success-text)]"
                    aria-label={t('sources.keiyoushiInstalledBadge')}
                  />
                  {entry.nsfw && (
                    <span className="ky-status-danger absolute right-2 top-2 rounded-full border px-1.5 py-0.5 text-[9px] font-medium leading-none">
                      18+
                    </span>
                  )}
                  <SourceIcon
                    size="lg"
                    name={entry.name}
                    iconUrl={entry.iconUrl}
                    baseUrl={entry.baseUrl}
                    className="mt-0.5"
                  />
                  <div className="w-full min-w-0 space-y-0.5">
                    <div
                      title={entry.name}
                      className="ky-heading line-clamp-1 w-full text-xs font-semibold leading-tight"
                    >
                      {entry.name}
                    </div>
                    <div
                      title={hostname}
                      className="ky-soft w-full truncate text-[10px] leading-tight"
                    >
                      {hostname}
                    </div>
                  </div>
                  <span
                    title={reasonLabel}
                    className="ky-status-success mt-auto rounded-full border px-2 py-0.5 text-[10px] font-medium"
                  >
                    {t('sources.keiyoushiInstalledBadge')}
                  </span>
                </div>
              );
            }

            if (!entry.compatible) {
              return (
                <div
                  key={entry.slug}
                  title={reasonLabel}
                  className="relative flex cursor-not-allowed flex-col items-center gap-1.5 rounded-2xl border border-[var(--ky-border)] p-2.5 text-center text-xs opacity-50"
                >
                  {entry.nsfw && (
                    <span className="ky-status-danger absolute right-2 top-2 rounded-full border px-1.5 py-0.5 text-[9px] font-medium leading-none">
                      18+
                    </span>
                  )}
                  <SourceIcon
                    size="lg"
                    name={entry.name}
                    iconUrl={entry.iconUrl}
                    baseUrl={entry.baseUrl}
                    className="mt-0.5"
                  />
                  <div className="w-full min-w-0 space-y-0.5">
                    <div
                      title={entry.name}
                      className="ky-heading line-clamp-1 w-full text-xs font-semibold leading-tight"
                    >
                      {entry.name}
                    </div>
                    <div
                      title={hostname}
                      className="ky-soft w-full truncate text-[10px] leading-tight"
                    >
                      {hostname}
                    </div>
                  </div>
                  <span className="ky-status-warning mt-auto inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]">
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                    <span className="truncate">{reasonLabel}</span>
                  </span>
                </div>
              );
            }

            return (
              <label
                key={entry.slug}
                title={reasonLabel}
                className={`relative flex cursor-pointer flex-col items-center gap-1.5 rounded-2xl border p-2.5 text-center text-xs transition-all duration-150 ${
                  checked
                    ? 'border-[var(--ky-accent-ring)] bg-[var(--ky-accent-soft)]'
                    : 'border-[var(--ky-border)] bg-[var(--ky-surface-2)] hover:border-[var(--ky-border-strong)] hover:bg-[var(--ky-surface-hover)]'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={Boolean(keiyoushiInstalling)}
                  checked={checked}
                  onChange={() => toggleKeiyoushiSelection(entry.slug)}
                  className="absolute left-2 top-2 h-3.5 w-3.5 rounded accent-[var(--ky-accent)]"
                />
                {entry.nsfw && (
                  <span className="ky-status-danger absolute right-2 top-2 rounded-full border px-1.5 py-0.5 text-[9px] font-medium leading-none">
                    18+
                  </span>
                )}
                <SourceIcon
                  size="lg"
                  name={entry.name}
                  iconUrl={entry.iconUrl}
                  baseUrl={entry.baseUrl}
                  className="mt-0.5"
                />
                <div className="w-full min-w-0 space-y-0.5">
                  <div
                    title={entry.name}
                    className="ky-heading line-clamp-1 w-full text-xs font-semibold leading-tight"
                  >
                    {entry.name}
                  </div>
                  <div
                    title={hostname}
                    className="ky-soft w-full truncate text-[10px] leading-tight"
                  >
                    {hostname}
                  </div>
                </div>
                <span className="ky-status-info mt-auto inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]">
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                  <span className="truncate">{reasonLabel}</span>
                </span>
              </label>
            );
          };

          const keiyoushiContainerClass =
            keiyoushiView === 'list'
              ? 'max-h-96 space-y-1.5 overflow-y-auto pr-1'
              : 'grid max-h-[32rem] grid-cols-[repeat(auto-fill,minmax(132px,1fr))] gap-2 overflow-y-auto pr-1';

          return (
            <section
              data-catalog-picker={jsonRepoScan ? 'json' : 'keiyoushi'}
              className="ky-surface space-y-4 rounded-2xl border border-[var(--ky-accent-ring)] p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="ky-heading flex items-center gap-2 text-sm font-semibold">
                    <FolderGit2 className="ky-muted h-4 w-4 stroke-[1.75]" />
                    {jsonRepoScan ? jsonRepoScan.name : t('sources.keiyoushiPickerTitle')}
                  </h3>
                  <p className="ky-muted mt-0.5 text-xs tabular-nums">
                    {jsonRepoScan
                      ? t('sources.jsonCatalogSubtitle', {
                          total: jsonRepoScan.entries.length,
                          name: jsonRepoScan.name,
                        })
                      : t('sources.keiyoushiPickerSubtitle', {
                          compatible: keiyoushiScan!.compatibleCount,
                          total: keiyoushiScan!.entries.length,
                          branch: keiyoushiScan!.branch,
                          lang: keiyoushiScan!.target.langCode,
                        })}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {keiyoushiScan && (
                    <div className="ky-surface-2 flex items-center gap-0.5 rounded-full border p-1 text-[11px]">
                      {(['fr', 'en', 'es', 'all'] as const).map((langOption) => {
                        const active = keiyoushiScan.target.langCode === langOption;
                        return (
                          <button
                            key={langOption}
                            type="button"
                            disabled={addingRepo || Boolean(keiyoushiInstalling)}
                            onClick={() =>
                              void startKeiyoushiScan(
                                keiyoushiScan.target.canonicalRepoUrl,
                                langOption,
                              )
                            }
                            className={`rounded-full px-2.5 py-1 font-medium uppercase transition-colors ${
                              active
                                ? 'ky-btn-primary'
                                : 'ky-muted hover:text-[var(--ky-text-heading)]'
                            }`}
                          >
                            {langOption}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {jsonRepoScan && jsonRepoLangs.length > 1 && (
                    <div className="ky-surface-2 flex items-center gap-0.5 rounded-full border p-1 text-[11px]">
                      {['all', ...jsonRepoLangs].map((langOption) => {
                        const active = jsonRepoLangFilter === langOption;
                        return (
                          <button
                            key={langOption}
                            type="button"
                            onClick={() => setJsonRepoLangFilter(langOption)}
                            className={`rounded-full px-2.5 py-1 font-medium uppercase transition-colors ${
                              active
                                ? 'ky-btn-primary'
                                : 'ky-muted hover:text-[var(--ky-text-heading)]'
                            }`}
                          >
                            {langOption}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setKeiyoushiScan(null);
                      setJsonRepoScan(null);
                    }}
                    className="ky-chip inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium"
                  >
                    <X className="h-3.5 w-3.5" />
                    {t('sources.keiyoushiClose')}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[190px] flex-1 sm:max-w-xs">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ky-text-soft)]" />
                  <input
                    type="text"
                    value={keiyoushiSearch}
                    onChange={(e) => setKeiyoushiSearch(e.target.value)}
                    placeholder={t('sources.keiyoushiSearchPlaceholder')}
                    className="ky-input w-full rounded-full py-1.5 pl-8 pr-3.5 text-xs"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setKeiyoushiFilter('available')}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium tabular-nums transition-colors ${
                      keiyoushiFilter === 'available' ? 'ky-chip-active' : 'ky-chip'
                    }`}
                  >
                    {t('sources.keiyoushiFilterAvailable', {
                      count: keiyoushiAvailableCount,
                    })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setKeiyoushiFilter('installed')}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium tabular-nums transition-colors ${
                      keiyoushiFilter === 'installed' ? 'ky-chip-active' : 'ky-chip'
                    }`}
                  >
                    {t('sources.keiyoushiFilterInstalled', {
                      count: keiyoushiInstalledCount,
                    })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setKeiyoushiFilter('all')}
                    className={`rounded-full px-3 py-1.5 text-xs font-medium tabular-nums transition-colors ${
                      keiyoushiFilter === 'all' ? 'ky-chip-active' : 'ky-chip'
                    }`}
                  >
                    {t('sources.keiyoushiFilterAll', {
                      count: annotatedKeiyoushiEntries.length,
                    })}
                  </button>
                </div>

                <div className="ky-surface-2 flex items-center gap-0.5 rounded-full border p-1 text-[11px]">
                  {(
                    [
                      ['all', t('sources.keiyoushiAgeAll')],
                      ['sfw', t('sources.keiyoushiAgeSfw')],
                      ['nsfw', t('sources.keiyoushiAgeNsfw')],
                    ] as const
                  ).map(([ageKey, ageLabel]) => (
                    <button
                      key={ageKey}
                      type="button"
                      onClick={() => setKeiyoushiAgeFilter(ageKey)}
                      className={`rounded-full px-2.5 py-1 font-medium transition-colors ${
                        keiyoushiAgeFilter === ageKey
                          ? 'ky-btn-primary'
                          : 'ky-muted hover:text-[var(--ky-text-heading)]'
                      }`}
                    >
                      {ageLabel}
                    </button>
                  ))}
                </div>

                <div className="w-40">
                  <CustomSelect
                    size="xs"
                    value={keiyoushiSort}
                    onChange={(v) => setKeiyoushiSort(v as 'compat' | 'name-asc' | 'name-desc')}
                    options={[
                      { value: 'compat', label: t('sources.keiyoushiSortCompat') },
                      { value: 'name-asc', label: t('sources.keiyoushiSortNameAsc') },
                      { value: 'name-desc', label: t('sources.keiyoushiSortNameDesc') },
                    ]}
                  />
                </div>

                <div className="ky-surface-2 flex items-center gap-0.5 rounded-full border p-1">
                  <button
                    type="button"
                    title={t('sources.keiyoushiViewList')}
                    aria-label={t('sources.keiyoushiViewList')}
                    aria-pressed={keiyoushiView === 'list'}
                    onClick={() => changeViewMode('list')}
                    className={`rounded-full p-1.5 transition-colors ${
                      keiyoushiView === 'list'
                        ? 'ky-btn-primary'
                        : 'ky-muted hover:text-[var(--ky-text-heading)]'
                    }`}
                  >
                    <List className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title={t('sources.keiyoushiViewGrid')}
                    aria-label={t('sources.keiyoushiViewGrid')}
                    aria-pressed={keiyoushiView === 'grid'}
                    onClick={() => changeViewMode('icons')}
                    className={`rounded-full p-1.5 transition-colors ${
                      keiyoushiView === 'grid'
                        ? 'ky-btn-primary'
                        : 'ky-muted hover:text-[var(--ky-text-heading)]'
                    }`}
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="ml-auto flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!hasSelectableVisible || Boolean(keiyoushiInstalling)}
                    onClick={selectAllCompatibleKeiyoushi}
                    className="ky-chip rounded-full px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {t('sources.keiyoushiSelectAll')}
                  </button>
                  {keiyoushiSelected.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setKeiyoushiSelected(new Set())}
                      className="ky-chip rounded-full px-3 py-1.5 text-xs font-medium"
                    >
                      {t('sources.keiyoushiClearSelection')}
                    </button>
                  )}
                </div>
              </div>

              {filteredKeiyoushiEntries.length > 0 ? (
                <div
                  data-keiyoushi-view={keiyoushiView}
                  className={keiyoushiContainerClass}
                >
                  {filteredKeiyoushiEntries.map(renderKeiyoushiEntry)}
                </div>
              ) : installedSearchMatches.length > 0 ? (
                <div className="space-y-2">
                  <p className="ky-muted text-xs font-medium">
                    {t('sources.keiyoushiAlreadyInstalledMatches')}
                  </p>
                  <div
                    data-keiyoushi-view={keiyoushiView}
                    className={keiyoushiContainerClass}
                  >
                    {installedSearchMatches.map(renderKeiyoushiEntry)}
                  </div>
                </div>
              ) : (
                <div className="ky-surface-2 rounded-2xl border border-dashed px-4 py-6 text-center text-xs">
                  <p className="ky-muted">{t('sources.keiyoushiNoAvailable')}</p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ky-border)] pt-3">
                <div className="ky-muted text-xs">
                  {keiyoushiInstalling && (
                    <span className="ky-accent-text inline-flex items-center gap-2 tabular-nums">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {t('sources.keiyoushiInstalling', {
                        done: keiyoushiInstalling.done,
                        total: keiyoushiInstalling.total,
                      })}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  disabled={keiyoushiSelected.size === 0 || Boolean(keiyoushiInstalling)}
                  onClick={() => void handleInstallSelectedKeiyoushi()}
                  className="ky-btn-primary inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {keiyoushiInstalling ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  {t('sources.keiyoushiInstallBtn', { count: keiyoushiSelected.size })}
                </button>
              </div>
            </section>
          );
        })()}

      {showPasteModal && (
        <section className="ky-surface space-y-3 rounded-xl border p-4">
          <div className="flex items-center justify-between">
            <h3 className="ky-heading text-sm font-semibold">{t('sources.pasteModalTitle')}</h3>
            <button
              type="button"
              onClick={() => setShowPasteModal(false)}
              className="ky-muted text-xs hover:text-[var(--ky-text-heading)]"
            >
              {t('common.close')}
            </button>
          </div>
          <textarea
            rows={7}
            value={pastedJson}
            onChange={(e) => setPastedJson(e.target.value)}
            placeholder='{ "id": "my-source", "name": "...", "baseUrl": "https://...", "extends": "origines" }'
            className="ky-input w-full rounded-lg p-3 font-mono text-xs"
          />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handlePasteImport()}
              className="ky-btn-primary rounded-lg px-4 py-2 text-xs font-medium"
            >
              {t('sources.pasteValidate')}
            </button>
          </div>
        </section>
      )}

      {/* Dépôts installés */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="ky-muted text-sm font-medium tabular-nums">
            {t('sources.reposSection', { count: repositories.length })}
          </h2>
          {repositories.some((r) => !r.url.startsWith('local://')) && (
            <button
              type="button"
              disabled={refreshingAll}
              onClick={() => void handleRefreshAllRepos()}
              className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? 'animate-spin' : ''}`} />
              {t('sources.refreshAll')}
            </button>
          )}
        </div>
        {repositories.length === 0 ? (
          <div className="ky-surface rounded-2xl border border-dashed p-6 text-center">
            <FolderGit2 className="ky-soft mx-auto h-8 w-8 stroke-[1.5]" />
            <p className="ky-heading mt-2.5 text-sm font-medium">{t('sources.noReposTitle')}</p>
            <p className="ky-muted mt-1 text-xs">{t('sources.noReposDesc')}</p>
          </div>
        ) : viewMode === 'icons' ? (
          <div
            data-repos-view="icons"
            className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-2.5"
          >
            {repositories.map((repo) => {
              const isKeiyoushi = Boolean(parseKeiyoushiRepoUrl(repo.url));
              const repoSourceCount = sources.filter((s) => s.repoId === repo.id).length;
              return (
                <div
                  key={repo.id}
                  data-repo-icon-card={repo.id}
                  className="ky-card flex flex-col items-center gap-2 rounded-2xl p-3 text-center"
                >
                  <div className="ky-surface-2 flex h-11 w-11 items-center justify-center rounded-xl">
                    <FolderGit2 className="ky-muted h-5 w-5 stroke-[1.75]" />
                  </div>

                  <div className="w-full min-w-0 space-y-0.5">
                    <h3
                      title={repo.name}
                      className="ky-heading line-clamp-1 text-xs font-semibold leading-snug sm:text-sm"
                    >
                      {repo.name}
                    </h3>
                    <p
                      title={repo.url}
                      className="ky-soft truncate font-mono text-[10px]"
                    >
                      {formatHostname(repo.url)}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center justify-center gap-1">
                    {repo.version && (
                      <span className="ky-badge rounded-full px-2 py-0.5 font-mono text-[10px]">
                        v{repo.version}
                      </span>
                    )}
                    <span className="ky-badge rounded-full px-2 py-0.5 font-mono text-[10px] tabular-nums">
                      {repoSourceCount}
                    </span>
                  </div>

                  <div className="mt-auto flex w-full items-center justify-center gap-1 border-t border-[var(--ky-border)] pt-2">
                    {!repo.url.startsWith('local://') && (
                      <button
                        type="button"
                        data-repo-open-catalog={repo.id}
                        disabled={addingRepo}
                        title={t('sources.keiyoushiOpenCatalog')}
                        aria-label={t('sources.keiyoushiOpenCatalog')}
                        onClick={() =>
                          void (isKeiyoushi
                            ? startKeiyoushiScan(repo.url)
                            : startJsonRepoScan(repo.url))
                        }
                        className="ky-btn-secondary inline-flex h-7 w-7 items-center justify-center rounded-full disabled:opacity-50"
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {!repo.url.startsWith('local://') && (
                      <button
                        type="button"
                        title={t('common.refresh')}
                        aria-label={t('common.refresh')}
                        onClick={() => void handleRefreshRepo(repo.id, repo.url)}
                        disabled={refreshingRepoId === repo.id}
                        className="ky-btn-secondary inline-flex h-7 w-7 items-center justify-center rounded-full"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${refreshingRepoId === repo.id ? 'animate-spin' : ''}`}
                        />
                      </button>
                    )}
                    <button
                      type="button"
                      title={t('sources.deleteRepo')}
                      aria-label={t('sources.deleteRepo')}
                      onClick={() => void removeRepository(repo.id)}
                      className="ky-btn-secondary inline-flex h-7 w-7 items-center justify-center rounded-full hover:text-[var(--ky-danger-text)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div data-repos-view="list" className="grid gap-3 md:grid-cols-2">
            {repositories.map((repo) => (
              <div
                key={repo.id}
                className="ky-surface flex items-start justify-between gap-4 rounded-2xl border p-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <h3 className="ky-heading truncate text-sm font-semibold">{repo.name}</h3>
                    {repo.version && (
                      <span className="ky-badge rounded-full px-2 py-0.5 font-mono text-[10px]">
                        v{repo.version}
                      </span>
                    )}
                  </div>
                  <p className="ky-soft truncate font-mono text-xs">{repo.url}</p>
                  {repo.description && (
                    <p className="ky-muted text-xs">{repo.description}</p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {!repo.url.startsWith('local://') && (
                    <button
                      type="button"
                      data-repo-open-catalog={repo.id}
                      disabled={addingRepo}
                      onClick={() =>
                        void (parseKeiyoushiRepoUrl(repo.url)
                          ? startKeiyoushiScan(repo.url)
                          : startJsonRepoScan(repo.url))
                      }
                      className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      {t('sources.keiyoushiOpenCatalog')}
                    </button>
                  )}
                  {!repo.url.startsWith('local://') && (
                    <button
                      type="button"
                      title={t('common.refresh')}
                      aria-label={t('common.refresh')}
                      onClick={() => void handleRefreshRepo(repo.id, repo.url)}
                      disabled={refreshingRepoId === repo.id}
                      className="ky-btn-secondary rounded-full p-2"
                    >
                      <RefreshCw
                        className={`h-4 w-4 ${refreshingRepoId === repo.id ? 'animate-spin' : ''}`}
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    title={t('sources.deleteRepo')}
                    aria-label={t('sources.deleteRepo')}
                    onClick={() => void removeRepository(repo.id)}
                    className="ky-btn-secondary rounded-full p-2 hover:text-[var(--ky-danger-text)]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Sources configurées */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="ky-muted text-sm font-medium tabular-nums">
            {visibleSources.length !== sources.length
              ? t('sources.sourcesFiltered', {
                  shown: visibleSources.length,
                  total: sources.length,
                })
              : t('sources.sourcesSection', { shown: visibleSources.length })}
          </h2>

          {sources.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-auto">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ky-text-soft)]" />
                <input
                  type="search"
                  value={sourceQuery}
                  onChange={(e) => setSourceQuery(e.target.value)}
                  placeholder={t('sources.filterSources')}
                  className="ky-input w-full rounded-full py-1.5 pl-8 pr-3.5 text-xs sm:w-48"
                />
              </div>
              <div className="ky-surface flex flex-wrap items-center gap-0.5 rounded-full border p-1 text-[11px]">
                {(
                  [
                    ['all', t('sources.keiyoushiAgeAll')],
                    ['sfw', t('sources.keiyoushiAgeSfw')],
                    ['nsfw', t('sources.keiyoushiAgeNsfw')],
                  ] as const
                ).map(([ageKey, ageLabel]) => (
                  <button
                    key={ageKey}
                    type="button"
                    onClick={() => setSourceAgeFilter(ageKey)}
                    className={`rounded-full px-2.5 py-1 font-medium transition-all duration-200 ${
                      sourceAgeFilter === ageKey
                        ? 'ky-btn-primary'
                        : 'ky-muted hover:text-[var(--ky-text-heading)]'
                    }`}
                  >
                    {ageLabel}
                  </button>
                ))}
              </div>
              {availableLangs.length > 1 && (
                <div className="ky-surface flex flex-wrap items-center gap-0.5 rounded-full border p-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLangFilter('all')}
                    className={`rounded-full px-2.5 py-1 font-medium transition-all duration-200 ${
                      langFilter === 'all' ? 'ky-btn-primary' : 'ky-muted hover:text-[var(--ky-text-heading)]'
                    }`}
                  >
                    {t('common.all')}
                  </button>
                  {availableLangs.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      onClick={() => setLangFilter(lang)}
                      className={`rounded-full px-2.5 py-1 font-medium uppercase transition-all duration-200 ${
                        langFilter === lang ? 'ky-btn-primary' : 'ky-muted hover:text-[var(--ky-text-heading)]'
                      }`}
                    >
                      {lang}
                    </button>
                  ))}
                </div>
              )}
              <div
                role="group"
                aria-label={t('sources.sourcesSection', { shown: visibleSources.length })}
                className="ky-surface flex items-center gap-0.5 rounded-full border p-1"
              >
                <button
                  type="button"
                  data-sources-view-toggle="list"
                  title={t('sources.viewList')}
                  aria-label={t('sources.viewList')}
                  aria-pressed={viewMode === 'list'}
                  onClick={() => changeViewMode('list')}
                  className={`rounded-full p-1.5 transition-colors ${
                    viewMode === 'list'
                      ? 'ky-btn-primary'
                      : 'ky-muted hover:text-[var(--ky-text-heading)]'
                  }`}
                >
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  data-sources-view-toggle="icons"
                  title={t('sources.viewIcons')}
                  aria-label={t('sources.viewIcons')}
                  aria-pressed={viewMode === 'icons'}
                  onClick={() => changeViewMode('icons')}
                  className={`rounded-full p-1.5 transition-colors ${
                    viewMode === 'icons'
                      ? 'ky-btn-primary'
                      : 'ky-muted hover:text-[var(--ky-text-heading)]'
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
        {viewMode === 'icons' ? (
          <div className="space-y-4">
            <div
              data-sources-view="icons"
              className="grid grid-cols-[repeat(auto-fill,minmax(144px,1fr))] gap-2.5"
            >
              {visibleSources.map((source) => {
                const test = testResults[source.id];
                const hasPerm = permissionsMap[source.id] ?? true;
                const cfUnlocked = sessionNonce >= 0 && isSiteTabProxied(source.baseUrl);
                const isNsfw = Boolean(source.resolvedConfig?.nsfw ?? source.rawConfig?.nsfw);
                const isInspecting = inspectingSourceId === source.id;
                const hasBadges =
                  isNsfw || cfUnlocked || !hasPerm || Boolean(test && test.status !== 'loading');

                return (
                  <div
                    key={source.id}
                    data-source-icon-card={source.id}
                    className={`group flex flex-col items-center rounded-2xl border p-2.5 text-center transition-all duration-200 ${
                      source.enabled
                        ? isInspecting
                          ? 'border-[var(--ky-accent-ring)] bg-[var(--ky-accent-soft)]'
                          : 'ky-card'
                        : 'ky-surface opacity-60'
                    }`}
                  >
                    {/* Top utility row: Favorite star + Quick enable/disable pill */}
                    <div className="flex w-full items-center justify-between gap-1">
                      <button
                        type="button"
                        title={
                          source.favorite ? t('explore.unpinFavorite') : t('explore.pinFavorite')
                        }
                        aria-label={
                          source.favorite ? t('explore.unpinFavorite') : t('explore.pinFavorite')
                        }
                        onClick={() => void setSourceFavorite(source.id, !source.favorite)}
                        className={`rounded-md p-1 transition-colors hover:bg-[var(--ky-surface-hover)] ${
                          source.favorite
                            ? 'text-amber-500'
                            : 'ky-soft hover:text-amber-500'
                        }`}
                      >
                        <Star
                          className={`h-3.5 w-3.5 ${source.favorite ? 'fill-current' : ''}`}
                        />
                      </button>

                      <button
                        type="button"
                        onClick={() => void setSourceEnabled(source.id, !source.enabled)}
                        title={source.enabled ? t('sources.enabled') : t('sources.disabled')}
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold transition-all duration-200 ${
                          source.enabled
                            ? 'ky-source-on hover:opacity-90'
                            : 'ky-btn-secondary hover:opacity-90'
                        }`}
                      >
                        <Power className="h-2.5 w-2.5" />
                        {source.lang.toUpperCase()}
                      </button>
                    </div>

                    {/* Prominent icon + name (clicking opens Explore directly when enabled) */}
                    <button
                      type="button"
                      disabled={!source.enabled}
                      onClick={() => navigate({ name: 'explore', sourceId: source.id })}
                      className="mt-1 flex w-full flex-col items-center gap-1.5 focus:outline-none disabled:cursor-default"
                    >
                      <SourceIcon
                        size="xl"
                        name={source.name}
                        iconUrl={source.resolvedConfig?.iconUrl}
                        baseUrl={source.baseUrl}
                      />
                      <div className="w-full min-w-0 space-y-0.5">
                        <h3
                          title={source.name}
                          className="ky-heading line-clamp-1 text-xs font-medium leading-tight transition-colors group-hover:text-[var(--ky-accent-text)] sm:text-sm"
                        >
                          {source.name}
                        </h3>
                        <p className="ky-soft truncate font-mono text-[10px]">
                          {formatHostname(source.baseUrl)}
                        </p>
                      </div>
                    </button>

                    {/* Compact badges (rendered only when non-empty) */}
                    {hasBadges && (
                      <div className="mt-1.5 flex flex-wrap items-center justify-center gap-1">
                        {isNsfw && (
                          <span className="ky-status-danger rounded-full border px-1.5 py-0.5 text-[9px] font-medium">
                            18+
                          </span>
                        )}
                        {cfUnlocked && (
                          <button
                            type="button"
                            title={t('sources.cfSessionTitle')}
                            onClick={() => {
                              clearSiteTabProxied(source.baseUrl);
                              setSessionNonce((n) => n + 1);
                            }}
                            className="ky-status-success rounded-full border px-1.5 py-0.5 text-[9px] font-medium hover:opacity-85"
                          >
                            CF
                          </button>
                        )}
                        {!hasPerm && (
                          <button
                            type="button"
                            onClick={() => void handleGrantPermission(source)}
                            title={t('sources.allowAccess')}
                            className="ky-status-warning inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[9px] font-medium hover:opacity-85"
                          >
                            <ShieldCheck className="h-2.5 w-2.5" />
                            {t('sources.allowAccess')}
                          </button>
                        )}
                        {test?.status === 'ok' && (
                          <span
                            title={t('sources.testOk', { count: test.count })}
                            className="ky-status-success inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            {test.count}
                          </span>
                        )}
                        {test?.status === 'cloudflare' && (
                          <span className="ky-status-warning rounded-full border px-1.5 py-0.5 text-[10px] font-medium">
                            CF
                          </span>
                        )}
                        {test?.status === 'error' && (
                          <span
                            title={test.message}
                            className="ky-status-danger inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-medium"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            {t('common.error')}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Compact bottom action icons */}
                    <div className="mt-2 flex w-full items-center justify-center gap-1 border-t border-[var(--ky-border)] pt-2">
                      <button
                        type="button"
                        disabled={!source.enabled}
                        title={t('sources.exploreBtn')}
                        aria-label={t('sources.exploreBtn')}
                        onClick={() => navigate({ name: 'explore', sourceId: source.id })}
                        className="ky-btn-secondary inline-flex h-7 w-7 items-center justify-center rounded-full disabled:opacity-35"
                      >
                        <Compass className="h-3.5 w-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={test?.status === 'loading'}
                        title={t('sources.testBtn')}
                        aria-label={t('sources.testBtn')}
                        onClick={() => void handleTestSource(source)}
                        className="ky-btn-secondary inline-flex h-7 w-7 items-center justify-center rounded-full"
                      >
                        {test?.status === 'loading' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        title={t('sources.inspectBtn')}
                        aria-label={t('sources.inspectBtn')}
                        onClick={() =>
                          setInspectingSourceId((prev) => (prev === source.id ? null : source.id))
                        }
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-full transition-all duration-200 ${
                          isInspecting ? 'ky-chip-active' : 'ky-btn-secondary'
                        }`}
                      >
                        <Wrench className="h-3.5 w-3.5" />
                      </button>

                      {(isManualLocalRepoId(source.repoId) || source.repoId.startsWith('repo_kei_')) && (
                        <button
                          type="button"
                          title={t('sources.deleteSource')}
                          aria-label={t('sources.deleteSource')}
                          onClick={() => void removeSource(source.id)}
                          className="ky-btn-secondary inline-flex h-7 w-7 items-center justify-center rounded-full hover:text-[var(--ky-danger-text)]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Full-width expanded Inspector / Cloudflare / Test banners when triggered from Icon Mode */}
            {visibleSources
              .filter(
                (s) =>
                  inspectingSourceId === s.id ||
                  testResults[s.id]?.status === 'cloudflare' ||
                  testResults[s.id]?.status === 'error',
              )
              .map((source) => {
                const test = testResults[source.id];
                return (
                  <div
                    key={`detail-${source.id}`}
                    className="ky-surface space-y-3 rounded-xl border p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <SourceIcon
                          size="sm"
                          name={source.name}
                          iconUrl={source.resolvedConfig?.iconUrl}
                          baseUrl={source.baseUrl}
                        />
                        <span className="ky-heading text-sm font-semibold">{source.name}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          if (inspectingSourceId === source.id) setInspectingSourceId(null);
                          setTestResults((prev) => {
                            const next = { ...prev };
                            delete next[source.id];
                            return next;
                          });
                        }}
                        aria-label={t('common.close')}
                        className="ky-btn-secondary rounded-md p-1"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {inspectingSourceId === source.id && (
                      <SourceInspectorPanel
                        source={source}
                        onClose={() => setInspectingSourceId(null)}
                      />
                    )}

                    {test?.status === 'cloudflare' && (
                      <CloudflareBanner
                        sourceName={source.name}
                        url={test.url}
                        probeUrl={test.probeUrl}
                        compact
                        onRetry={() => void handleTestSource(source)}
                      />
                    )}

                    {test?.status === 'error' && (
                      <div className="ky-status-danger rounded-lg border px-3 py-2 text-xs">
                        {t('sources.testFail', { message: test.message })}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        ) : (
          <div data-sources-view="list" className="space-y-2.5">
          {visibleSources.map((source) => {
            const test = testResults[source.id];
            const hasPerm = permissionsMap[source.id] ?? true;
            const cfUnlocked = sessionNonce >= 0 && isSiteTabProxied(source.baseUrl);

            return (
              <div
                key={source.id}
                className="ky-surface space-y-3 rounded-2xl border p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <SourceIcon
                        size="md"
                        name={source.name}
                        iconUrl={source.resolvedConfig?.iconUrl}
                        baseUrl={source.baseUrl}
                      />
                      <h3 className="ky-heading text-sm font-semibold sm:text-[15px]">
                        {source.name}
                      </h3>
                      <button
                        type="button"
                        title={
                          source.favorite ? t('explore.unpinFavorite') : t('explore.pinFavorite')
                        }
                        aria-label={
                          source.favorite ? t('explore.unpinFavorite') : t('explore.pinFavorite')
                        }
                        onClick={() => void setSourceFavorite(source.id, !source.favorite)}
                        className={`rounded-md p-1 transition-colors hover:bg-[var(--ky-surface-hover)] ${
                          source.favorite
                            ? 'text-amber-500'
                            : 'ky-soft hover:text-amber-500'
                        }`}
                      >
                        <Star
                          className={`h-4 w-4 ${source.favorite ? 'fill-current' : ''}`}
                        />
                      </button>
                      <span className="ky-badge rounded-full px-2 py-0.5 font-mono text-[10px] font-medium uppercase">
                        {source.lang}
                      </span>
                      {Boolean(source.resolvedConfig?.nsfw ?? source.rawConfig?.nsfw) && (
                        <span className="ky-status-danger rounded border px-1.5 py-0.5 text-[10px] font-medium">
                          18+
                        </span>
                      )}
                      {source.extendsId && (
                        <span className="ky-badge rounded px-1.5 py-0.5 text-[11px] font-normal">
                          {t('sources.templateBadge', { id: source.extendsId })}
                        </span>
                      )}
                      {cfUnlocked && (
                        <button
                          type="button"
                          title={t('sources.cfSessionTitle')}
                          onClick={() => {
                            clearSiteTabProxied(source.baseUrl);
                            setSessionNonce((n) => n + 1);
                          }}
                          className="ky-status-success rounded border px-2 py-0.5 text-[11px] font-medium hover:opacity-85"
                        >
                          {t('sources.cfSessionActive')}
                        </button>
                      )}
                      {!hasPerm && (
                        <button
                          type="button"
                          onClick={() => void handleGrantPermission(source)}
                          className="ky-status-warning inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-medium hover:opacity-85"
                        >
                          <ShieldCheck className="h-3 w-3" />
                          {t('sources.allowAccess')}
                        </button>
                      )}
                    </div>
                    <p className="ky-soft font-mono text-xs">{source.baseUrl}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleTestSource(source)}
                      disabled={test?.status === 'loading'}
                      className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium"
                    >
                      {test?.status === 'loading' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      {t('sources.testBtn')}
                    </button>

                    <button
                      type="button"
                      onClick={() => navigate({ name: 'explore', sourceId: source.id })}
                      disabled={!source.enabled}
                      className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium disabled:opacity-40"
                    >
                      <Compass className="h-3.5 w-3.5" />
                      {t('sources.exploreBtn')}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setInspectingSourceId((prev) => (prev === source.id ? null : source.id))
                      }
                      className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all duration-200 ${
                        inspectingSourceId === source.id ? 'ky-chip-active' : 'ky-btn-secondary'
                      }`}
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      {t('sources.inspectBtn')}
                    </button>

                    <button
                      type="button"
                      onClick={() => void setSourceEnabled(source.id, !source.enabled)}
                      className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all duration-200 ${
                        source.enabled
                          ? 'ky-source-on hover:opacity-90'
                          : 'ky-btn-secondary hover:opacity-90'
                      }`}
                    >
                      <span>{source.enabled ? t('sources.enabled') : t('sources.disabled')}</span>
                      <Power className="h-3.5 w-3.5" />
                    </button>

                    {(isManualLocalRepoId(source.repoId) || source.repoId.startsWith('repo_kei_')) && (
                      <button
                        type="button"
                        title={t('sources.deleteSource')}
                        aria-label={t('sources.deleteSource')}
                        onClick={() => void removeSource(source.id)}
                        className="ky-btn-secondary rounded-full p-2 hover:text-[var(--ky-danger-text)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {inspectingSourceId === source.id && (
                  <SourceInspectorPanel
                    source={source}
                    onClose={() => setInspectingSourceId(null)}
                  />
                )}

                {test?.status === 'ok' && (
                  <div className="ky-status-success flex items-center gap-2 rounded-lg border px-3 py-2 text-xs">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>
                      {t('sources.testOk', { count: test.count })}
                      {test.sampleTitle ? t('sources.testSample', { title: test.sampleTitle }) : ''}.
                    </span>
                  </div>
                )}

                {test?.status === 'cloudflare' && (
                  <CloudflareBanner
                    sourceName={source.name}
                    url={test.url}
                    probeUrl={test.probeUrl}
                    compact
                    onRetry={() => void handleTestSource(source)}
                  />
                )}

                {test?.status === 'error' && (
                  <div className="ky-status-danger rounded-lg border px-3 py-2 text-xs">
                    {t('sources.testFail', { message: test.message })}
                  </div>
                )}
              </div>
            );
          })}
          </div>
        )}
      </section>
    </div>
  );
}
