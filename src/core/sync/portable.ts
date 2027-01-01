import type {
  ChapterEntity,
  KumoYomiSyncPayload,
  MangaEntity,
  MangaSourceLink,
  ReadingHistoryEntry,
} from '@/src/core/types/manga';
import {
  cleanUrl,
  urlKey,
  type PortableItem,
  type PortableLibrary,
  type PortableProgress,
} from './portableCodec';

export type LibrarySnapshot = Pick<
  KumoYomiSyncPayload,
  'mangas' | 'mangaSources' | 'chapters' | 'history'
>;

export interface PendingResume {
  id: string;
  sourceId: string;
  seriesUrl: string;
  progress: PortableProgress;
}

export interface LibraryImportPlan {
  deferred: PendingResume[];
  mangas: MangaEntity[];
  chapters: ChapterEntity[];
  history: ReadingHistoryEntry[];
  matched: number;
  unmatched: PortableItem[];
  favoriteChanges: number;
  progressChanges: number;
  skippedProgress: number;
  categories: string[];
}

const MAX_ITEMS = 10_000;
const MAX_TITLE_LENGTH = 512;
const MAX_CATEGORIES = 50;
const MAX_CATEGORY_LENGTH = 100;
const MAX_CHAPTER_NUMBER = 1_000_000;
const MAX_PAGE_INDEX = 99_999;
const MAX_TOTAL_PAGES = 100_000;
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const UNSAFE_REL_CHARS_RE = /[\s\\\u0000-\u001f\u007f]/;
const DOT_SEGMENT_RE = /(?:^|\/)\.\.?(?:\/|$)/;

interface ResolvedLink {
  link: MangaSourceLink;
  url: string;
  key: string;
}

interface ChapterLookup {
  byUrlKey: Map<string, ChapterEntity | 'AMBIGUOUS'>;
  byNumber: Map<number, ChapterEntity | 'AMBIGUOUS'>;
}

function normalizeNow(now: number): number {
  return typeof now === 'number' && Number.isFinite(now) && now >= 1 ? Math.floor(now) : 1;
}

function isValidTimestamp(value: unknown, maxTime: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= maxTime
  );
}

function isValidChapterNumber(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_CHAPTER_NUMBER
  );
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function mangaSourceKey(mangaId: string, sourceId: string): string {
  return `${mangaId}\0${sourceId}`;
}

function resolveLink(link: MangaSourceLink): ResolvedLink | null {
  if (typeof link.sourceMangaUrl !== 'string') return null;
  const url = cleanUrl(link.sourceMangaUrl);
  if (!url) return null;
  const key = urlKey(url);
  if (!key) return null;
  return { link, url, key };
}

function resolveChapterUrl(chapterUrl: string, sourceMangaUrl: string): string | null {
  if (typeof chapterUrl !== 'string' || chapterUrl.length === 0) return null;
  if (SCHEME_RE.test(chapterUrl)) {
    return cleanUrl(chapterUrl);
  }
  if (chapterUrl.startsWith('#') || chapterUrl.startsWith('//') || UNSAFE_REL_CHARS_RE.test(chapterUrl)) {
    return null;
  }
  const pathPart = chapterUrl.split(/[?#]/, 1)[0] ?? '';
  if (DOT_SEGMENT_RE.test(pathPart)) {
    return null;
  }
  if (typeof sourceMangaUrl !== 'string' || !cleanUrl(sourceMangaUrl)) {
    return null;
  }
  try {
    const resolved = new URL(chapterUrl, sourceMangaUrl).toString();
    return cleanUrl(resolved);
  } catch {
    return null;
  }
}

function sanitizeTitle(primary: string, fallback: string): string | null {
  const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  const raw = clean(primary) || clean(fallback);
  if (!raw) return null;
  const capped = raw.length > MAX_TITLE_LENGTH ? raw.slice(0, MAX_TITLE_LENGTH).trim() : raw;
  return capped.length > 0 ? capped : null;
}

function sanitizeCategories(rawCategories: readonly string[] | undefined): string[] {
  if (!Array.isArray(rawCategories) || rawCategories.length === 0) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of rawCategories) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_CATEGORY_LENGTH || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    clean.push(trimmed);
    if (clean.length >= MAX_CATEGORIES) break;
  }
  return clean;
}

function indexLatestHistory(
  history: readonly ReadingHistoryEntry[],
  validMangaIds: Set<string>,
): Map<string, ReadingHistoryEntry> {
  const byManga = new Map<string, ReadingHistoryEntry>();
  for (const entry of history) {
    if (!validMangaIds.has(entry.mangaId)) continue;
    const prev = byManga.get(entry.mangaId);
    if (!prev) {
      byManga.set(entry.mangaId, entry);
      continue;
    }
    const prevTime = Number.isFinite(prev.readAt) ? prev.readAt : -Infinity;
    const nextTime = Number.isFinite(entry.readAt) ? entry.readAt : -Infinity;
    if (nextTime > prevTime) {
      byManga.set(entry.mangaId, entry);
    }
  }
  return byManga;
}

function projectProgress(
  mangaId: string,
  selected: ResolvedLink,
  historyEntry: ReadingHistoryEntry | undefined,
  chaptersById: Map<string, ChapterEntity>,
  maxTime: number,
): PortableProgress | undefined {
  if (!historyEntry) return undefined;
  if (historyEntry.mangaId !== mangaId || historyEntry.sourceId !== selected.link.sourceId) {
    return undefined;
  }

  const chapter = chaptersById.get(historyEntry.chapterId);
  if (!chapter || chapter.mangaId !== mangaId || chapter.sourceId !== selected.link.sourceId) {
    return undefined;
  }

  if (!isValidTimestamp(historyEntry.readAt, maxTime)) {
    return undefined;
  }

  if (
    typeof historyEntry.pageIndex !== 'number' ||
    !Number.isSafeInteger(historyEntry.pageIndex) ||
    historyEntry.pageIndex < 0 ||
    historyEntry.pageIndex > MAX_PAGE_INDEX
  ) {
    return undefined;
  }
  const pageIndex = historyEntry.pageIndex;

  let totalPages = 0;
  if (
    typeof historyEntry.totalPages === 'number' &&
    Number.isSafeInteger(historyEntry.totalPages) &&
    historyEntry.totalPages > pageIndex &&
    historyEntry.totalPages <= MAX_TOTAL_PAGES
  ) {
    totalPages = historyEntry.totalPages;
  }

  const chapterUrl = resolveChapterUrl(chapter.sourceChapterUrl, selected.link.sourceMangaUrl);
  const chapterNumber = isValidChapterNumber(chapter.chapterNumber)
    ? normalizeZero(chapter.chapterNumber)
    : undefined;

  if (chapterUrl === null && chapterNumber === undefined) {
    return undefined;
  }

  const progress: PortableProgress = {
    pageIndex,
    totalPages,
    readAt: historyEntry.readAt,
  };
  if (chapterUrl !== null) {
    progress.url = chapterUrl;
  }
  if (chapterNumber !== undefined) {
    progress.number = chapterNumber;
  }
  return progress;
}

function resolveItemUpdatedAt(
  manga: MangaEntity,
  progress: PortableProgress | undefined,
  exportedAt: number,
  maxTime: number,
): number {
  if (isValidTimestamp(manga.updatedAt, maxTime)) return manga.updatedAt;
  if (progress && isValidTimestamp(progress.readAt, maxTime)) return progress.readAt;
  if (isValidTimestamp(manga.addedAt, maxTime)) return manga.addedAt;
  return exportedAt;
}

export function projectLibrary(data: LibrarySnapshot, now: number): PortableLibrary {
  const exportedAt = normalizeNow(now);
  const maxTime = exportedAt + MAX_FUTURE_MS;

  const uniqueMangas: MangaEntity[] = [];
  const validMangaIds = new Set<string>();
  for (const manga of data.mangas) {
    if (validMangaIds.has(manga.id)) continue;
    validMangaIds.add(manga.id);
    uniqueMangas.push(manga);
  }

  const linksByManga = new Map<string, ResolvedLink[]>();
  const linkByMangaSource = new Map<string, ResolvedLink>();
  for (const link of data.mangaSources) {
    if (!validMangaIds.has(link.mangaId)) continue;
    const resolved = resolveLink(link);
    if (!resolved) continue;

    let list = linksByManga.get(link.mangaId);
    if (!list) {
      list = [];
      linksByManga.set(link.mangaId, list);
    }
    list.push(resolved);

    const msKey = mangaSourceKey(link.mangaId, link.sourceId);
    if (!linkByMangaSource.has(msKey)) {
      linkByMangaSource.set(msKey, resolved);
    }
  }

  const chaptersById = new Map<string, ChapterEntity>();
  for (const chapter of data.chapters) {
    if (!validMangaIds.has(chapter.mangaId)) continue;
    if (!chaptersById.has(chapter.id)) {
      chaptersById.set(chapter.id, chapter);
    }
  }

  const historyByManga = indexLatestHistory(data.history, validMangaIds);

  const candidates: Array<{ key: string; item: PortableItem }> = [];
  const keyCounts = new Map<string, number>();

  for (const manga of uniqueMangas) {
    const links = linksByManga.get(manga.id);
    if (!links || links.length === 0) continue;

    const historyEntry = historyByManga.get(manga.id);
    const selected =
      (historyEntry
        ? linkByMangaSource.get(mangaSourceKey(manga.id, historyEntry.sourceId))
        : undefined) ??
      (manga.preferredSourceId
        ? linkByMangaSource.get(mangaSourceKey(manga.id, manga.preferredSourceId))
        : undefined) ??
      links[0];

    if (!selected) continue;

    const progress = projectProgress(manga.id, selected, historyEntry, chaptersById, maxTime);
    const favorite = Boolean(manga.favorite);
    if (!favorite && !progress) continue;

    const title = sanitizeTitle(manga.title, selected.link.sourceTitle);
    if (!title) continue;

    const categories = favorite ? sanitizeCategories(manga.categories) : [];
    const updatedAt = resolveItemUpdatedAt(manga, progress, exportedAt, maxTime);

    const item: PortableItem = {
      url: selected.url,
      title,
      favorite,
      categories,
      updatedAt,
    };
    if (progress !== undefined) {
      item.progress = progress;
    }

    candidates.push({ key: selected.key, item });
    keyCounts.set(selected.key, (keyCounts.get(selected.key) ?? 0) + 1);
  }

  let items = candidates
    .filter((entry) => keyCounts.get(entry.key) === 1)
    .map((entry) => entry.item);

  if (items.length > MAX_ITEMS) {
    items = [...items]
      .sort((a, b) => {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
        const aTime = Math.max(a.updatedAt, a.progress?.readAt ?? 0);
        const bTime = Math.max(b.updatedAt, b.progress?.readAt ?? 0);
        if (aTime !== bTime) return bTime - aTime;
        return a.url.localeCompare(b.url);
      })
      .slice(0, MAX_ITEMS);
  }

  return {
    format: 'kumoyomi.library',
    version: 1,
    platform: 'browser',
    exportedAt,
    items,
  };
}

function buildChapterLookup(
  chapters: readonly ChapterEntity[],
  sourceMangaUrl: string,
): ChapterLookup {
  const byUrlKey = new Map<string, ChapterEntity | 'AMBIGUOUS'>();
  const byNumber = new Map<number, ChapterEntity | 'AMBIGUOUS'>();

  for (const chapter of chapters) {
    const resolvedUrl = resolveChapterUrl(chapter.sourceChapterUrl, sourceMangaUrl);
    if (resolvedUrl) {
      const key = urlKey(resolvedUrl);
      if (key) {
        const existing = byUrlKey.get(key);
        if (existing === undefined) {
          byUrlKey.set(key, chapter);
        } else if (existing !== 'AMBIGUOUS' && existing.id !== chapter.id) {
          byUrlKey.set(key, 'AMBIGUOUS');
        }
      }
    }

    if (isValidChapterNumber(chapter.chapterNumber)) {
      const num = normalizeZero(chapter.chapterNumber);
      const existing = byNumber.get(num);
      if (existing === undefined) {
        byNumber.set(num, chapter);
      } else if (existing !== 'AMBIGUOUS' && existing.id !== chapter.id) {
        byNumber.set(num, 'AMBIGUOUS');
      }
    }
  }

  return { byUrlKey, byNumber };
}

function isValidIncomingProgressShape(
  progress: PortableProgress,
  maxTime: number,
): boolean {
  if (!isValidTimestamp(progress.readAt, maxTime)) return false;
  if (
    typeof progress.pageIndex !== 'number' ||
    !Number.isSafeInteger(progress.pageIndex) ||
    progress.pageIndex < 0 ||
    progress.pageIndex > MAX_PAGE_INDEX
  ) {
    return false;
  }
  if (
    typeof progress.totalPages !== 'number' ||
    !Number.isSafeInteger(progress.totalPages) ||
    progress.totalPages < 0 ||
    progress.totalPages > MAX_TOTAL_PAGES
  ) {
    return false;
  }
  if (progress.totalPages > 0 && progress.totalPages <= progress.pageIndex) {
    return false;
  }
  return true;
}

export function planLibraryImport(
  data: LibrarySnapshot,
  incoming: PortableLibrary,
  now: number,
  guards: { queued?: PendingResume[]; deleted?: Record<string, number> } = {},
): LibraryImportPlan {
  const priorQueue = new Map((guards.queued ?? []).map(row => [row.id, row]));
  const deferred = new Map<string, PendingResume>();
  const safeNow = normalizeNow(now);
  const maxTime = safeNow + MAX_FUTURE_MS;

  const mangasById = new Map<string, MangaEntity>();
  for (const manga of data.mangas) {
    if (!mangasById.has(manga.id)) {
      mangasById.set(manga.id, manga);
    }
  }
  const validMangaIds = new Set(mangasById.keys());

  const linksByUrlKey = new Map<string, Map<string, MangaSourceLink>>();
  for (const link of data.mangaSources) {
    if (!validMangaIds.has(link.mangaId)) continue;
    const resolved = resolveLink(link);
    if (!resolved) continue;

    let bucket = linksByUrlKey.get(resolved.key);
    if (!bucket) {
      bucket = new Map<string, MangaSourceLink>();
      linksByUrlKey.set(resolved.key, bucket);
    }
    const pairKey = mangaSourceKey(link.mangaId, link.sourceId);
    if (!bucket.has(pairKey)) {
      bucket.set(pairKey, link);
    }
  }

  const chaptersById = new Map<string, ChapterEntity>();
  const chaptersByMangaSource = new Map<string, ChapterEntity[]>();
  for (const chapter of data.chapters) {
    if (!validMangaIds.has(chapter.mangaId)) continue;
    if (chaptersById.has(chapter.id)) continue;
    chaptersById.set(chapter.id, chapter);

    const msKey = mangaSourceKey(chapter.mangaId, chapter.sourceId);
    let list = chaptersByMangaSource.get(msKey);
    if (!list) {
      list = [];
      chaptersByMangaSource.set(msKey, list);
    }
    list.push(chapter);
  }

  const historyByManga = indexLatestHistory(data.history, validMangaIds);

  const incomingKeyCounts = new Map<string, number>();
  const incomingKeys: Array<string | null> = [];
  for (const item of incoming.items) {
    const cleaned = typeof item.url === 'string' ? cleanUrl(item.url) : null;
    const key = cleaned ? urlKey(cleaned) : null;
    incomingKeys.push(key);
    if (key) {
      incomingKeyCounts.set(key, (incomingKeyCounts.get(key) ?? 0) + 1);
    }
  }

  const workingMangas = new Map<string, MangaEntity>();
  const workingChapters = new Map<string, ChapterEntity>();
  const workingHistory = new Map<string, ReadingHistoryEntry>();
  const chapterLookupCache = new Map<string, ChapterLookup>();

  const getManga = (id: string): MangaEntity | undefined =>
    workingMangas.get(id) ?? mangasById.get(id);
  const getChapter = (id: string): ChapterEntity | undefined =>
    workingChapters.get(id) ?? chaptersById.get(id);
  const getHistory = (mangaId: string): ReadingHistoryEntry | undefined =>
    workingHistory.get(mangaId) ?? historyByManga.get(mangaId);

  const getChapterLookup = (link: MangaSourceLink): ChapterLookup => {
    const msKey = mangaSourceKey(link.mangaId, link.sourceId);
    let lookup = chapterLookupCache.get(msKey);
    if (!lookup) {
      lookup = buildChapterLookup(chaptersByMangaSource.get(msKey) ?? [], link.sourceMangaUrl);
      chapterLookupCache.set(msKey, lookup);
    }
    return lookup;
  };

  let matched = 0;
  const unmatched: PortableItem[] = [];
  let favoriteChanges = 0;
  let progressChanges = 0;
  let skippedProgress = 0;
  const addedCategorySeen = new Set<string>();
  const addedCategories: string[] = [];

  for (let i = 0; i < incoming.items.length; i += 1) {
    const item = incoming.items[i];
    if (!item) continue;
    const itemKey = incomingKeys[i] ?? null;

    if (!itemKey || incomingKeyCounts.get(itemKey) !== 1) {
      unmatched.push(item);
      continue;
    }

    const bucket = linksByUrlKey.get(itemKey);
    if (!bucket || bucket.size === 0) {
      unmatched.push(item);
      continue;
    }

    const matchedLinks = Array.from(bucket.values());
    const firstLink = matchedLinks[0];
    if (!firstLink) {
      unmatched.push(item);
      continue;
    }

    const distinctMangaIds = new Set(matchedLinks.map((l) => l.mangaId));
    if (distinctMangaIds.size !== 1) {
      unmatched.push(item);
      continue;
    }

    const currentManga = getManga(firstLink.mangaId);
    if (!currentManga) {
      unmatched.push(item);
      continue;
    }

    const matchedLink = matchedLinks.length === 1 ? firstLink : null;
    matched += 1;

    let nextManga = currentManga;
    let mangaChanged = false;

    if (item.favorite && !nextManga.favorite) {
      nextManga = {
        ...nextManga,
        favorite: true,
        updatedAt: Math.max(nextManga.updatedAt, safeNow),
      };
      mangaChanged = true;
      favoriteChanges += 1;
    }

    if (item.favorite && Array.isArray(item.categories) && item.categories.length > 0) {
      const existingCats = nextManga.categories ?? [];
      const seenLower = new Set<string>();
      for (const existing of existingCats) {
        const trimmed = existing.trim();
        if (trimmed) seenLower.add(trimmed.toLowerCase());
      }

      let nextCats: string[] | null = null;
      for (const rawCat of item.categories) {
        if (typeof rawCat !== 'string') continue;
        const trimmed = rawCat.trim();
        if (!trimmed || trimmed.length > MAX_CATEGORY_LENGTH || /[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) continue;
        const lower = trimmed.toLowerCase();
        if (seenLower.has(lower)) continue;

        const targetLen = nextCats ? nextCats.length : existingCats.length;
        if (targetLen >= MAX_CATEGORIES) break;

        if (!nextCats) nextCats = [...existingCats];
        seenLower.add(lower);
        nextCats.push(trimmed);

        if (!addedCategorySeen.has(lower)) {
          addedCategorySeen.add(lower);
          addedCategories.push(trimmed);
        }
      }

      if (nextCats) {
        nextManga = {
          ...nextManga,
          categories: nextCats,
          updatedAt: Math.max(nextManga.updatedAt, safeNow),
        };
        mangaChanged = true;
      }
    }

    if (mangaChanged) {
      workingMangas.set(nextManga.id, nextManga);
    }

    const progress = item.progress;
    if (progress === undefined || progress === null) {
      continue;
    }

    if (!matchedLink || !isValidIncomingProgressShape(progress, maxTime)) {
      skippedProgress += 1;
      continue;
    }

    const existingHistory = getHistory(nextManga.id);
    if (
      existingHistory &&
      typeof existingHistory.readAt === 'number' &&
      Number.isFinite(existingHistory.readAt) &&
      progress.readAt <= existingHistory.readAt
    ) {
      skippedProgress += 1;
      continue;
    }

    const targetId = existingHistory?.id ?? 'hist_' + nextManga.id;
    const queued = deferred.get(nextManga.id) ?? priorQueue.get(nextManga.id);
    if ((guards.deleted?.[targetId] ?? 0) >= progress.readAt || (queued?.progress.readAt ?? 0) > progress.readAt) {
      skippedProgress++;
      continue;
    }
    const sourceKey = mangaSourceKey(nextManga.id, matchedLink.sourceId);
    if (!chaptersByMangaSource.has(sourceKey)) {
      if (queued?.progress.readAt === progress.readAt) skippedProgress++;
      else deferred.set(nextManga.id, {
        id: nextManga.id,
        sourceId: matchedLink.sourceId,
        seriesUrl: item.url,
        progress,
      });
      continue;
    }
    const lookup = getChapterLookup(matchedLink);
    let candidateChapter: ChapterEntity | 'AMBIGUOUS' | undefined;

    const hasIncomingUrl = progress.url !== undefined && progress.url !== null;
    if (hasIncomingUrl) {
      if (typeof progress.url === 'string') {
        const cleanedChUrl = cleanUrl(progress.url);
        const chKey = cleanedChUrl ? urlKey(cleanedChUrl) : null;
        if (chKey) {
          candidateChapter = lookup.byUrlKey.get(chKey);
        }
      }
    } else if (isValidChapterNumber(progress.number)) {
      candidateChapter = lookup.byNumber.get(normalizeZero(progress.number));
    }

    if (!candidateChapter || candidateChapter === 'AMBIGUOUS') {
      skippedProgress += 1;
      continue;
    }

    const currentChapter = getChapter(candidateChapter.id);
    if (!currentChapter) {
      skippedProgress += 1;
      continue;
    }

    const nextTotalPages =
      progress.totalPages > 0
        ? progress.totalPages
        : currentChapter.totalPages > progress.pageIndex
          ? currentChapter.totalPages
          : 0;
    const shouldMarkRead = nextTotalPages > 0 && progress.pageIndex >= nextTotalPages - 1;
    const nextRead = currentChapter.read || shouldMarkRead;
    const nextIsNew = false;

    const chapterChanged =
      currentChapter.lastPageRead !== progress.pageIndex ||
      currentChapter.totalPages !== nextTotalPages ||
      currentChapter.read !== nextRead ||
      currentChapter.isNew !== nextIsNew;

    if (chapterChanged) {
      workingChapters.set(currentChapter.id, {
        ...currentChapter,
        lastPageRead: progress.pageIndex,
        totalPages: nextTotalPages,
        read: nextRead,
        isNew: nextIsNew,
      });
    }

    if (!currentChapter.read && nextRead) {
      const msKey = mangaSourceKey(nextManga.id, matchedLink.sourceId);
      const siblings = chaptersByMangaSource.get(msKey) ?? [];
      let unreadCount = 0;
      for (const sibling of siblings) {
        const latest = getChapter(sibling.id) ?? sibling;
        if (!latest.read) unreadCount += 1;
      }
      if (unreadCount !== nextManga.unreadCount) {
        nextManga = {
          ...nextManga,
          unreadCount,
        };
        workingMangas.set(nextManga.id, nextManga);
      }
    }

    const nextHistory: ReadingHistoryEntry = {
      id: existingHistory?.id ?? `hist_${nextManga.id}`,
      mangaId: nextManga.id,
      chapterId: currentChapter.id,
      sourceId: matchedLink.sourceId,
      mangaTitle: nextManga.title,
      chapterTitle: currentChapter.title,
      pageIndex: progress.pageIndex,
      totalPages: nextTotalPages,
      readAt: progress.readAt,
    };
    const coverUrl = nextManga.coverUrl ?? existingHistory?.coverUrl;
    if (coverUrl !== undefined) {
      nextHistory.coverUrl = coverUrl;
    }

    deferred.delete(nextManga.id);
    workingHistory.set(nextManga.id, nextHistory);
    progressChanges += 1;
  }

  return {
    mangas: Array.from(workingMangas.values()),
    chapters: Array.from(workingChapters.values()),
    history: Array.from(workingHistory.values()),
    deferred: Array.from(deferred.values()),
    matched,
    unmatched,
    favoriteChanges,
    progressChanges,
    skippedProgress,
    categories: addedCategories,
  };
}
