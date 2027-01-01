import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, ChapterEntity, InstalledSourceRecord, MangaEntity, MangaSourceLink, ReadingHistoryEntry } from '@/src/core/types/manga';

const mocks = vi.hoisted(() => {
  class MockGoogleDriveAuthError extends Error {
    readonly code: string;
    constructor(code: string, message = code) { super(message); this.code = code; }
  }
  const defaultSettings: AppSettings = {
    id: 'default', readerMode: 'webtoon', readingDirection: 'ltr', webtoonWidth: 800,
    doublePageOffset: false, preloadPagesCount: 3, updateIntervalMinutes: 60, customCategories: [],
  };
  const state = {
    txMode: null as 'r' | 'rw' | null,
    mangas: [] as MangaEntity[], mangaSources: [] as MangaSourceLink[],
    pending: [] as import('@/src/core/sync/portable').PendingResume[],
    chapters: [] as ChapterEntity[], history: [] as ReadingHistoryEntry[],
    settings: [] as AppSettings[], sources: [] as InstalledSourceRecord[],
  };
  const assertWritable = (): void => { if (state.txMode === 'r') throw new Error('Read-only transaction'); };
  const table = <T extends { id: string }>(get: () => T[], set: (rows: T[]) => void) => {
    const upsert = (rows: readonly T[]): void => {
      assertWritable();
      const map = new Map(get().map((r) => [r.id, r]));
      for (const r of rows) map.set(r.id, structuredClone(r));
      set([...map.values()]);
    };
    return {
      bulkDelete: vi.fn(async (ids: string[]) => { assertWritable(); set(get().filter(r => !ids.includes(r.id))); }),
      toArray: vi.fn(async () => get().map((r) => structuredClone(r))),
      get: vi.fn(async (id: string) => { const h = get().find((r) => r.id === id); return h ? structuredClone(h) : undefined; }),
      put: vi.fn(async (row: T) => upsert([row])),
      bulkPut: vi.fn(async (rows: readonly T[]) => upsert(rows)),
      bulkAdd: vi.fn(async (rows: readonly T[]) => {
        assertWritable();
        const ids = new Set(get().map((r) => r.id));
        if (rows.some((r) => ids.has(r.id))) throw new Error('Duplicate key');
        set([...get(), ...rows.map((r) => structuredClone(r))]);
      }),
    };
  };
  const db = {
    mangas: table(() => state.mangas, (r) => { state.mangas = r; }),
    mangaSources: table(() => state.mangaSources, (r) => { state.mangaSources = r; }),
    chapters: table(() => state.chapters, (r) => { state.chapters = r; }),
    pendingResume: table(() => state.pending, (r) => { state.pending = r; }),
    history: table(() => state.history, (r) => { state.history = r; }),
    settings: table(() => state.settings, (r) => { state.settings = r; }),
    sources: table(() => state.sources, (r) => { state.sources = r; }),
    transaction: vi.fn(async (mode: 'r' | 'rw', _t: readonly unknown[], fn: () => Promise<unknown>) => {
      const prev = state.txMode; state.txMode = mode;
      try { return await fn(); } finally { state.txMode = prev; }
    }),
  };
  return {
    MockGoogleDriveAuthError, defaultSettings, state, db,
    syncUnreadNewBadge: vi.fn(async (): Promise<void> => {}),
    scheduleDebouncedCloudSync: vi.fn((): void => {}),
    readAndroidLibrary: vi.fn(async (_token: string): Promise<string | null> => null),
    sendBrowserLibrary: vi.fn(async (_token: string, _text: string): Promise<void> => {}),
    getValidGoogleAccessToken: vi.fn(async (_id: string, _opts?: { allowInteractive?: boolean; loginHint?: string }): Promise<{ accessToken: string; email?: string }> =>
      ({ accessToken: 'tok-1', email: 'reader@example.org' })),
    invalidateStoredGoogleAccessToken: vi.fn(async (): Promise<void> => {}),
    resolveEffectiveGoogleClientId: vi.fn((id?: string): string => id ?? 'default-client'),
  };
});

vi.mock('@/src/core/db/db', () => ({
  db: mocks.db, DEFAULT_APP_SETTINGS: mocks.defaultSettings,
  hashStableId: (s: string) => s.replace(/[^a-z0-9]/gi, '_').toLowerCase(),
  normalizeMangaKey: (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' '),
}));
vi.mock('@/src/core/db/mangaRepository', () => ({ syncUnreadNewBadge: mocks.syncUnreadNewBadge }));
vi.mock('@/src/core/sync/syncTriggers', () => ({ scheduleDebouncedCloudSync: mocks.scheduleDebouncedCloudSync }));
vi.mock('@/src/core/sync/googleDriveClient', () => ({ readAndroidLibrary: mocks.readAndroidLibrary, sendBrowserLibrary: mocks.sendBrowserLibrary }));
vi.mock('@/src/core/sync/googleAuth', () => ({
  GoogleDriveAuthError: mocks.MockGoogleDriveAuthError, getValidGoogleAccessToken: mocks.getValidGoogleAccessToken,
  invalidateStoredGoogleAccessToken: mocks.invalidateStoredGoogleAccessToken, resolveEffectiveGoogleClientId: mocks.resolveEffectiveGoogleClientId,
}));

import { serializeLibrary, type PortableItem, type PortableLibrary } from '@/src/core/sync/portableCodec';
import { exportPortable, mergePortable, receivePortable, sendPortable } from '@/src/core/sync/portableExchange';

const BASE = Date.now() - 60_000, T0 = BASE - 30_000, T1 = BASE - 20_000, T2 = BASE - 10_000;
const URL_SF = 'https://example.org/series/starfall', URL_DW = 'https://example.org/series/driftwood', URL_NJ = 'https://example.org/series/nightjar';

const mkManga = (id: string, title: string, favorite: boolean, categories: string[], unreadCount: number): MangaEntity => ({
  id, normalizedKey: title.toLowerCase(), title, altTitles: [], publicationStatus: 'unknown', genres: [],
  favorite, libraryStatus: 'reading', categories, preferredSourceId: 's1', unreadCount, addedAt: T0, updatedAt: T0,
});
const mkCh = (id: string, mangaId: string, url: string, num: number, lastPageRead: number, totalPages: number, isNew: boolean): ChapterEntity => ({
  id, mangaId, sourceId: 's1', sourceChapterUrl: url, title: `Ch ${num}`, chapterNumber: num,
  orderIndex: num - 1, read: false, lastPageRead, totalPages, isNew, fetchedAt: T0,
});
const mkLib = (items: PortableItem[], platform: 'android' | 'browser' = 'android'): PortableLibrary =>
  ({ format: 'kumoyomi.library', version: 1, platform, exportedAt: BASE, items });
const setSettings = (patch: Partial<AppSettings>): void => { mocks.state.settings = [{ ...(mocks.state.settings[0] ?? mocks.defaultSettings), ...patch }]; };
const expectNoWrites = (): void => {
  [mocks.db.mangas.bulkPut, mocks.db.chapters.bulkPut, mocks.db.history.bulkPut, mocks.db.settings.put, mocks.syncUnreadNewBadge, mocks.scheduleDebouncedCloudSync]
    .forEach((fn) => expect(fn).not.toHaveBeenCalled());
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.txMode = null;
  mocks.state.mangas = [mkManga('m1', 'Starfall', false, [], 2), mkManga('m2', 'Driftwood', true, ['Action'], 1), mkManga('m3', 'Nightjar', false, [], 0)];
  mocks.state.mangaSources = [
    { id: 'ms1', mangaId: 'm1', sourceId: 's1', sourceMangaUrl: URL_SF, sourceTitle: 'Starfall', lastSyncedAt: T0 },
    { id: 'ms2', mangaId: 'm2', sourceId: 's1', sourceMangaUrl: URL_DW, sourceTitle: 'Driftwood', lastSyncedAt: T0 },
    { id: 'ms3', mangaId: 'm3', sourceId: 's1', sourceMangaUrl: URL_NJ, sourceTitle: 'Nightjar', lastSyncedAt: T0 },
  ];
  mocks.state.chapters = [mkCh('c1', 'm1', `${URL_SF}/c1`, 1, 4, 20, false), mkCh('c2', 'm1', `${URL_SF}/c2`, 2, 0, 20, true), mkCh('c3', 'm2', `${URL_DW}/c1`, 1, 0, 12, true)];
  mocks.state.history = [{ id: 'hist_m1', mangaId: 'm1', chapterId: 'c1', sourceId: 's1', mangaTitle: 'Starfall', chapterTitle: 'Ch 1', pageIndex: 4, totalPages: 20, readAt: T0 }];
  mocks.state.pending = [];
  mocks.state.sources = [];
  mocks.state.settings = [{
    ...mocks.defaultSettings, customCategories: ['Action'],
    googleDriveSync: { connected: true, clientId: 'custom-client', accountEmail: 'Reader@example.org', autoSync: false, syncIntervalMinutes: 30 },
    syncTombstones: { repositories: {}, sources: {}, mangas: {}, history: {} },
  }];
});

describe('portableExchange', () => {
  it('exports browser library in a read-only transaction', async () => {
    const out = await exportPortable();
    expect(mocks.db.transaction).toHaveBeenCalledWith('r', expect.any(Array), expect.any(Function));
    expect(out.platform).toBe('browser');
    expect(out.items.map((i) => i.url)).toEqual([URL_SF, URL_DW]);
    expect(out.items[0]?.progress).toMatchObject({ url: `${URL_SF}/c1`, pageIndex: 4, readAt: T0 });
  });

  it('keeps preview strictly read-only without writes or side effects', async () => {
    const before = structuredClone(mocks.state);
    const incoming = mkLib([
      { url: URL_SF, title: 'Starfall', favorite: true, categories: ['Sci-Fi'], updatedAt: T1, progress: { url: `${URL_SF}/c2`, number: 2, pageIndex: 19, totalPages: 20, readAt: T1 } },
      { url: 'https://example.org/series/unknown', title: 'Unknown', favorite: true, categories: [], updatedAt: T1 },
    ]);
    expect(await mergePortable(incoming, false)).toEqual({ deferred: 0, matched: 1, favoriteChanges: 1, progressChanges: 1, unmatched: ['Unknown'], skippedProgress: 0 });
    expect(mocks.db.transaction).toHaveBeenCalledWith('r', expect.any(Array), expect.any(Function));
    expectNoWrites();
    expect(mocks.state).toEqual(before);
  });

  it('lets a later local history edit win at apply time', async () => {
    const incoming = mkLib([{ url: URL_SF, title: 'Starfall', favorite: false, categories: [], updatedAt: T1, progress: { url: `${URL_SF}/c1`, number: 1, pageIndex: 10, totalPages: 20, readAt: T1 } }]);
    expect((await mergePortable(incoming, false, false)).progressChanges).toBe(1);
    mocks.state.history = [{ id: 'hist_m1', mangaId: 'm1', chapterId: 'c2', sourceId: 's1', mangaTitle: 'Starfall', chapterTitle: 'Ch 2', pageIndex: 15, totalPages: 20, readAt: T2 }];
    expect(await mergePortable(incoming, false, true)).toMatchObject({ matched: 1, progressChanges: 0, skippedProgress: 1 });
    expect(mocks.state.history[0]).toMatchObject({ chapterId: 'c2', pageIndex: 15, readAt: T2 });
    expect(mocks.state.chapters.find((c) => c.id === 'c1')?.lastPageRead).toBe(4);
    expectNoWrites();
  });

  it('adds new categories case-insensitively and is idempotent on re-apply', async () => {
    const incoming = mkLib([
      { url: URL_SF, title: 'Starfall', favorite: true, categories: ['action', 'Sci-Fi'], updatedAt: T1, progress: { url: `${URL_SF}/c2`, number: 2, pageIndex: 19, totalPages: 20, readAt: T1 } },
      { url: URL_DW, title: 'Driftwood', favorite: true, categories: ['action', 'Cozy'], updatedAt: T1 },
    ]);
    expect(await mergePortable(incoming, false, true)).toEqual({ deferred: 0, matched: 2, favoriteChanges: 2, progressChanges: 1, unmatched: [], skippedProgress: 0 });
    expect(mocks.state.settings[0]?.customCategories).toEqual(['Action', 'Sci-Fi', 'Cozy']);
    expect(mocks.state.mangas.find((m) => m.id === 'm1')).toMatchObject({ favorite: true, unreadCount: 1 });
    expect(mocks.state.mangas.find((m) => m.id === 'm2')?.categories).toEqual(['Action', 'Cozy']);
    expect(mocks.state.chapters.find((c) => c.id === 'c2')).toMatchObject({ read: true, lastPageRead: 19, isNew: false });
    expect(mocks.syncUnreadNewBadge).toHaveBeenCalledTimes(1);
    expect(mocks.scheduleDebouncedCloudSync).toHaveBeenCalledTimes(1);

    const afterFirst = structuredClone(mocks.state);
    vi.clearAllMocks();
    expect(await mergePortable(incoming, false, true)).toEqual({ deferred: 0, matched: 2, favoriteChanges: 0, progressChanges: 0, unmatched: [], skippedProgress: 1 });
    expectNoWrites();
    expect(mocks.state).toEqual(afterFirst);
  });

  it('blocks restoring tombstoned deleted history and preserves chapter and unreadCount', async () => {
    setSettings({ syncTombstones: { repositories: {}, sources: {}, mangas: {}, history: { hist_m2: T1 } } });
    const incoming = mkLib([{ url: URL_DW, title: 'Driftwood', favorite: true, categories: ['Action', 'Mystery'], updatedAt: T1, progress: { url: `${URL_DW}/c1`, number: 1, pageIndex: 11, totalPages: 12, readAt: T1 } }]);
    expect(await mergePortable(incoming, false, true)).toEqual({ deferred: 0, matched: 1, favoriteChanges: 1, progressChanges: 0, unmatched: [], skippedProgress: 1 });
    expect(mocks.state.history.find((h) => h.mangaId === 'm2')).toBeUndefined();
    expect(mocks.state.chapters.find((c) => c.id === 'c3')).toMatchObject({ read: false, lastPageRead: 0, isNew: true });
    expect(mocks.state.mangas.find((m) => m.id === 'm2')).toMatchObject({ unreadCount: 1, categories: ['Action', 'Mystery'] });
    expect(mocks.db.chapters.bulkPut).not.toHaveBeenCalled();
    expect(mocks.db.history.bulkPut).not.toHaveBeenCalled();
  });

  it('blocks empty or non-browser uploads before contacting auth or Drive', async () => {
    const item: PortableItem = { url: URL_SF, title: 'Starfall', favorite: true, categories: [], updatedAt: T1 };
    await expect(sendPortable(mkLib([], 'browser'))).rejects.toThrow('Empty browser transfer');
    await expect(sendPortable(mkLib([item], 'android'))).rejects.toThrow('Empty browser transfer');
    expect(mocks.getValidGoogleAccessToken).not.toHaveBeenCalled();
    expect(mocks.sendBrowserLibrary).not.toHaveBeenCalled();
  });

  it('retries Drive once on needs_reauth, stops after one retry, and skips retry on other errors', async () => {
    const payload = mkLib([{ url: URL_SF, title: 'Starfall', favorite: true, categories: [], updatedAt: T1 }], 'browser');
    mocks.getValidGoogleAccessToken.mockResolvedValueOnce({ accessToken: 'tok-1', email: 'reader@example.org' }).mockResolvedValueOnce({ accessToken: 'tok-2', email: 'reader@example.org' });
    mocks.sendBrowserLibrary.mockRejectedValueOnce(new mocks.MockGoogleDriveAuthError('needs_reauth')).mockResolvedValueOnce(undefined);
    await sendPortable(payload);
    expect(mocks.invalidateStoredGoogleAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.getValidGoogleAccessToken).toHaveBeenCalledWith('custom-client', { allowInteractive: true, loginHint: 'Reader@example.org' });
    expect(mocks.sendBrowserLibrary).toHaveBeenNthCalledWith(1, 'tok-1', expect.any(String));
    expect(mocks.sendBrowserLibrary).toHaveBeenNthCalledWith(2, 'tok-2', expect.any(String));

    vi.clearAllMocks();
    mocks.readAndroidLibrary.mockRejectedValueOnce(new mocks.MockGoogleDriveAuthError('needs_reauth')).mockRejectedValueOnce(new mocks.MockGoogleDriveAuthError('needs_reauth'));
    await expect(receivePortable()).rejects.toThrow('needs_reauth');
    expect(mocks.invalidateStoredGoogleAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.readAndroidLibrary).toHaveBeenCalledTimes(2);

    vi.clearAllMocks();
    mocks.readAndroidLibrary.mockRejectedValueOnce(new mocks.MockGoogleDriveAuthError('forbidden'));
    await expect(receivePortable()).rejects.toThrow('forbidden');
    expect(mocks.invalidateStoredGoogleAccessToken).not.toHaveBeenCalled();
    expect(mocks.readAndroidLibrary).toHaveBeenCalledTimes(1);
  });

  it('does not send if a linked Drive account cannot be confirmed', async () => {
    mocks.getValidGoogleAccessToken.mockResolvedValueOnce({ accessToken: 'tok-anon' });
    await expect(sendPortable(await exportPortable())).rejects.toThrow('Drive account changed');
    expect(mocks.sendBrowserLibrary).not.toHaveBeenCalled();
    expect(mocks.invalidateStoredGoogleAccessToken).toHaveBeenCalledTimes(1);
  });

  it('queues an approved position once and rechecks the local chapter on a later import', async () => {
    const saved = mocks.state.chapters;
    mocks.state.chapters = [];
    const incoming = mkLib([{ url: URL_SF, title: 'Starfall', favorite: false, categories: [], updatedAt: T1,
      progress: { url: URL_SF + '/c2', number: 2, pageIndex: 2, totalPages: 20, readAt: T1 } }]);
    expect(await mergePortable(incoming, false)).toMatchObject({ deferred: 1 });
    expect(mocks.state.pending).toEqual([]);
    expect(await mergePortable(incoming, false, true)).toMatchObject({ deferred: 1, progressChanges: 0 });
    expect(mocks.state.pending).toHaveLength(1);
    expect(await mergePortable(incoming, false, true)).toMatchObject({ deferred: 0, progressChanges: 0 });
    mocks.state.chapters = saved;
    expect(await mergePortable(incoming, false, true)).toMatchObject({ deferred: 0, progressChanges: 1 });
    expect(mocks.state.pending).toEqual([]);
    expect(mocks.state.history[0]).toMatchObject({ chapterId: 'c2', pageIndex: 2 });
  });

  it('enforces account switching safety and disconnected Drive guard', async () => {
    mocks.getValidGoogleAccessToken.mockResolvedValueOnce({ accessToken: 'tok-other', email: 'other@example.org' });
    await expect(receivePortable()).rejects.toThrow('Drive account changed');
    expect(mocks.invalidateStoredGoogleAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.getValidGoogleAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.readAndroidLibrary).not.toHaveBeenCalled();

    vi.clearAllMocks();
    setSettings({ googleDriveSync: { connected: false, autoSync: false, syncIntervalMinutes: 30 } });
    await expect(receivePortable()).rejects.toThrow('Connect Google Drive first');
    expect(mocks.getValidGoogleAccessToken).not.toHaveBeenCalled();
  });

  it('accepts Android origin or null and rejects browser-origin files fetched over Drive', async () => {
    const item: PortableItem = { url: URL_SF, title: 'Starfall', favorite: true, categories: [], updatedAt: T1 };
    mocks.readAndroidLibrary.mockResolvedValueOnce(null);
    await expect(receivePortable()).resolves.toBeNull();
    mocks.readAndroidLibrary.mockResolvedValueOnce(serializeLibrary(mkLib([item], 'android'), BASE));
    expect(await receivePortable()).toMatchObject({ platform: 'android', items: [expect.objectContaining({ url: URL_SF })] });
    mocks.readAndroidLibrary.mockResolvedValueOnce(serializeLibrary(mkLib([item], 'browser'), BASE));
    await expect(receivePortable()).rejects.toThrow('Unexpected library origin');
  });
});
