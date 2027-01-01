import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingResume } from '@/src/core/sync/portable';
import type { PortableItem, PortableProgress } from '@/src/core/sync/portableCodec';
import type { AppSettings, ChapterEntity, MangaEntity, MangaSourceLink, ReadingHistoryEntry } from '@/src/core/types/manga';
import type { ParsedChapterItem } from '@/src/core/types/source';

type DbState = {
  mangas: MangaEntity[]; mangaSources: MangaSourceLink[]; chapters: ChapterEntity[];
  history: ReadingHistoryEntry[]; settings: AppSettings[]; pendingResume: PendingResume[];
};
type TableName = keyof DbState;

const mocks = vi.hoisted(() => {
  const defaultSettings: AppSettings = {
    id: 'default', readerMode: 'webtoon', readingDirection: 'ltr', webtoonWidth: 800,
    doublePageOffset: false, preloadPagesCount: 3, updateIntervalMinutes: 60, customCategories: [],
  };
  const state: DbState = { mangas: [], mangaSources: [], chapters: [], history: [], settings: [], pendingResume: [] };
  let activeTx: { mode: 'r' | 'rw'; tables: Set<TableName> } | null = null;

  const run = <R>(name: TableName, write: boolean, fn: () => R): R => {
    if (!activeTx) throw new Error(`Unexpected DB access on "${name}" outside a transaction`);
    if (!activeTx.tables.has(name)) throw new Error(`Table "${name}" is not in active transaction`);
    if (write && activeTx.mode === 'r') throw new Error(`Write to "${name}" in read-only transaction`);
    return fn();
  };
  const matchIdx = (row: object, index: string, value: unknown): boolean => {
    const rec = row as Record<string, unknown>;
    if (!index.startsWith('[') || !index.endsWith(']')) return rec[index] === value;
    const fields = index.slice(1, -1).split('+');
    return Array.isArray(value) && fields.length === value.length && fields.every((f, i) => rec[f] === value[i]);
  };
  const table = <K extends TableName>(name: K) => {
    type T = DbState[K][number];
    const get = (): T[] => state[name] as unknown as T[];
    const set = (rows: T[]): void => { (state as Record<TableName, unknown>)[name] = rows; };
    const byIdx = (idx: string, val: unknown) => get().filter((r) => matchIdx(r, idx, val));
    const del = (pred: (r: T) => boolean) => run(name, true, () => {
      const cur = get(), kept = cur.filter((r) => !pred(r));
      set(kept);
      return cur.length - kept.length;
    });
    const upsert = (rows: readonly T[]) => run(name, true, () => {
      const map = new Map<string, T>(get().map((r): [string, T] => [r.id, r]));
      rows.forEach((r) => map.set(r.id, structuredClone(r)));
      set([...map.values()]);
    });
    return {
      __tableName: name as TableName,
      get: vi.fn(async (id: string) => run(name, false, () => structuredClone(get().find((r) => r.id === id)))),
      toArray: vi.fn(async () => run(name, false, () => structuredClone(get()))),
      put: vi.fn(async (row: T) => { upsert([row]); return row.id; }),
      bulkPut: vi.fn(async (rows: readonly T[]) => upsert(rows)),
      update: vi.fn(async (id: string, patch: Partial<T>) => run(name, true, () => {
        if (!get().some((r) => r.id === id)) return 0;
        set(get().map((r) => (r.id === id ? Object.assign({} as T, r, structuredClone(patch)) : r)));
        return 1;
      })),
      delete: vi.fn(async (id: string) => { del((r) => r.id === id); }),
      where: vi.fn((idx: string) => ({ equals: (val: unknown) => ({
        toArray: async () => run(name, false, () => structuredClone(byIdx(idx, val))),
        first: async () => run(name, false, () => structuredClone(byIdx(idx, val)[0])),
        delete: async () => del((r) => matchIdx(r, idx, val)),
      }) })),
    };
  };
  const db = {
    mangas: table('mangas'), mangaSources: table('mangaSources'), chapters: table('chapters'),
    history: table('history'), settings: table('settings'), pendingResume: table('pendingResume'),
    transaction: vi.fn(async <R>(mode: 'r' | 'rw', tables: readonly { readonly __tableName?: TableName }[], fn: () => Promise<R>): Promise<R> => {
      const prev = activeTx, snap = prev === null ? structuredClone(state) : null;
      activeTx = { mode, tables: new Set(tables.flatMap((t) => (t.__tableName ? [t.__tableName] : []))) };
      try { return await fn(); }
      catch (err) { if (snap) Object.assign(state, snap); throw err; }
      finally { activeTx = prev; }
    }),
  };
  return { defaultSettings, state, db, resetTx: () => { activeTx = null; } };
});

vi.mock('@/src/core/db/db', () => ({
  db: mocks.db, DEFAULT_APP_SETTINGS: mocks.defaultSettings,
  getOrCreateSettings: vi.fn(async () => structuredClone(mocks.state.settings[0] ?? mocks.defaultSettings)),
  normalizeMangaKey: (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ''),
  hashStableId: (s: string) => `id_${encodeURIComponent(s)}`,
}));
vi.mock('@/src/core/extension/browserBridge', () => ({ notifyBadgeCount: vi.fn(async () => {}) }));
vi.mock('@/src/core/parser/coverQuality', () => ({ isLowResCoverUrl: vi.fn(() => false), shouldReplaceCoverUrl: vi.fn(() => false) }));
vi.mock('@/src/core/sync/syncTriggers', () => ({ scheduleDebouncedCloudSync: vi.fn() }));

import { syncSourceChapters } from '@/src/core/db/mangaRepository';
import { planLibraryImport } from '@/src/core/sync/portable';

const BASE = Date.now() - 60_000, T0 = BASE - 30_000, T1 = BASE - 20_000, T2 = BASE - 10_000;
const URL_SF = 'https://example.org/series/starfall', URL_SF_MIRROR = 'https://mirror.example.org/series/starfall';
const URL_DW = 'https://example.org/series/driftwood', COVER_SF = 'https://example.org/covers/starfall.jpg';

const mkManga = (id: string, title: string, overrides: Partial<MangaEntity> = {}): MangaEntity => ({
  id, normalizedKey: title.toLowerCase().replace(/[^a-z0-9]+/g, ''), title, altTitles: [], publicationStatus: 'unknown',
  genres: [], favorite: false, libraryStatus: 'reading', preferredSourceId: 's1', unreadCount: 0, addedAt: T0, updatedAt: T0, ...overrides,
});
const mkLink = (id: string, mangaId: string, sourceId: string, sourceMangaUrl: string, sourceTitle: string): MangaSourceLink => ({ id, mangaId, sourceId, sourceMangaUrl, sourceTitle, lastSyncedAt: T0 });
const mkCh = (url: string, title: string, chapterNumber: number | null): ParsedChapterItem => ({ url, title, chapterNumber });
const mkChs = (base: string, nums: readonly number[], slug = 'ch-', label = 'Ch') => nums.map((n) => mkCh(`${base}/${slug}${n}`, `${label} ${n}`, n));
const mkItem = (series: 'sf' | 'dw', url: string | null, number: number | null, pageIndex: number, totalPages: number, readAt = T1, seriesUrl?: string): PortableItem => ({
  url: seriesUrl ?? (series === 'sf' ? URL_SF : URL_DW), title: series === 'sf' ? 'Starfall' : 'Driftwood',
  favorite: false, categories: [], updatedAt: readAt, progress: { url, number, pageIndex, totalPages, readAt },
});
const mkHistory = (mangaId: string, chapterId: string, overrides: Partial<ReadingHistoryEntry> = {}): ReadingHistoryEntry => ({
  id: `hist_${mangaId}`, mangaId, chapterId, sourceId: 's2', mangaTitle: mangaId === 'm1' ? 'Starfall' : 'Driftwood',
  chapterTitle: 'Ch 1', pageIndex: 0, totalPages: 20, readAt: T0, ...overrides,
});
const setTombstones = (history: Record<string, number>) => {
  mocks.state.settings = [{ ...(mocks.state.settings[0] ?? mocks.defaultSettings), syncTombstones: { repositories: {}, sources: {}, mangas: {}, history } }];
};
const planAndQueue = (...items: PortableItem[]) => {
  const { mangas, mangaSources, chapters, history, pendingResume, settings } = mocks.state;
  const plan = planLibraryImport(
    structuredClone({ mangas, mangaSources, chapters, history }),
    { format: 'kumoyomi.library', version: 1, platform: 'android', exportedAt: BASE, items },
    BASE,
    { queued: structuredClone(pendingResume), deleted: settings[0]?.syncTombstones?.history },
  );
  const byId = new Map(pendingResume.map((r) => [r.id, r]));
  plan.deferred.forEach((e) => byId.set(e.id, structuredClone(e)));
  if (plan.deferred.length > 0) mocks.state.pendingResume = [...byId.values()];
  return plan;
};
type AppliedOpts = { ch?: Partial<ChapterEntity>; manga?: Partial<MangaEntity>; readAt?: number; sourceId?: string; pending?: string[] };
const expectApplied = (mangaId: string, chNum: number, page: number, total: number, { ch: chExp, manga, readAt = T1, sourceId = 's1', pending = [] }: AppliedOpts = {}) => {
  const ch = mocks.state.chapters.find((c) => c.mangaId === mangaId && c.chapterNumber === chNum && c.sourceId === sourceId);
  expect(ch).toMatchObject({ lastPageRead: page, totalPages: total, ...chExp });
  expect(mocks.state.history.find((h) => h.mangaId === mangaId)).toMatchObject({
    id: `hist_${mangaId}`, mangaId, sourceId, chapterId: ch?.id, pageIndex: page, totalPages: total, readAt,
  });
  if (manga) expect(mocks.state.mangas.find((m) => m.id === mangaId)).toMatchObject(manga);
  expect(mocks.state.pendingResume.map((p) => p.id)).toEqual(pending);
};
const expectUntouched = (pendingIds: string[] = [], opts: { noHistoryWrite?: boolean; historyLen?: number } = {}) => {
  if (opts.noHistoryWrite) expect(mocks.db.history.bulkPut).not.toHaveBeenCalled();
  if (opts.historyLen !== undefined) expect(mocks.state.history).toHaveLength(opts.historyLen);
  expect(mocks.state.chapters.every((c) => !c.read && c.lastPageRead === 0)).toBe(true);
  expect(mocks.state.pendingResume.map((p) => p.id)).toEqual(pendingIds);
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resetTx();
  Object.assign(mocks.state, {
    mangas: [mkManga('m1', 'Starfall', { coverUrl: COVER_SF }), mkManga('m2', 'Driftwood')],
    mangaSources: [mkLink('ms1', 'm1', 's1', URL_SF, 'Starfall'), mkLink('ms2', 'm2', 's1', URL_DW, 'Driftwood')],
    chapters: [], history: [], pendingResume: [],
    settings: [{ ...mocks.defaultSettings, syncTombstones: { repositories: {}, sources: {}, mangas: {}, history: {} } }],
  });
});

describe('pendingResume integration with planLibraryImport and syncSourceChapters', () => {
  it('applies a queued URL resume to newly loaded chapters, updates history and counters, and clears only that queue entry', async () => {
    const progress: PortableProgress = { url: `${URL_SF}/ch-2`, number: 2, pageIndex: 7, totalPages: 20, readAt: T1 };
    const other: PendingResume = {
      id: 'm2', sourceId: 's1', seriesUrl: URL_DW,
      progress: { url: `${URL_DW}/ch-1`, number: 1, pageIndex: 3, totalPages: 15, readAt: T1 },
    };
    mocks.state.pendingResume = [other];
    const plan = planAndQueue(mkItem('sf', progress.url ?? null, 2, 7, 20, T1, 'https://www.example.org/series/starfall/?utm=drop'));
    expect(plan).toMatchObject({ history: [], chapters: [], deferred: [expect.objectContaining({ id: 'm1', sourceId: 's1', progress })] });
    const synced = await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1, 2, 3]));
    expect(synced.chapters).toHaveLength(3);
    const byUrl = (u: string) => mocks.state.chapters.find((c) => c.sourceChapterUrl === u);
    const ch2 = byUrl(`${URL_SF}/ch-2`);
    expect([byUrl(`${URL_SF}/ch-1`), ch2, byUrl(`${URL_SF}/ch-3`)]).toMatchObject([
      { read: false, lastPageRead: 0, totalPages: 0 },
      { read: false, lastPageRead: 7, totalPages: 20, isNew: false },
      { read: false, lastPageRead: 0, totalPages: 0 },
    ]);
    expect(mocks.state.history).toEqual([{
      id: 'hist_m1', mangaId: 'm1', chapterId: ch2?.id, sourceId: 's1', mangaTitle: 'Starfall',
      chapterTitle: 'Ch 2', coverUrl: COVER_SF, pageIndex: 7, totalPages: 20, readAt: T1,
    }]);
    expect(mocks.state.mangas.find((m) => m.id === 'm1')).toMatchObject({ unreadCount: 3, latestChapterNumber: 3 });
    expect(mocks.state.pendingResume).toEqual([other]);
  });

  it('marks chapter read and decrements unreadCount on final-page number resume, and handles unknown totalPages', async () => {
    expect(planAndQueue(mkItem('sf', null, 2, 19, 20), mkItem('dw', null, 1, 6, 0)).deferred).toHaveLength(2);
    await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1, 2, 3], 'ep-', 'Episode'));
    expectApplied('m1', 2, 19, 20, { ch: { read: true, isNew: false }, manga: { unreadCount: 2, latestChapterNumber: 3 }, pending: ['m2'] });
    await syncSourceChapters('m2', 's1', mkChs(URL_DW, [1, 2], 'ep-', 'Episode'));
    expectApplied('m2', 1, 6, 0, { ch: { read: false, isNew: false }, manga: { unreadCount: 2, latestChapterNumber: 2 } });
  });

  it('keeps the newest queued progress across repeated plans before chapters load', async () => {
    expect(planAndQueue(mkItem('sf', `${URL_SF}/ch-1`, 1, 4, 20, T1)).deferred).toHaveLength(1);
    expect(planAndQueue(mkItem('sf', `${URL_SF}/ch-1`, 1, 4, 20, T1))).toMatchObject({ deferred: [], skippedProgress: 1 });
    expect(planAndQueue(mkItem('sf', `${URL_SF}/ch-1`, 1, 2, 20, T0))).toMatchObject({ deferred: [], skippedProgress: 1 });
    expect(planAndQueue(mkItem('sf', `${URL_SF}/ch-2`, 2, 12, 20, T2))).toMatchObject({ skippedProgress: 0, deferred: [expect.objectContaining({ id: 'm1' })] });
    await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1, 2]));
    expectApplied('m1', 2, 12, 20, { readAt: T2 });
  });

  it('respects newer or equal local history, drops stale entries, and replaces older local history', async () => {
    planAndQueue(mkItem('sf', `${URL_SF}/ch-1`, 1, 10, 20), mkItem('dw', `${URL_DW}/ch-1`, 1, 11, 12));
    const newerLocal = mkHistory('m1', 'local-ch-newer', { chapterTitle: 'Local Ch 5', pageIndex: 15, readAt: T2 });
    const equalLocal = mkHistory('m2', 'local-ch-equal', { chapterTitle: 'Local Ch 1', pageIndex: 3, totalPages: 12, readAt: T1 });
    mocks.state.history = [newerLocal, equalLocal];
    await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1, 2]));
    await syncSourceChapters('m2', 's1', mkChs(URL_DW, [1]));
    expect(mocks.state.history).toEqual([newerLocal, equalLocal]);
    expectUntouched([], { noHistoryWrite: true });
    expect(mocks.state.mangas.map((m) => m.unreadCount)).toEqual([2, 1]);

    mocks.state.chapters = [];
    mocks.state.history = [mkHistory('m1', 'old-ch', { pageIndex: 2, totalPages: 18, readAt: T0 })];
    expect(planAndQueue(mkItem('sf', `${URL_SF}/ch-2`, 2, 9, 20)).deferred).toHaveLength(1);
    await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1, 2]));
    expectApplied('m1', 2, 9, 20, { ch: { read: false } });
    expect(mocks.state.history).toHaveLength(1);
  });

  it('respects history deletion tombstones at planning and sync time while allowing strictly newer progress', async () => {
    setTombstones({ hist_m1: T1 });
    expect(planAndQueue(mkItem('sf', `${URL_SF}/ch-1`, 1, 8, 20))).toMatchObject({ deferred: [], skippedProgress: 1 });
    expectUntouched([], { historyLen: 0 });
    setTombstones({});
    expect(planAndQueue(mkItem('sf', `${URL_SF}/ch-1`, 1, 19, 20)).deferred).toHaveLength(1);
    setTombstones({ hist_m1: T1, hist_m2: T0 });
    await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1, 2]));
    expectUntouched([], { noHistoryWrite: true, historyLen: 0 });
    expect(mocks.state.mangas.find((m) => m.id === 'm1')?.unreadCount).toBe(2);
    expect(planAndQueue(mkItem('dw', `${URL_DW}/ch-1`, 1, 5, 12)).deferred).toHaveLength(1);
    await syncSourceChapters('m2', 's1', mkChs(URL_DW, [1]));
    expectApplied('m2', 1, 5, 12, { ch: { read: false } });
  });

  it('keeps queued resume intact when another source syncs and applies it once the queued source loads', async () => {
    mocks.state.mangaSources.push(mkLink('ms1_s2', 'm1', 's2', URL_SF_MIRROR, 'Starfall'));
    expect(planAndQueue(mkItem('sf', `${URL_SF}/ch-2`, 2, 14, 20)).deferred).toEqual([expect.objectContaining({ sourceId: 's1' })]);
    await syncSourceChapters('m1', 's2', mkChs(URL_SF_MIRROR, [1, 2]));
    expect(mocks.state.chapters.every((c) => c.sourceId === 's2')).toBe(true);
    expectUntouched(['m1'], { historyLen: 0 });
    expect(mocks.state.pendingResume[0]?.sourceId).toBe('s1');
    await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1, 2]));
    expectApplied('m1', 2, 14, 20, { ch: { read: false }, sourceId: 's1' });
  });

  it('keeps queued resume on empty or missing chapter sync and applies it once the chapter arrives', async () => {
    if (mocks.state.mangas[0]) mocks.state.mangas[0].favorite = true;
    planAndQueue(mkItem('sf', `${URL_SF}/ch-3`, 3, 18, 19));
    for (const chs of [[], mkChs(URL_SF, [1, 2])]) {
      await syncSourceChapters('m1', 's1', chs);
      expect(mocks.state.chapters).toHaveLength(chs.length);
      expectUntouched(['m1'], { historyLen: 0 });
    }
    const res = await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1, 2, 3]), { markNewIfFavorite: true });
    expect(res.newlyAddedCount).toBe(1);
    expectApplied('m1', 3, 18, 19, { ch: { read: true, isNew: false }, manga: { unreadCount: 2, latestChapterNumber: 3 } });
  });

  it('preserves queued resume without writing history when chapter matching is ambiguous by number or URL', async () => {
    planAndQueue(mkItem('sf', null, 5, 4, 20), mkItem('dw', `${URL_DW}/ch-1`, 1, 4, 20));
    for (const [id, chs] of [
      ['m1', [mkCh(`${URL_SF}/ch-5-a`, 'Ch 5 Part A', 5), mkCh(`${URL_SF}/ch-5-b`, 'Ch 5 Part B', 5)]],
      ['m2', [mkCh(`${URL_DW}/ch-1`, 'Ch 1', 1), mkCh('https://www.example.org/series/driftwood/ch-1/?utm=dup', 'Ch 1 Mirror', 1)]],
    ] as const) {
      await syncSourceChapters(id, 's1', [...chs]);
      expect(mocks.state.chapters.filter((c) => c.mangaId === id)).toHaveLength(2);
      expectUntouched(['m1', 'm2'], { historyLen: 0 });
    }
  });

  it('clears queued resume without applying progress when the series link changed or was removed', async () => {
    expect(planAndQueue(mkItem('sf', null, 2, 8, 20), mkItem('dw', `${URL_DW}/ch-1`, 1, 5, 12)).deferred).toHaveLength(2);
    mocks.state.mangaSources = [mkLink('ms1', 'm1', 's1', 'https://example.org/series/different-work', 'Different Work')];
    await syncSourceChapters('m1', 's1', mkChs('https://example.org/series/different-work', [1, 2]));
    await syncSourceChapters('m2', 's1', mkChs(URL_DW, [1]));
    expectUntouched([], { noHistoryWrite: true, historyLen: 0 });
  });

  it('runs chapter sync and queue cleanup inside one rw transaction over all required tables and rolls back on write failure', async () => {
    planAndQueue(mkItem('sf', `${URL_SF}/ch-1`, 1, 6, 20), mkItem('dw', `${URL_DW}/ch-1`, 1, 4, 12));
    await syncSourceChapters('m1', 's1', mkChs(URL_SF, [1]));
    expect(mocks.db.transaction).toHaveBeenCalledWith(
      'rw', expect.arrayContaining(Object.values(mocks.db).filter((v) => typeof v !== 'function')), expect.any(Function),
    );
    expect(mocks.state.pendingResume.map((r) => r.id)).toEqual(['m2']);
    const before = structuredClone(mocks.state);
    const spy = vi.spyOn(mocks.db.chapters, 'bulkPut').mockRejectedValueOnce(new Error('Storage write failed'));
    try { await expect(syncSourceChapters('m2', 's1', mkChs(URL_DW, [1]))).rejects.toThrow('Storage write failed'); }
    finally { spy.mockRestore(); }
    expect(mocks.state).toEqual(before);
    expect(mocks.state.history.some((h) => h.mangaId === 'm2')).toBe(false);
  });
});
