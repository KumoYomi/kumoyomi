import { db, DEFAULT_APP_SETTINGS } from '@/src/core/db/db';
import { syncUnreadNewBadge } from '@/src/core/db/mangaRepository';
import {
  getValidGoogleAccessToken,
  GoogleDriveAuthError,
  invalidateStoredGoogleAccessToken,
  resolveEffectiveGoogleClientId,
} from './googleAuth';
import { readAndroidLibrary, sendBrowserLibrary } from './googleDriveClient';
import { planLibraryImport, projectLibrary, type LibrarySnapshot } from './portable';
import { parseLibrary, serializeLibrary, type PortableLibrary } from './portableCodec';
import { seedFavorites } from './portableFavorites';
import { scheduleDebouncedCloudSync } from './syncTriggers';

const libraryTables = [db.mangas, db.mangaSources, db.chapters, db.history];

async function snapshot(): Promise<LibrarySnapshot> {
  const [mangas, mangaSources, chapters, history] = await Promise.all(
    [db.mangas.toArray(), db.mangaSources.toArray(), db.chapters.toArray(), db.history.toArray()] as const,
  );
  return { mangas, mangaSources, chapters, history };
}

export async function exportPortable(): Promise<PortableLibrary> {
  const data = await db.transaction('r', libraryTables, snapshot);
  return projectLibrary(data, Date.now());
}

export interface ImportSummary {
  deferred: number;
  matched: number;
  favoriteChanges: number;
  progressChanges: number;
  unmatched: string[];
  skippedProgress: number;
}

export async function mergePortable(
  library: PortableLibrary,
  includeNew: boolean,
  apply = false,
): Promise<ImportSummary> {
  // A preview never writes. Recompute from the live database at confirmation time.
  const result = await db.transaction(apply ? 'rw' : 'r', [...libraryTables, db.settings, db.sources, db.pendingResume], async () => {
    const data = await snapshot();
    const settings = (await db.settings.get('default')) ?? DEFAULT_APP_SETTINGS;
    const now = Date.now();
    const newItems = includeNew
      ? seedFavorites(data, await db.sources.toArray(), library, now, settings.syncTombstones?.mangas)
      : { mangas: [], mangaSources: [] };
    const plan = planLibraryImport({
      ...data,
      mangas: [...data.mangas, ...newItems.mangas],
      mangaSources: [...data.mangaSources, ...newItems.mangaSources],
    }, library, now, {
      queued: await db.pendingResume.toArray(),
      deleted: settings.syncTombstones?.history,
    });
    const { mangas, chapters, history, deferred } = plan;
    const existing = new Map(data.mangas.map(m => [m.id, m]));
    const favoriteChanges = mangas.filter(m => {
      const current = existing.get(m.id);
      return m.favorite && (!current?.favorite || (m.categories?.length ?? 0) > (current.categories?.length ?? 0));
    }).length;
    if (apply && (favoriteChanges || history.length || deferred.length)) {
      const added = new Set(mangas.map(m => m.id));
      const links = newItems.mangaSources.filter(link => added.has(link.mangaId));
      if (mangas.length) await db.mangas.bulkPut(mangas);
      if (links.length) await db.mangaSources.bulkAdd(links);
      if (chapters.length) await db.chapters.bulkPut(chapters);
      if (history.length) {
        await db.history.bulkPut(history);
        await db.pendingResume.bulkDelete(history.map(row => row.mangaId));
      }
      if (deferred.length) await db.pendingResume.bulkPut(deferred);
      const known = new Set((settings.customCategories ?? []).map(s => s.toLowerCase()));
      const additions = plan.categories.filter(s => !known.has(s.toLowerCase()));
      if (additions.length) {
        await db.settings.put({ ...settings, customCategories: [...(settings.customCategories ?? []), ...additions] });
      }
    }
    return {
      matched: plan.matched, favoriteChanges, progressChanges: history.length,
      unmatched: plan.unmatched.map(item => item.title),
      skippedProgress: plan.skippedProgress, deferred: deferred.length,
    };
  });
  if (apply && (result.favoriteChanges || result.progressChanges)) {
    void syncUnreadNewBadge().catch(() => {});
    scheduleDebouncedCloudSync();
  }
  return result;
}

async function withDrive<T>(action: (token: string) => Promise<T>): Promise<T> {
  const account = (await db.settings.get('default'))?.googleDriveSync;
  if (!account?.connected) throw new Error('Connect Google Drive first');
  const id = resolveEffectiveGoogleClientId(account.clientId);
  async function attempt() {
    const auth = await getValidGoogleAccessToken(id, { allowInteractive: true, loginHint: account?.accountEmail });
    if (account?.accountEmail && account.accountEmail.toLowerCase() !== auth.email?.toLowerCase()) {
      await invalidateStoredGoogleAccessToken();
      throw new Error('Drive account changed');
    }
    return action(auth.accessToken);
  }
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof GoogleDriveAuthError) || error.code !== 'needs_reauth') throw error;
    await invalidateStoredGoogleAccessToken();
    return attempt();
  }
}

export async function sendPortable(library: PortableLibrary): Promise<void> {
  if (library.platform !== 'browser' || !library.items.length) throw new Error('Empty browser transfer');
  const text = serializeLibrary(library);
  return withDrive(token => sendBrowserLibrary(token, text));
}

export async function receivePortable(): Promise<PortableLibrary | null> {
  const text = await withDrive(readAndroidLibrary);
  if (text == null) return null;
  const library = parseLibrary(text);
  if (library.platform !== 'android') throw new Error('Unexpected library origin');
  return library;
}
