import { DEFAULT_APP_SETTINGS, db, getOrCreateSettings } from '@/src/core/db/db';
import type {
  AppSettings,
  ChapterEntity,
  InstalledSourceRecord,
  KumoYomiBackupPayload,
  MangaEntity,
  MangaSourceLink,
  ReadingHistoryEntry,
  RepositoryRecord,
  TemplateRecord,
} from '@/src/core/types/manga';

export interface BackupPreviewSummary {
  schemaVersion: number;
  exportedAt?: number;
  repositoriesCount: number;
  templatesCount: number;
  sourcesCount: number;
  mangasCount: number;
  chaptersCount: number;
  historyCount: number;
}

function isSafeHttpUrlOrLocal(raw: unknown): boolean {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  if (raw.startsWith('local://')) return true;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function stripUnsafeKeys<T>(obj: T): T {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(stripUnsafeKeys) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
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

function parseValidatedBackup(rawJson: string): {
  repositories: RepositoryRecord[];
  templates: TemplateRecord[];
  sources: InstalledSourceRecord[];
  mangas: MangaEntity[];
  mangaSources: MangaSourceLink[];
  chapters: ChapterEntity[];
  history: ReadingHistoryEntry[];
  settings: Partial<AppSettings>;
  exportedAt?: number;
} {
  const parsed: unknown = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid backup file (JSON object expected).');
  }

  const payload = parsed as Partial<KumoYomiBackupPayload>;
  if (payload.schemaVersion !== 1) {
    throw new Error('Unsupported backup version.');
  }

  const repositories = sanitizeRecordsWithId<RepositoryRecord>(payload.repositories, (r) =>
    isSafeHttpUrlOrLocal(r.url),
  );
  const templates = sanitizeRecordsWithId<TemplateRecord>(payload.templates);
  const sources = sanitizeRecordsWithId<InstalledSourceRecord>(payload.sources, (s) =>
    isSafeHttpUrlOrLocal(s.baseUrl),
  );
  const mangas = sanitizeRecordsWithId<MangaEntity>(
    payload.mangas,
    (m) => typeof m.title === 'string' && m.title.trim().length > 0,
  );
  const mangaSources = sanitizeRecordsWithId<MangaSourceLink>(
    payload.mangaSources,
    (l) => typeof l.mangaId === 'string' && typeof l.sourceId === 'string' && isSafeHttpUrlOrLocal(l.sourceMangaUrl),
  );
  const chapters = sanitizeRecordsWithId<ChapterEntity>(
    payload.chapters,
    (c) => typeof c.mangaId === 'string' && typeof c.sourceId === 'string' && isSafeHttpUrlOrLocal(c.sourceChapterUrl),
  );
  const history = sanitizeRecordsWithId<ReadingHistoryEntry>(
    payload.history,
    (h) => typeof h.mangaId === 'string' && typeof h.chapterId === 'string',
  );
  const settings =
    payload.settings && typeof payload.settings === 'object'
      ? stripUnsafeKeys(payload.settings)
      : {};

  return {
    repositories,
    templates,
    sources,
    mangas,
    mangaSources,
    chapters,
    history,
    settings,
    exportedAt: typeof payload.exportedAt === 'number' ? payload.exportedAt : undefined,
  };
}

export function inspectBackupJson(rawJson: string): BackupPreviewSummary {
  const data = parseValidatedBackup(rawJson);
  return {
    schemaVersion: 1,
    exportedAt: data.exportedAt,
    repositoriesCount: data.repositories.length,
    templatesCount: data.templates.length,
    sourcesCount: data.sources.length,
    mangasCount: data.mangas.length,
    chaptersCount: data.chapters.length,
    historyCount: data.history.length,
  };
}

export async function exportBackupPayload(): Promise<KumoYomiBackupPayload> {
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

  const { googleDriveSync: _omitGoogleDriveSync, ...exportableSettings } = settings;

  return {
    schemaVersion: 1,
    exportedAt: Date.now(),
    repositories,
    templates,
    sources,
    mangas,
    mangaSources,
    chapters,
    history,
    settings: exportableSettings,
  };
}

export function triggerJsonDownload(filename: string, data: unknown, compact = false): void {
  const blob = new Blob([JSON.stringify(data, null, compact ? undefined : 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function importBackupJson(
  rawJson: string,
  options?: { mode?: 'replace' | 'merge' },
): Promise<{
  mangasCount: number;
  sourcesCount: number;
  chaptersCount: number;
  mode: 'replace' | 'merge';
}> {
  const mode = options?.mode ?? 'replace';
  const data = parseValidatedBackup(rawJson);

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
      db.offlineChapters,
      db.chapterPageBlobs,
      db.chapterPageLists,
      db.pendingResume,
    ],
    async () => {
      if (mode === 'replace') {
        await Promise.all([
          db.repositories.clear(),
          db.templates.clear(),
          db.sources.clear(),
          db.mangas.clear(),
          db.mangaSources.clear(),
          db.chapters.clear(),
          db.history.clear(),
          db.offlineChapters.clear(),
          db.chapterPageBlobs.clear(),
          db.chapterPageLists.clear(),
          db.pendingResume.clear(),
        ]);

        if (data.repositories.length) await db.repositories.bulkPut(data.repositories);
        if (data.templates.length) await db.templates.bulkPut(data.templates);
        if (data.sources.length) await db.sources.bulkPut(data.sources);
        if (data.mangas.length) await db.mangas.bulkPut(data.mangas);
        if (data.mangaSources.length) await db.mangaSources.bulkPut(data.mangaSources);
        if (data.chapters.length) await db.chapters.bulkPut(data.chapters);
        if (data.history.length) await db.history.bulkPut(data.history);
        const currentSettings = await db.settings.get('default');
        const { googleDriveSync: _incomingSync, ...cleanIncomingSettings } = data.settings;
        await db.settings.put({
          ...DEFAULT_APP_SETTINGS,
          ...cleanIncomingSettings,
          ...(currentSettings?.googleDriveSync
            ? { googleDriveSync: currentSettings.googleDriveSync }
            : {}),
          id: 'default',
        });
        return;
      }

      // Merge mode: preserve existing data and combine progress cleanly
      if (data.repositories.length) {
        for (const repo of data.repositories) {
          const existing = await db.repositories.get(repo.id);
          if (!existing || repo.lastFetchedAt >= existing.lastFetchedAt) {
            await db.repositories.put(repo);
          }
        }
      }
      if (data.templates.length) {
        for (const tpl of data.templates) {
          const existing = await db.templates.get(tpl.id);
          if (!existing || tpl.updatedAt >= existing.updatedAt) {
            await db.templates.put(tpl);
          }
        }
      }
      if (data.sources.length) {
        for (const src of data.sources) {
          const existing = await db.sources.get(src.id);
          if (!existing) {
            await db.sources.put(src);
          } else if (src.updatedAt > existing.updatedAt) {
            await db.sources.put({
              ...src,
              favorite: existing.favorite || src.favorite,
            });
          }
        }
      }
      if (data.mangas.length) {
        for (const m of data.mangas) {
          const existing = await db.mangas.get(m.id);
          if (!existing) {
            await db.mangas.put(m);
          } else {
            const mergedCats = Array.from(
              new Set([...(existing.categories ?? []), ...(m.categories ?? [])]),
            );
            await db.mangas.put({
              ...existing,
              favorite: existing.favorite || m.favorite,
              categories: mergedCats,
              preferredReaderMode: existing.preferredReaderMode ?? m.preferredReaderMode,
              preferredReadingDirection:
                existing.preferredReadingDirection ?? m.preferredReadingDirection,
              updatedAt: Math.max(existing.updatedAt, m.updatedAt),
            });
          }
        }
      }
      if (data.mangaSources.length) {
        for (const link of data.mangaSources) {
          const existing = await db.mangaSources.get(link.id);
          if (!existing || link.lastSyncedAt >= existing.lastSyncedAt) {
            await db.mangaSources.put(link);
          }
        }
      }
      if (data.chapters.length) {
        for (const ch of data.chapters) {
          const existing = await db.chapters.get(ch.id);
          if (!existing) {
            await db.chapters.put(ch);
          } else {
            const mergedRead = existing.read || ch.read;
            await db.chapters.put({
              ...existing,
              read: mergedRead,
              isNew: mergedRead ? false : existing.isNew || ch.isNew,
              lastPageRead: Math.max(existing.lastPageRead, ch.lastPageRead),
              totalPages: Math.max(existing.totalPages, ch.totalPages),
            });
          }
        }
      }
      if (data.history.length) {
        for (const h of data.history) {
          const existing = await db.history.get(h.id);
          if (!existing || h.readAt > existing.readAt) {
            await db.history.put(h);
          }
        }
      }
      const currentSettings = await getOrCreateSettings();
      const mergedCategories = Array.from(
        new Set([
          ...(currentSettings.customCategories ?? []),
          ...(data.settings.customCategories ?? []),
        ]),
      );
      await db.settings.put({
        ...currentSettings,
        customCategories: mergedCategories,
        id: 'default',
      });
    },
  );

  return {
    mangasCount: data.mangas.length,
    sourcesCount: data.sources.length,
    chaptersCount: data.chapters.length,
    mode,
  };
}
