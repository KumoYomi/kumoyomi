import { describe, expect, it } from 'vitest';
import type {
  ChapterEntity,
  MangaEntity,
  MangaSourceLink,
  ReadingHistoryEntry,
} from '@/src/core/types/manga';
import type { PortableItem, PortableLibrary } from '@/src/core/sync/portableCodec';
import {
  planLibraryImport,
  projectLibrary,
  type LibraryImportPlan,
  type LibrarySnapshot,
} from '@/src/core/sync/portable';

const NOW = 1_750_000_000_000;

function makeManga(overrides: Partial<MangaEntity> & { id: string }): MangaEntity {
  return {
    normalizedKey: `norm_${overrides.id}`,
    title: `Title ${overrides.id}`,
    altTitles: [],
    publicationStatus: 'unknown',
    genres: ['Adventure'],
    favorite: false,
    libraryStatus: 'reading',
    unreadCount: 0,
    addedAt: NOW - 100_000,
    updatedAt: NOW - 50_000,
    ...overrides,
  };
}

function makeLink(
  overrides: Partial<MangaSourceLink> & {
    id: string;
    mangaId: string;
    sourceId: string;
    sourceMangaUrl: string;
  },
): MangaSourceLink {
  return {
    sourceTitle: `Source Title ${overrides.mangaId}`,
    lastSyncedAt: NOW - 40_000,
    ...overrides,
  };
}

function makeChapter(
  overrides: Partial<ChapterEntity> & {
    id: string;
    mangaId: string;
    sourceId: string;
    sourceChapterUrl: string;
  },
): ChapterEntity {
  return {
    title: `Chapter ${overrides.id}`,
    chapterNumber: 1,
    orderIndex: 0,
    read: false,
    lastPageRead: 0,
    totalPages: 20,
    isNew: true,
    fetchedAt: NOW - 30_000,
    ...overrides,
  };
}

function makeHistory(
  overrides: Partial<ReadingHistoryEntry> & {
    id: string;
    mangaId: string;
    chapterId: string;
    sourceId: string;
  },
): ReadingHistoryEntry {
  return {
    mangaTitle: `Title ${overrides.mangaId}`,
    chapterTitle: `Chapter ${overrides.chapterId}`,
    pageIndex: 4,
    totalPages: 20,
    readAt: NOW - 10_000,
    ...overrides,
  };
}

function makePortableLibrary(items: PortableItem[], exportedAt = NOW): PortableLibrary {
  return {
    format: 'kumoyomi.library',
    version: 1,
    platform: 'android',
    exportedAt,
    items,
  };
}

function applyPlan(snapshot: LibrarySnapshot, plan: LibraryImportPlan): LibrarySnapshot {
  const mangas = new Map(snapshot.mangas.map((m) => [m.id, m]));
  for (const m of plan.mangas) mangas.set(m.id, m);

  const chapters = new Map(snapshot.chapters.map((c) => [c.id, c]));
  for (const c of plan.chapters) chapters.set(c.id, c);

  const history = new Map(snapshot.history.map((h) => [h.id, h]));
  for (const h of plan.history) history.set(h.id, h);

  return {
    mangas: Array.from(mangas.values()),
    mangaSources: snapshot.mangaSources,
    chapters: Array.from(chapters.values()),
    history: Array.from(history.values()),
  };
}

describe('projectLibrary', () => {
  it('projects favorites and progress entries, chooses history > preferred > first link, resolves relative chapter URLs, and strips sensitive metadata', () => {
    const mHistory = makeManga({
      id: 'm1',
      title: '  Alpha Story  ',
      coverUrl: 'https://example.org/covers/alpha.jpg',
      author: 'Secret Author',
      favorite: true,
      categories: [' Action ', 'action', 'Sci-Fi', ''],
      preferredSourceId: 'src_pref',
      updatedAt: NOW - 20_000,
    });
    const mPref = makeManga({
      id: 'm2',
      title: 'Beta Story',
      favorite: true,
      categories: ['Drama'],
      preferredSourceId: 'src_b',
      updatedAt: NOW - 15_000,
    });
    const mProgressOnly = makeManga({
      id: 'm3',
      title: 'Gamma Story',
      favorite: false,
      categories: ['ShouldNotExport'],
      updatedAt: NOW - 12_000,
    });
    const mIgnored = makeManga({
      id: 'm4',
      title: 'Unfavorited No Progress',
      favorite: false,
    });

    const snapshot: LibrarySnapshot = {
      mangas: [mHistory, mPref, mProgressOnly, mIgnored],
      mangaSources: [
        makeLink({
          id: 'l1_pref',
          mangaId: 'm1',
          sourceId: 'src_pref',
          sourceMangaUrl: 'https://example.org/pref/alpha',
        }),
        makeLink({
          id: 'l1_hist',
          mangaId: 'm1',
          sourceId: 'src_hist',
          sourceMangaUrl: 'https://example.org/hist/alpha/?utm_source=drop&id=7#frag',
        }),
        makeLink({
          id: 'l2_first',
          mangaId: 'm2',
          sourceId: 'src_a',
          sourceMangaUrl: 'https://example.org/a/beta',
        }),
        makeLink({
          id: 'l2_pref',
          mangaId: 'm2',
          sourceId: 'src_b',
          sourceMangaUrl: 'https://example.org/b/beta/',
        }),
        makeLink({
          id: 'l3_first',
          mangaId: 'm3',
          sourceId: 'src_c',
          sourceMangaUrl: 'https://example.org/c/gamma',
        }),
        makeLink({
          id: 'l4_first',
          mangaId: 'm4',
          sourceId: 'src_a',
          sourceMangaUrl: 'https://example.org/a/ignored',
        }),
      ],
      chapters: [
        makeChapter({
          id: 'ch1',
          mangaId: 'm1',
          sourceId: 'src_hist',
          sourceChapterUrl: 'chapter-12?episode_no=12&token=secret',
          title: 'Private Chapter Title',
          chapterNumber: 12,
        }),
        makeChapter({
          id: 'ch3',
          mangaId: 'm3',
          sourceId: 'src_c',
          sourceChapterUrl: '/read/gamma/prologue',
          chapterNumber: 0,
        }),
      ],
      history: [
        makeHistory({
          id: 'hist_m1',
          mangaId: 'm1',
          chapterId: 'ch1',
          sourceId: 'src_hist',
          coverUrl: 'https://example.org/covers/alpha.jpg',
          pageIndex: 5,
          totalPages: 24,
          readAt: NOW - 5_000,
        }),
        makeHistory({
          id: 'hist_m3',
          mangaId: 'm3',
          chapterId: 'ch3',
          sourceId: 'src_c',
          pageIndex: 3,
          totalPages: 3, // inconsistent <= pageIndex should sanitize to 0
          readAt: NOW - 4_000,
        }),
      ],
    };

    const exported = projectLibrary(snapshot, NOW);

    expect(exported.format).toBe('kumoyomi.library');
    expect(exported.version).toBe(1);
    expect(exported.platform).toBe('browser');
    expect(exported.exportedAt).toBe(NOW);
    expect(exported.items).toHaveLength(3);

    expect(exported.items[0]).toEqual({
      url: 'https://example.org/hist/alpha?id=7',
      title: 'Alpha Story',
      favorite: true,
      categories: ['Action', 'Sci-Fi'],
      updatedAt: NOW - 20_000,
      progress: {
        url: 'https://example.org/hist/alpha/chapter-12?episode_no=12',
        number: 12,
        pageIndex: 5,
        totalPages: 24,
        readAt: NOW - 5_000,
      },
    });
    expect(Object.keys(exported.items[0]!).sort()).toEqual([
      'categories',
      'favorite',
      'progress',
      'title',
      'updatedAt',
      'url',
    ]);
    expect(Object.keys(exported.items[0]!.progress!).sort()).toEqual([
      'number',
      'pageIndex',
      'readAt',
      'totalPages',
      'url',
    ]);

    expect(exported.items[1]).toEqual({
      url: 'https://example.org/b/beta',
      title: 'Beta Story',
      favorite: true,
      categories: ['Drama'],
      updatedAt: NOW - 15_000,
    });

    expect(exported.items[2]).toEqual({
      url: 'https://example.org/c/gamma',
      title: 'Gamma Story',
      favorite: false,
      categories: [],
      updatedAt: NOW - 12_000,
      progress: {
        url: 'https://example.org/read/gamma/prologue',
        number: 0,
        pageIndex: 3,
        totalPages: 0,
        readAt: NOW - 4_000,
      },
    });
  });

  it('ignores mismatched source progress, rejects private/unsafe URLs, and discards ambiguous duplicate series URLs while deduplicating same-manga aliases', () => {
    const snapshot: LibrarySnapshot = {
      mangas: [
        makeManga({ id: 'm_dup1', title: 'Dup One', favorite: true }),
        makeManga({ id: 'm_dup2', title: 'Dup Two', favorite: true }),
        makeManga({ id: 'm_alias', title: 'Aliased Safe', favorite: true }),
        makeManga({ id: 'm_mismatch', title: 'Mismatched Progress', favorite: true }),
        makeManga({ id: 'm_private', title: 'Local Only', favorite: true }),
      ],
      mangaSources: [
        makeLink({
          id: 'l_dup1',
          mangaId: 'm_dup1',
          sourceId: 'src1',
          sourceMangaUrl: 'https://example.org/series/collision',
        }),
        makeLink({
          id: 'l_dup2',
          mangaId: 'm_dup2',
          sourceId: 'src2',
          sourceMangaUrl: 'http://www.example.org/series/collision/',
        }),
        makeLink({
          id: 'l_alias1',
          mangaId: 'm_alias',
          sourceId: 'src1',
          sourceMangaUrl: 'https://example.org/series/safe-alias',
        }),
        makeLink({
          id: 'l_alias2',
          mangaId: 'm_alias',
          sourceId: 'src2',
          sourceMangaUrl: 'http://www.example.org/series/safe-alias/',
        }),
        makeLink({
          id: 'l_mm1',
          mangaId: 'm_mismatch',
          sourceId: 'src1',
          sourceMangaUrl: 'https://example.org/series/mismatch',
        }),
        makeLink({
          id: 'l_priv',
          mangaId: 'm_private',
          sourceId: 'src_local',
          sourceMangaUrl: 'http://127.0.0.1/series/private',
        }),
      ],
      chapters: [
        makeChapter({
          id: 'ch_wrong_src',
          mangaId: 'm_mismatch',
          sourceId: 'src_other',
          sourceChapterUrl: 'https://example.org/series/mismatch/ch-1',
          chapterNumber: 1,
        }),
        makeChapter({
          id: 'ch_dot_seg',
          mangaId: 'm_alias',
          sourceId: 'src1',
          sourceChapterUrl: '../escape',
          chapterNumber: null,
        }),
      ],
      history: [
        makeHistory({
          id: 'hist_mm',
          mangaId: 'm_mismatch',
          chapterId: 'ch_wrong_src',
          sourceId: 'src1',
          pageIndex: 2,
          totalPages: 10,
          readAt: NOW - 2_000,
        }),
        makeHistory({
          id: 'hist_alias',
          mangaId: 'm_alias',
          chapterId: 'ch_dot_seg',
          sourceId: 'src1',
          pageIndex: 1,
          totalPages: 10,
          readAt: NOW - 2_000,
        }),
      ],
    };

    const exported = projectLibrary(snapshot, NOW);

    expect(exported.items.map((i) => i.title)).toEqual(['Aliased Safe', 'Mismatched Progress']);
    expect(exported.items[0]!.progress).toBeUndefined();
    expect(exported.items[1]!.progress).toBeUndefined();
  });
});

describe('planLibraryImport', () => {
  it('merges valid favorites, categories, Webtoons/canonical chapter URLs, number fallback when URL missing, preserves local metadata and history IDs, and is idempotent on re-import', () => {
    const m1 = makeManga({
      id: 'm1',
      title: 'Local Native Title',
      coverUrl: 'https://example.org/local-cover.png',
      author: 'Native Author',
      favorite: false,
      categories: ['Action'],
      preferredSourceId: 'src_wt',
      unreadCount: 2,
      updatedAt: NOW - 80_000,
    });
    const m2 = makeManga({
      id: 'm2',
      title: 'Number Fallback Manga',
      favorite: true,
      categories: ['Mystery'],
      unreadCount: 1,
      updatedAt: NOW - 80_000,
    });

    const initial: LibrarySnapshot = {
      mangas: [m1, m2],
      mangaSources: [
        makeLink({
          id: 'l1',
          mangaId: 'm1',
          sourceId: 'src_wt',
          sourceMangaUrl:
            'https://www.webtoons.com/fr/action/original-slug/list?title_no=123&sort=foo',
        }),
        makeLink({
          id: 'l2',
          mangaId: 'm2',
          sourceId: 'src_ex',
          sourceMangaUrl: 'https://example.org/series/beta/',
        }),
      ],
      chapters: [
        makeChapter({
          id: 'ch1_1',
          mangaId: 'm1',
          sourceId: 'src_wt',
          sourceChapterUrl: '/fr/action/original-slug/ep-4/viewer?title_no=123&episode_no=4',
          title: 'Local Ep 4 Title',
          chapterNumber: 4,
          read: false,
          lastPageRead: 0,
          totalPages: 15,
          isNew: true,
        }),
        makeChapter({
          id: 'ch1_2',
          mangaId: 'm1',
          sourceId: 'src_wt',
          sourceChapterUrl: '/fr/action/original-slug/ep-5/viewer?title_no=123&episode_no=5',
          title: 'Local Ep 5 Title',
          chapterNumber: 5,
          read: false,
          lastPageRead: 0,
          totalPages: 15,
          isNew: true,
        }),
        makeChapter({
          id: 'ch2_0',
          mangaId: 'm2',
          sourceId: 'src_ex',
          sourceChapterUrl: 'prologue',
          title: 'Local Prologue',
          chapterNumber: 0,
          read: false,
          lastPageRead: 0,
          totalPages: 12,
          isNew: true,
        }),
      ],
      history: [
        makeHistory({
          id: 'custom_hist_id_m1',
          mangaId: 'm1',
          chapterId: 'ch1_1',
          sourceId: 'src_wt',
          pageIndex: 1,
          totalPages: 15,
          readAt: NOW - 20_000,
        }),
      ],
    };

    const incoming = makePortableLibrary([
      {
        url: 'https://www.webtoons.com/fr/drama/renamed-slug/list?title_no=123',
        title: 'Incoming Remote Title Should Not Overwrite',
        favorite: true,
        categories: ['action', 'Fantasy', 'fantasy'],
        updatedAt: NOW - 5_000,
        progress: {
          url: 'https://www.webtoons.com/fr/drama/renamed-slug/ep-4/viewer?episode_no=4&title_no=123',
          number: 4,
          pageIndex: 14,
          totalPages: 15,
          readAt: NOW - 5_000,
        },
      },
      {
        url: 'http://www.example.org/series/beta',
        title: 'Beta Remote',
        favorite: true,
        categories: ['Mystery', 'Sci-Fi'],
        updatedAt: NOW - 4_000,
        progress: {
          url: null,
          number: 0,
          pageIndex: 3,
          totalPages: 0,
          readAt: NOW - 4_000,
        },
      },
      {
        url: 'https://example.org/series/not-in-local',
        title: 'Unmatched Series',
        favorite: true,
        categories: ['UnmatchedCat'],
        updatedAt: NOW - 3_000,
      },
    ]);

    const plan = planLibraryImport(initial, incoming, NOW);

    expect(plan.matched).toBe(2);
    expect(plan.unmatched).toHaveLength(1);
    expect(plan.unmatched[0]!.url).toBe('https://example.org/series/not-in-local');
    expect(plan.favoriteChanges).toBe(1);
    expect(plan.progressChanges).toBe(2);
    expect(plan.skippedProgress).toBe(0);
    expect(plan.categories).toEqual(['Fantasy', 'Sci-Fi']);

    const updatedM1 = plan.mangas.find((m) => m.id === 'm1')!;
    expect(updatedM1.favorite).toBe(true);
    expect(updatedM1.title).toBe('Local Native Title');
    expect(updatedM1.coverUrl).toBe('https://example.org/local-cover.png');
    expect(updatedM1.author).toBe('Native Author');
    expect(updatedM1.categories).toEqual(['Action', 'Fantasy']);
    expect(updatedM1.unreadCount).toBe(1);

    const updatedM2 = plan.mangas.find((m) => m.id === 'm2')!;
    expect(updatedM2.categories).toEqual(['Mystery', 'Sci-Fi']);

    const updatedCh1 = plan.chapters.find((c) => c.id === 'ch1_1')!;
    expect(updatedCh1.read).toBe(true);
    expect(updatedCh1.lastPageRead).toBe(14);
    expect(updatedCh1.isNew).toBe(false);

    const updatedCh2 = plan.chapters.find((c) => c.id === 'ch2_0')!;
    expect(updatedCh2.read).toBe(false);
    expect(updatedCh2.lastPageRead).toBe(3);
    expect(updatedCh2.totalPages).toBe(12); // preserved known local totalPages when incoming was 0
    expect(updatedCh2.isNew).toBe(false);

    const hist1 = plan.history.find((h) => h.mangaId === 'm1')!;
    expect(hist1.id).toBe('custom_hist_id_m1');
    expect(hist1.mangaTitle).toBe('Local Native Title');
    expect(hist1.chapterTitle).toBe('Local Ep 4 Title');
    expect(hist1.coverUrl).toBe('https://example.org/local-cover.png');
    expect(hist1.readAt).toBe(NOW - 5_000);

    const hist2 = plan.history.find((h) => h.mangaId === 'm2')!;
    expect(hist2.id).toBe('hist_m2');
    expect(hist2.chapterId).toBe('ch2_0');
    expect(hist2.totalPages).toBe(12);

    // Input snapshot was not mutated
    expect(initial.mangas[0]!.favorite).toBe(false);
    expect(initial.mangas[0]!.categories).toEqual(['Action']);

    // Replay is idempotent: no further writes
    const applied = applyPlan(initial, plan);
    const replay = planLibraryImport(applied, incoming, NOW + 1_000);

    expect(replay.matched).toBe(2);
    expect(replay.unmatched).toHaveLength(1);
    expect(replay.mangas).toEqual([]);
    expect(replay.chapters).toEqual([]);
    expect(replay.history).toEqual([]);
    expect(replay.favoriteChanges).toBe(0);
    expect(replay.progressChanges).toBe(0);
    expect(replay.skippedProgress).toBe(2);
    expect(replay.categories).toEqual([]);
  });

  it('blocks malicious mismatches: no title merge, no cross-source/cross-manga chapter match, no number fallback when URL present, no category injection on non-favorite, no unfavorite, no far-future timestamp', () => {
    const snapshot: LibrarySnapshot = {
      mangas: [
        makeManga({
          id: 'm1',
          title: 'Exact Same Title',
          favorite: true,
          categories: ['Safe'],
        }),
        makeManga({
          id: 'm2',
          title: 'Other Manga',
          favorite: false,
        }),
      ],
      mangaSources: [
        makeLink({
          id: 'l1_a',
          mangaId: 'm1',
          sourceId: 'src_a',
          sourceMangaUrl: 'https://example.org/src-a/m1',
        }),
        makeLink({
          id: 'l1_b',
          mangaId: 'm1',
          sourceId: 'src_b',
          sourceMangaUrl: 'https://example.org/src-b/m1',
        }),
        makeLink({
          id: 'l2_a',
          mangaId: 'm2',
          sourceId: 'src_a',
          sourceMangaUrl: 'https://example.org/src-a/m2',
        }),
      ],
      chapters: [
        makeChapter({
          id: 'ch_m1_a',
          mangaId: 'm1',
          sourceId: 'src_a',
          sourceChapterUrl: 'https://example.org/src-a/m1/ch-5',
          chapterNumber: 5,
        }),
        makeChapter({
          id: 'ch_m1_b',
          mangaId: 'm1',
          sourceId: 'src_b',
          sourceChapterUrl: 'https://example.org/src-b/m1/ch-5',
          chapterNumber: 5,
        }),
        makeChapter({
          id: 'ch_m2_a',
          mangaId: 'm2',
          sourceId: 'src_a',
          sourceChapterUrl: 'https://example.org/src-a/m2/ch-5',
          chapterNumber: 5,
        }),
      ],
      history: [],
    };

    const incoming = makePortableLibrary([
      // 1. Exact same title, different URL -> must NOT merge by title
      {
        url: 'https://example.org/evil/fake-m1',
        title: 'Exact Same Title',
        favorite: true,
        categories: ['Injected'],
        updatedAt: NOW - 1_000,
      },
      // 2. Matched m1 on src_a, but favorite:false with categories AND chapter URL from src_b (with matching number 5!)
      {
        url: 'https://example.org/src-a/m1',
        title: 'Exact Same Title',
        favorite: false,
        categories: ['InjectedOnNonFavorite'],
        updatedAt: NOW - 1_000,
        progress: {
          url: 'https://example.org/src-b/m1/ch-5',
          number: 5,
          pageIndex: 4,
          totalPages: 20,
          readAt: NOW - 1_000,
        },
      },
      // 3. Matched m2 on src_a, but progress has far-future timestamp (> now + 24h)
      {
        url: 'https://example.org/src-a/m2',
        title: 'Other Manga',
        favorite: false,
        categories: [],
        updatedAt: NOW - 1_000,
        progress: {
          url: 'https://example.org/src-a/m2/ch-5',
          number: 5,
          pageIndex: 4,
          totalPages: 20,
          readAt: NOW + 48 * 60 * 60 * 1000,
        },
      },
    ]);

    const plan = planLibraryImport(snapshot, incoming, NOW);

    expect(plan.matched).toBe(2);
    expect(plan.unmatched).toHaveLength(1);
    expect(plan.mangas).toEqual([]);
    expect(plan.chapters).toEqual([]);
    expect(plan.history).toEqual([]);
    expect(plan.favoriteChanges).toBe(0);
    expect(plan.progressChanges).toBe(0);
    expect(plan.skippedProgress).toBe(2);
    expect(plan.categories).toEqual([]);
  });

  it('skips ambiguous native series links, ambiguous chapter URLs, and ambiguous chapter numbers', () => {
    const snapshot: LibrarySnapshot = {
      mangas: [
        makeManga({ id: 'm_amb1', favorite: false }),
        makeManga({ id: 'm_amb2', favorite: false }),
        makeManga({ id: 'm_ch_amb', favorite: true }),
      ],
      mangaSources: [
        makeLink({
          id: 'l_amb1',
          mangaId: 'm_amb1',
          sourceId: 'src1',
          sourceMangaUrl: 'https://example.org/series/shared',
        }),
        makeLink({
          id: 'l_amb2',
          mangaId: 'm_amb2',
          sourceId: 'src2',
          sourceMangaUrl: 'http://www.example.org/series/shared/',
        }),
        makeLink({
          id: 'l_ch',
          mangaId: 'm_ch_amb',
          sourceId: 'src1',
          sourceMangaUrl: 'https://example.org/series/ch-amb',
        }),
      ],
      chapters: [
        makeChapter({
          id: 'ch_u1',
          mangaId: 'm_ch_amb',
          sourceId: 'src1',
          sourceChapterUrl: 'https://example.org/series/ch-amb/dup-url',
          chapterNumber: 1,
        }),
        makeChapter({
          id: 'ch_u2',
          mangaId: 'm_ch_amb',
          sourceId: 'src1',
          sourceChapterUrl: 'http://www.example.org/series/ch-amb/dup-url/',
          chapterNumber: 2,
        }),
        makeChapter({
          id: 'ch_n1',
          mangaId: 'm_ch_amb',
          sourceId: 'src1',
          sourceChapterUrl: 'https://example.org/series/ch-amb/num-a',
          chapterNumber: 10,
        }),
        makeChapter({
          id: 'ch_n2',
          mangaId: 'm_ch_amb',
          sourceId: 'src1',
          sourceChapterUrl: 'https://example.org/series/ch-amb/num-b',
          chapterNumber: 10,
        }),
      ],
      history: [],
    };

    const planUrlAmb = planLibraryImport(
      snapshot,
      makePortableLibrary([
        {
          url: 'https://example.org/series/shared',
          title: 'Shared',
          favorite: true,
          categories: ['Cat'],
          updatedAt: NOW - 1_000,
        },
        {
          url: 'https://example.org/series/ch-amb',
          title: 'Ch Amb',
          favorite: true,
          categories: [],
          updatedAt: NOW - 1_000,
          progress: {
            url: 'https://example.org/series/ch-amb/dup-url',
            pageIndex: 2,
            totalPages: 10,
            readAt: NOW - 1_000,
          },
        },
      ]),
      NOW,
    );

    expect(planUrlAmb.matched).toBe(1);
    expect(planUrlAmb.unmatched).toHaveLength(1);
    expect(planUrlAmb.mangas).toEqual([]);
    expect(planUrlAmb.chapters).toEqual([]);
    expect(planUrlAmb.history).toEqual([]);
    expect(planUrlAmb.skippedProgress).toBe(1);

    const planNumAmb = planLibraryImport(
      snapshot,
      makePortableLibrary([
        {
          url: 'https://example.org/series/ch-amb',
          title: 'Ch Amb',
          favorite: true,
          categories: [],
          updatedAt: NOW - 1_000,
          progress: {
            number: 10,
            pageIndex: 2,
            totalPages: 10,
            readAt: NOW - 1_000,
          },
        },
      ]),
      NOW,
    );

    expect(planNumAmb.matched).toBe(1);
    expect(planNumAmb.progressChanges).toBe(0);
    expect(planNumAmb.skippedProgress).toBe(1);
    expect(planNumAmb.chapters).toEqual([]);
    expect(planNumAmb.history).toEqual([]);
  });

  it('never regresses to older or equally timestamped local progress', () => {
    const snapshot: LibrarySnapshot = {
      mangas: [
        makeManga({ id: 'm_older', favorite: false }),
        makeManga({ id: 'm_equal', favorite: false }),
      ],
      mangaSources: [
        makeLink({
          id: 'l_older',
          mangaId: 'm_older',
          sourceId: 'src1',
          sourceMangaUrl: 'https://example.org/series/older',
        }),
        makeLink({
          id: 'l_equal',
          mangaId: 'm_equal',
          sourceId: 'src1',
          sourceMangaUrl: 'https://example.org/series/equal',
        }),
      ],
      chapters: [
        makeChapter({
          id: 'ch_older',
          mangaId: 'm_older',
          sourceId: 'src1',
          sourceChapterUrl: 'https://example.org/series/older/ch-1',
          chapterNumber: 1,
        }),
        makeChapter({
          id: 'ch_equal',
          mangaId: 'm_equal',
          sourceId: 'src1',
          sourceChapterUrl: 'https://example.org/series/equal/ch-1',
          chapterNumber: 1,
        }),
      ],
      history: [
        makeHistory({
          id: 'hist_m_older',
          mangaId: 'm_older',
          chapterId: 'ch_older',
          sourceId: 'src1',
          pageIndex: 10,
          totalPages: 20,
          readAt: NOW - 5_000,
        }),
        makeHistory({
          id: 'hist_m_equal',
          mangaId: 'm_equal',
          chapterId: 'ch_equal',
          sourceId: 'src1',
          pageIndex: 10,
          totalPages: 20,
          readAt: NOW - 5_000,
        }),
      ],
    };

    const plan = planLibraryImport(
      snapshot,
      makePortableLibrary([
        {
          url: 'https://example.org/series/older',
          title: 'Older',
          favorite: true,
          categories: ['KeepFav'],
          updatedAt: NOW - 10_000,
          progress: {
            url: 'https://example.org/series/older/ch-1',
            pageIndex: 1,
            totalPages: 20,
            readAt: NOW - 10_000,
          },
        },
        {
          url: 'https://example.org/series/equal',
          title: 'Equal',
          favorite: false,
          categories: [],
          updatedAt: NOW - 5_000,
          progress: {
            url: 'https://example.org/series/equal/ch-1',
            pageIndex: 18,
            totalPages: 20,
            readAt: NOW - 5_000,
          },
        },
      ]),
      NOW,
    );

    expect(plan.matched).toBe(2);
    expect(plan.favoriteChanges).toBe(1);
    expect(plan.categories).toEqual(['KeepFav']);
    expect(plan.progressChanges).toBe(0);
    expect(plan.skippedProgress).toBe(2);
    expect(plan.chapters).toEqual([]);
    expect(plan.history).toEqual([]);
    expect(plan.mangas).toHaveLength(1);
    expect(plan.mangas[0]!.id).toBe('m_older');
  });

  it('accumulates updates safely when two incoming URLs alias two sources of the same native manga', () => {
    const snapshot: LibrarySnapshot = {
      mangas: [makeManga({ id: 'm1', favorite: false, categories: [] })],
      mangaSources: [
        makeLink({
          id: 'l1',
          mangaId: 'm1',
          sourceId: 'src_a',
          sourceMangaUrl: 'https://example.org/src-a/m1',
        }),
        makeLink({
          id: 'l2',
          mangaId: 'm1',
          sourceId: 'src_b',
          sourceMangaUrl: 'https://example.org/src-b/m1',
        }),
      ],
      chapters: [
        makeChapter({
          id: 'ch_a',
          mangaId: 'm1',
          sourceId: 'src_a',
          sourceChapterUrl: 'https://example.org/src-a/m1/ch-1',
          chapterNumber: 1,
        }),
        makeChapter({
          id: 'ch_b',
          mangaId: 'm1',
          sourceId: 'src_b',
          sourceChapterUrl: 'https://example.org/src-b/m1/ch-2',
          chapterNumber: 2,
        }),
      ],
      history: [],
    };

    const incoming = makePortableLibrary([
      {
        url: 'https://example.org/src-a/m1',
        title: 'M1 A',
        favorite: true,
        categories: ['CatA'],
        updatedAt: NOW - 8_000,
        progress: {
          url: 'https://example.org/src-a/m1/ch-1',
          pageIndex: 2,
          totalPages: 20,
          readAt: NOW - 8_000,
        },
      },
      {
        url: 'https://example.org/src-b/m1',
        title: 'M1 B',
        favorite: true,
        categories: ['CatB'],
        updatedAt: NOW - 4_000,
        progress: {
          url: 'https://example.org/src-b/m1/ch-2',
          pageIndex: 6,
          totalPages: 20,
          readAt: NOW - 4_000,
        },
      },
    ]);

    const plan = planLibraryImport(snapshot, incoming, NOW);

    expect(plan.matched).toBe(2);
    expect(plan.favoriteChanges).toBe(1);
    expect(plan.mangas).toHaveLength(1);
    expect(plan.mangas[0]!.categories).toEqual(['CatA', 'CatB']);
    expect(plan.history).toHaveLength(1);
    expect(plan.history[0]!.chapterId).toBe('ch_b');
    expect(plan.history[0]!.readAt).toBe(NOW - 4_000);

    const replay = planLibraryImport(applyPlan(snapshot, plan), incoming, NOW + 1_000);
    expect(replay.mangas).toEqual([]);
    expect(replay.chapters).toEqual([]);
    expect(replay.history).toEqual([]);
    expect(replay.favoriteChanges).toBe(0);
    expect(replay.progressChanges).toBe(0);
    expect(replay.categories).toEqual([]);
  });
});
