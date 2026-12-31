import { DEFAULT_APP_SETTINGS } from '@/src/core/db/db';
import type {
  AppSettings,
  ChapterEntity,
  InstalledSourceRecord,
  KumoYomiSyncPayload,
  MangaEntity,
  MangaSourceLink,
  ReadingHistoryEntry,
  RepositoryRecord,
  SyncTombstones,
  SyncableAppSettings,
  TemplateRecord,
} from '@/src/core/types/manga';

const TOMBSTONE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export function createEmptyTombstones(): SyncTombstones {
  return {
    repositories: {},
    sources: {},
    mangas: {},
    history: {},
  };
}

function isSafeHttpOrLocalUrl(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  if (raw.startsWith('local://')) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function stripUnsafeKeys<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(stripUnsafeKeys) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = stripUnsafeKeys(v);
  }
  return out as T;
}

function sanitizeRecordsWithId<T extends { id: string }>(
  raw: unknown,
  validator?: (row: T) => boolean,
): T[] {
  if (!Array.isArray(raw)) return [];
  const valid: T[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const clean = stripUnsafeKeys(item) as T;
    if (typeof clean.id !== 'string' || !clean.id.trim()) continue;
    if (validator && !validator(clean)) continue;
    valid.push(clean);
  }
  return valid;
}

function sanitizeTimestampRecord(raw: unknown, cutoff: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const ts = Number(v);
    if (Number.isFinite(ts) && ts >= cutoff) {
      out[k] = ts;
    }
  }
  return out;
}

export function normalizeTombstones(
  raw: Partial<SyncTombstones> | undefined,
  now = Date.now(),
): SyncTombstones {
  const cutoff = now - TOMBSTONE_RETENTION_MS;
  return {
    repositories: sanitizeTimestampRecord(raw?.repositories, cutoff),
    sources: sanitizeTimestampRecord(raw?.sources, cutoff),
    mangas: sanitizeTimestampRecord(raw?.mangas, cutoff),
    history: sanitizeTimestampRecord(raw?.history, cutoff),
  };
}

export function mergeTombstones(
  a: Partial<SyncTombstones> | undefined,
  b: Partial<SyncTombstones> | undefined,
  now = Date.now(),
): SyncTombstones {
  const cleanA = normalizeTombstones(a, now);
  const cleanB = normalizeTombstones(b, now);

  const mergeMap = (m1: Record<string, number>, m2: Record<string, number>) => {
    const out: Record<string, number> = { ...m1 };
    for (const [k, v] of Object.entries(m2)) {
      if (out[k] === undefined || v > out[k]!) {
        out[k] = v;
      }
    }
    return out;
  };

  return {
    repositories: mergeMap(cleanA.repositories, cleanB.repositories),
    sources: mergeMap(cleanA.sources, cleanB.sources),
    mangas: mergeMap(cleanA.mangas, cleanB.mangas),
    history: mergeMap(cleanA.history, cleanB.history),
  };
}

export function extractSyncableSettings(settings: Partial<AppSettings>): SyncableAppSettings {
  const merged = { ...DEFAULT_APP_SETTINGS, ...settings };
  return {
    language: merged.language,
    themeMode: merged.themeMode,
    accentColor: merged.accentColor,
    customAccentHex: merged.customAccentHex,
    readerMode: merged.readerMode,
    readingDirection: merged.readingDirection,
    pageFitMode: merged.pageFitMode,
    webtoonWidth: merged.webtoonWidth,
    webtoonGap: merged.webtoonGap,
    continuousWebtoon: merged.continuousWebtoon,
    doublePageOffset: merged.doublePageOffset,
    doublePageGap: merged.doublePageGap,
    autoSplitWideSpreads: merged.autoSplitWideSpreads,
    preloadPagesCount: merged.preloadPagesCount,
    pageCacheMaxMb: merged.pageCacheMaxMb,
    pageCacheTtlDays: merged.pageCacheTtlDays,
    autoHideHud: merged.autoHideHud,
    showFloatingPagePill: merged.showFloatingPagePill,
    updateIntervalMinutes: merged.updateIntervalMinutes,
    updateCheckStatuses: merged.updateCheckStatuses,
    autoOpenCloudflarePopup: merged.autoOpenCloudflarePopup,
    autoDeleteOfflineOnRead: merged.autoDeleteOfflineOnRead,
    desktopNotifications: merged.desktopNotifications,
    customCategories: merged.customCategories ?? [],
  };
}

export function parseSyncPayload(rawJson: string): KumoYomiSyncPayload {
  const parsed: unknown = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid cloud sync payload.');
  }
  const obj = parsed as Partial<KumoYomiSyncPayload> & { exportedAt?: number };
  if (obj.schemaVersion !== 2 && (obj.schemaVersion as unknown) !== 1) {
    throw new Error('Unsupported cloud sync payload version.');
  }

  const now = Date.now();
  return {
    schemaVersion: 2,
    syncedAt:
      typeof obj.syncedAt === 'number'
        ? obj.syncedAt
        : typeof obj.exportedAt === 'number'
          ? obj.exportedAt
          : now,
    deviceId: typeof obj.deviceId === 'string' && obj.deviceId ? obj.deviceId : 'remote',
    appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : '0.6.0',
    repositories: sanitizeRecordsWithId<RepositoryRecord>(obj.repositories, (r) =>
      isSafeHttpOrLocalUrl(r.url),
    ),
    templates: sanitizeRecordsWithId<TemplateRecord>(obj.templates),
    sources: sanitizeRecordsWithId<InstalledSourceRecord>(obj.sources, (s) =>
      isSafeHttpOrLocalUrl(s.baseUrl),
    ),
    mangas: sanitizeRecordsWithId<MangaEntity>(
      obj.mangas,
      (m) => typeof m.title === 'string' && m.title.trim().length > 0,
    ),
    mangaSources: sanitizeRecordsWithId<MangaSourceLink>(
      obj.mangaSources,
      (l) =>
        typeof l.mangaId === 'string' &&
        typeof l.sourceId === 'string' &&
        isSafeHttpOrLocalUrl(l.sourceMangaUrl),
    ),
    chapters: sanitizeRecordsWithId<ChapterEntity>(
      obj.chapters,
      (c) =>
        typeof c.mangaId === 'string' &&
        typeof c.sourceId === 'string' &&
        isSafeHttpOrLocalUrl(c.sourceChapterUrl),
    ),
    history: sanitizeRecordsWithId<ReadingHistoryEntry>(
      obj.history,
      (h) => typeof h.mangaId === 'string' && typeof h.chapterId === 'string',
    ),
    settings: extractSyncableSettings(
      obj.settings && typeof obj.settings === 'object' ? stripUnsafeKeys(obj.settings) : {},
    ),
    tombstones: normalizeTombstones(obj.tombstones, now),
  };
}

function stableSortById<T extends { id: string }>(arr: T[]): T[] {
  return [...arr].sort((a, b) => a.id.localeCompare(b.id));
}

function computeContentSignature(payload: KumoYomiSyncPayload): string {
  const sortMap = (rec: Record<string, number>) =>
    Object.keys(rec)
      .sort()
      .map((k) => [k, rec[k]]);

  return JSON.stringify({
    repositories: stableSortById(payload.repositories),
    templates: stableSortById(payload.templates),
    sources: stableSortById(payload.sources),
    mangas: stableSortById(payload.mangas),
    mangaSources: stableSortById(payload.mangaSources),
    chapters: stableSortById(payload.chapters),
    history: stableSortById(payload.history),
    settings: payload.settings,
    tombstones: {
      repositories: sortMap(payload.tombstones.repositories),
      sources: sortMap(payload.tombstones.sources),
      mangas: sortMap(payload.tombstones.mangas),
      history: sortMap(payload.tombstones.history),
    },
  });
}

function mergeChapterRecord(a: ChapterEntity, b: ChapterEntity): ChapterEntity {
  const newer = a.fetchedAt >= b.fetchedAt ? a : b;
  const older = newer === a ? b : a;
  const mergedRead = Boolean(a.read || b.read);
  return {
    ...older,
    ...newer,
    publishedAt: newer.publishedAt ?? older.publishedAt,
    read: mergedRead,
    isNew: mergedRead ? false : newer.isNew,
    lastPageRead: Math.max(a.lastPageRead ?? 0, b.lastPageRead ?? 0),
    totalPages: Math.max(a.totalPages ?? 0, b.totalPages ?? 0),
  };
}

function mergeMangaRecord(a: MangaEntity, b: MangaEntity): MangaEntity {
  const newer = a.updatedAt >= b.updatedAt ? a : b;
  const older = newer === a ? b : a;
  const categories = Array.from(
    new Set([...(older.categories ?? []), ...(newer.categories ?? [])]),
  );
  const altTitles = Array.from(new Set([...(older.altTitles ?? []), ...(newer.altTitles ?? [])]));
  const genres = Array.from(new Set([...(older.genres ?? []), ...(newer.genres ?? [])]));

  return {
    ...older,
    ...newer,
    coverUrl: newer.coverUrl || older.coverUrl,
    author: newer.author || older.author,
    artist: newer.artist || older.artist,
    description: newer.description || older.description,
    preferredReaderMode: newer.preferredReaderMode ?? older.preferredReaderMode,
    preferredReadingDirection: newer.preferredReadingDirection ?? older.preferredReadingDirection,
    categories,
    altTitles,
    genres,
    addedAt: Math.min(a.addedAt || Date.now(), b.addedAt || Date.now()),
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
  };
}

/**
 * Deterministic 2-way merge between local device state and remote cloud state,
 * respecting deletion tombstones and preserving reading progress cleanly.
 */
export function mergeSyncPayloads(
  local: KumoYomiSyncPayload,
  remote: KumoYomiSyncPayload,
  now = Date.now(),
): {
  merged: KumoYomiSyncPayload;
  changedLocal: boolean;
  changedRemote: boolean;
} {
  const tombstones = mergeTombstones(local.tombstones, remote.tombstones, now);

  // 1. Repositories
  const repoMap = new Map<string, RepositoryRecord>();
  for (const r of [...local.repositories, ...remote.repositories]) {
    const delAt = tombstones.repositories[r.id];
    if (delAt !== undefined && (r.lastFetchedAt || 0) <= delAt) continue;
    const prev = repoMap.get(r.id);
    if (!prev || (r.lastFetchedAt || 0) > (prev.lastFetchedAt || 0)) {
      repoMap.set(r.id, r);
    }
  }
  const repositories = stableSortById(Array.from(repoMap.values()));

  // 2. Templates
  const tplMap = new Map<string, TemplateRecord>();
  for (const t of [...local.templates, ...remote.templates]) {
    const repoDelAt = tombstones.repositories[t.repoId];
    if (repoDelAt !== undefined && (t.updatedAt || 0) <= repoDelAt) continue;
    const prev = tplMap.get(t.id);
    if (!prev || (t.updatedAt || 0) > (prev.updatedAt || 0)) {
      tplMap.set(t.id, t);
    }
  }
  const templates = stableSortById(Array.from(tplMap.values()));

  // 3. Sources
  const srcMap = new Map<string, InstalledSourceRecord>();
  for (const s of [...local.sources, ...remote.sources]) {
    const srcDelAt = tombstones.sources[s.id];
    const repoDelAt = tombstones.repositories[s.repoId];
    const maxDel = Math.max(srcDelAt ?? -1, repoDelAt ?? -1);
    if (maxDel >= 0 && (s.updatedAt || 0) <= maxDel) continue;
    const prev = srcMap.get(s.id);
    if (!prev || (s.updatedAt || 0) > (prev.updatedAt || 0)) {
      srcMap.set(s.id, s);
    }
  }
  const sources = stableSortById(Array.from(srcMap.values()));

  // 4. Mangas
  const mangaMap = new Map<string, MangaEntity>();
  for (const m of [...local.mangas, ...remote.mangas]) {
    const delAt = tombstones.mangas[m.id];
    if (delAt !== undefined && (m.updatedAt || 0) <= delAt) continue;
    const prev = mangaMap.get(m.id);
    mangaMap.set(m.id, prev ? mergeMangaRecord(prev, m) : m);
  }

  // 5. MangaSourceLinks
  const linkMap = new Map<string, MangaSourceLink>();
  for (const l of [...local.mangaSources, ...remote.mangaSources]) {
    if (!mangaMap.has(l.mangaId)) continue;
    const prev = linkMap.get(l.id);
    if (!prev || (l.lastSyncedAt || 0) > (prev.lastSyncedAt || 0)) {
      linkMap.set(l.id, l);
    }
  }
  const mangaSources = stableSortById(Array.from(linkMap.values()));

  // 6. Chapters (union + never lose read status or furthest page)
  const chapterMap = new Map<string, ChapterEntity>();
  for (const c of [...local.chapters, ...remote.chapters]) {
    if (!mangaMap.has(c.mangaId)) continue;
    const prev = chapterMap.get(c.id);
    chapterMap.set(c.id, prev ? mergeChapterRecord(prev, c) : c);
  }
  const chapters = stableSortById(Array.from(chapterMap.values()));

  // Recalculate unreadCount per manga based on its preferredSourceId (or first linked source)
  const chaptersByMangaSource = new Map<string, ChapterEntity[]>();
  for (const ch of chapters) {
    const k = `${ch.mangaId}::${ch.sourceId}`;
    const list = chaptersByMangaSource.get(k);
    if (list) list.push(ch);
    else chaptersByMangaSource.set(k, [ch]);
  }
  for (const m of mangaMap.values()) {
    const prefSrc =
      m.preferredSourceId ?? mangaSources.find((l) => l.mangaId === m.id)?.sourceId;
    if (!prefSrc) continue;
    const chs = chaptersByMangaSource.get(`${m.id}::${prefSrc}`);
    if (chs && chs.length > 0) {
      m.unreadCount = chs.filter((c) => !c.read).length;
    }
  }
  const mangas = stableSortById(Array.from(mangaMap.values()));

  // 7. History
  const histMap = new Map<string, ReadingHistoryEntry>();
  for (const h of [...local.history, ...remote.history]) {
    const delAt = tombstones.history[h.id];
    if (delAt !== undefined && (h.readAt || 0) <= delAt) continue;
    const prev = histMap.get(h.id);
    if (!prev || (h.readAt || 0) > (prev.readAt || 0)) {
      histMap.set(h.id, h);
    }
  }
  const history = stableSortById(Array.from(histMap.values()));

  // 8. Settings (newer syncedAt wins scalars, categories are unioned)
  const newerSettings = remote.syncedAt > local.syncedAt ? remote.settings : local.settings;
  const olderSettings = newerSettings === remote.settings ? local.settings : remote.settings;
  const mergedCategories = Array.from(
    new Set([...(olderSettings.customCategories ?? []), ...(newerSettings.customCategories ?? [])]),
  );
  const settings: SyncableAppSettings = {
    ...olderSettings,
    ...newerSettings,
    customCategories: mergedCategories,
  };

  const merged: KumoYomiSyncPayload = {
    schemaVersion: 2,
    syncedAt: Math.max(local.syncedAt, remote.syncedAt, now),
    deviceId: local.deviceId,
    appVersion: local.appVersion,
    repositories,
    templates,
    sources,
    mangas,
    mangaSources,
    chapters,
    history,
    settings,
    tombstones,
  };

  const localSig = computeContentSignature(local);
  const remoteSig = computeContentSignature(remote);
  const mergedSig = computeContentSignature(merged);

  return {
    merged,
    changedLocal: mergedSig !== localSig,
    changedRemote: mergedSig !== remoteSig,
  };
}
