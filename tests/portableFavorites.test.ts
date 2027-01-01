import { describe, expect, it, vi } from 'vitest';

vi.mock('@/src/core/db/db', () => ({
  normalizeMangaKey(title: string): string {
    return title
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '');
  },
  hashStableId(input: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < input.length; i += 1) {
      const c = input.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + i;
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`;
  },
}));

import { hashStableId, normalizeMangaKey } from '@/src/core/db/db';
import { planLibraryImport, type LibrarySnapshot } from '@/src/core/sync/portable';
import type { PortableItem, PortableLibrary } from '@/src/core/sync/portableCodec';
import { seedFavorites } from '@/src/core/sync/portableFavorites';
import type { InstalledSourceRecord, MangaEntity, MangaSourceLink } from '@/src/core/types/manga';

const NOW = 1_700_000_000_000;

const emptySnapshot = (): LibrarySnapshot => ({
  mangas: [],
  mangaSources: [],
  chapters: [],
  history: [],
});

const makeSource = (
  id: string,
  baseUrl: string,
  enabled = true,
): InstalledSourceRecord => ({
  id,
  repoId: 'repo-1',
  name: id,
  lang: 'en',
  baseUrl,
  enabled,
  rawConfig: {} as unknown as InstalledSourceRecord['rawConfig'],
  resolvedConfig: {} as unknown as InstalledSourceRecord['resolvedConfig'],
  updatedAt: NOW - 1000,
});

const makeItem = (overrides: Partial<PortableItem> = {}): PortableItem => ({
  url: 'https://example.org/manga/alpha',
  title: 'Alpha',
  favorite: true,
  categories: ['Action'],
  updatedAt: NOW - 500,
  ...overrides,
});

const makeLibrary = (items: PortableItem[]): PortableLibrary => ({
  format: 'kumoyomi.library',
  version: 1,
  platform: 'android',
  exportedAt: NOW - 100,
  items,
});

const makeManga = (id: string, title: string, overrides: Partial<MangaEntity> = {}): MangaEntity => ({
  id,
  normalizedKey: normalizeMangaKey(title),
  title,
  altTitles: [],
  publicationStatus: 'unknown',
  genres: [],
  favorite: false,
  libraryStatus: 'reading',
  unreadCount: 0,
  addedAt: NOW - 5000,
  updatedAt: NOW - 5000,
  ...overrides,
});

const makeLink = (
  mangaId: string,
  sourceId: string,
  sourceMangaUrl: string,
  sourceTitle: string,
): MangaSourceLink => ({
  id: `ms_${hashStableId(`${mangaId}::${sourceId}`)}`,
  mangaId,
  sourceId,
  sourceMangaUrl,
  sourceTitle,
  lastSyncedAt: NOW - 5000,
});

describe('seedFavorites', () => {
  it('seeds minimal neutral favorites with deterministic IDs, canonical URLs, and integrates with planLibraryImport idempotently', () => {
    const sources = [makeSource('src-main', 'https://www.example.org')];
    const incoming = makeLibrary([
      makeItem({
        url: 'https://example.org/manga/alpha/?id=42&utm=drop#frag',
        title: '  Alpha  ',
        categories: ['Action', 'Seinen'],
        progress: { number: 3, pageIndex: 4, totalPages: 20, readAt: NOW - 200 },
      }),
      makeItem({
        url: 'https://example.org/manga/jp-work',
        title: '進撃の巨人',
        categories: ['Drama'],
      }),
    ]);
    const snapshot = emptySnapshot();
    const seeded = seedFavorites(snapshot, sources, incoming, NOW);

    expect(snapshot.mangas).toHaveLength(0);
    expect(seeded.mangas).toHaveLength(2);
    expect(seeded.mangaSources).toHaveLength(2);

    const firstManga = seeded.mangas[0];
    const firstLink = seeded.mangaSources[0];
    const expectedAlphaId = `m_${hashStableId('alpha')}`;
    expect(firstManga).toEqual({
      id: expectedAlphaId,
      normalizedKey: 'alpha',
      title: 'Alpha',
      altTitles: [],
      publicationStatus: 'unknown',
      genres: [],
      favorite: false,
      libraryStatus: 'reading',
      categories: [],
      preferredSourceId: 'src-main',
      unreadCount: 0,
      addedAt: NOW,
      updatedAt: NOW,
    });
    expect(firstManga?.coverUrl).toBeUndefined();
    expect(firstLink).toEqual({
      id: `ms_${hashStableId(`${expectedAlphaId}::src-main`)}`,
      mangaId: expectedAlphaId,
      sourceId: 'src-main',
      sourceMangaUrl: 'https://example.org/manga/alpha?id=42',
      sourceTitle: 'Alpha',
      lastSyncedAt: NOW,
    });

    const jpManga = seeded.mangas[1];
    const expectedJpKey = hashStableId('https://example.org/manga/jp-work');
    expect(jpManga?.normalizedKey).toBe(expectedJpKey);
    expect(jpManga?.id).toBe(`m_${hashStableId(expectedJpKey)}`);

    const merged: LibrarySnapshot = {
      ...snapshot,
      mangas: [...snapshot.mangas, ...seeded.mangas],
      mangaSources: [...snapshot.mangaSources, ...seeded.mangaSources],
    };

    // Idempotent before applying planLibraryImport
    expect(seedFavorites(merged, sources, incoming, NOW)).toEqual({ mangas: [], mangaSources: [] });

    // planLibraryImport projects favorite and categories without inventing fake chapters
    const plan = planLibraryImport(merged, incoming, NOW);
    expect(plan.matched).toBe(2);
    expect(plan.unmatched).toHaveLength(0);
    expect(plan.favoriteChanges).toBe(2);
    expect(plan.chapters).toHaveLength(0);
    expect(plan.history).toHaveLength(0);
    expect(plan.skippedProgress).toBe(0);
    expect(plan.deferred).toHaveLength(1);
    expect(plan.deferred[0]?.id).toBe(expectedAlphaId);
    const replay = planLibraryImport(merged, incoming, NOW, { queued: plan.deferred });
    expect(replay.deferred).toEqual([]);
    expect(replay.skippedProgress).toBe(1);
    expect(plan.mangas.find((m) => m.id === expectedAlphaId)?.favorite).toBe(true);
    expect(plan.mangas.find((m) => m.id === expectedAlphaId)?.categories).toEqual(['Action', 'Seinen']);

    // Idempotent after applying planLibraryImport
    const applied: LibrarySnapshot = { ...merged, mangas: plan.mangas };
    expect(seedFavorites(applied, sources, incoming, NOW)).toEqual({ mangas: [], mangaSources: [] });
  });

  it('keeps homonymous editions and their queued positions separate across different sources', () => {
    const sources = [makeSource('a', 'https://a.example.org'), makeSource('b', 'https://b.example.org')];
    const items = ['a', 'b'].map((host, index) => makeItem({
      title: 'Two editions', url: 'https://' + host + '.example.org/series/test',
      progress: { number: index + 10, pageIndex: index, totalPages: 12, readAt: NOW - 200 },
    }));
    const library = makeLibrary(items);
    const result = seedFavorites(emptySnapshot(), sources, library, NOW);
    expect(new Set(result.mangas.map(m => m.id)).size).toBe(2);
    const snapshot = { ...emptySnapshot(), ...result };
    const plan = planLibraryImport(snapshot, library, NOW);
    expect(plan.deferred.map(p => [p.sourceId, p.progress.number])).toEqual([['a', 10], ['b', 11]]);
    expect(plan.deferred[0]?.id).not.toBe(plan.deferred[1]?.id);
    expect(seedFavorites(snapshot, sources, library, NOW).mangas).toEqual([]);
    expect(seedFavorites(emptySnapshot(), sources, makeLibrary([...items].reverse()), NOW).mangas.reverse())
      .toEqual(result.mangas);
    const duplicates = makeLibrary([items[0]!, { ...items[1]!, url: 'https://a.example.org/series/other' }]);
    expect(seedFavorites(emptySnapshot(), sources, duplicates, NOW).mangas).toHaveLength(0);
  });

  it('requires a single enabled HTTPS source with matching origin and base directory', () => {
    const sources = [
      makeSource('disabled', 'https://disabled.example.org', false),
      makeSource('http-only', 'http://http.example.org', true),
      makeSource('with-port', 'https://port.example.org:8443', true),
      makeSource('with-creds', 'https://user:pass@creds.example.org', true),
      makeSource('dup-a', 'https://dup.example.org', true),
      makeSource('dup-b', 'https://www.dup.example.org', true),
      makeSource('wt-fr', 'https://www.webtoons.com/fr/', true),
      makeSource('wt-en', 'https://www.webtoons.com/en', true),
      makeSource('root-ex', 'https://overlap.example.org', true),
      makeSource('sub-ex', 'https://overlap.example.org/fr', true),
    ];
    const incoming = makeLibrary([
      makeItem({ url: 'https://disabled.example.org/manga/a', title: 'Disabled' }),
      makeItem({ url: 'http://http.example.org/manga/b', title: 'HttpSource' }),
      makeItem({ url: 'http://www.webtoons.com/fr/genre/c/list?title_no=1', title: 'HttpItem' }),
      makeItem({ url: 'https://port.example.org/manga/d', title: 'Port' }),
      makeItem({ url: 'https://creds.example.org/manga/e', title: 'Creds' }),
      makeItem({ url: 'https://dup.example.org/manga/f', title: 'DupOrigin' }),
      makeItem({ url: 'https://www.webtoons.com/es/genre/g/list?title_no=2', title: 'WrongLang' }),
      makeItem({ url: 'https://www.webtoons.com/fr-extra/genre/g2/list?title_no=3', title: 'BasePrefixBypass' }),
      makeItem({ url: 'https://overlap.example.org/fr/manga/h', title: 'OverlapAmbiguous' }),
      makeItem({ url: 'https://www.webtoons.com/fr/genre/tower/list?title_no=123&sort=foo', title: 'Webtoon FR' }),
      makeItem({ url: 'https://webtoons.com/en/action/hero/list?title_no=456', title: 'Webtoon EN' }),
    ]);

    const res = seedFavorites(emptySnapshot(), sources, incoming, NOW);
    expect(res.mangas.map((m) => m.title)).toEqual(['Webtoon FR', 'Webtoon EN']);
    expect(res.mangaSources.map((l) => l.sourceId)).toEqual(['wt-fr', 'wt-en']);
    expect(res.mangaSources[0]?.sourceMangaUrl).toBe('https://www.webtoons.com/fr/genre/tower/list?title_no=123');
  });

  it('skips non-favorites, non-series paths, admin routes, chapters, and hidden content', () => {
    const sources = [
      makeSource('main', 'https://example.org'),
      makeSource('wt', 'https://www.webtoons.com/fr'),
    ];
    const incoming = makeLibrary([
      makeItem({ url: 'https://example.org/manga/not-fav', title: 'NotFav', favorite: false, categories: [], progress: { number: 1, pageIndex: 0, totalPages: 10, readAt: NOW - 10 } }),
      makeItem({ url: 'https://example.org/admin/users', title: 'Admin' }),
      makeItem({ url: 'https://example.org/wp-admin/post.php', title: 'WpAdmin' }),
      makeItem({ url: 'https://example.org/api/v1/series', title: 'Api' }),
      makeItem({ url: 'https://example.org/login', title: 'Login' }),
      makeItem({ url: 'https://example.org/search?id=5', title: 'Search' }),
      makeItem({ url: 'https://example.org/manga', title: 'BareIndex' }),
      makeItem({ url: 'https://example.org/genre/action', title: 'GenrePage' }),
      makeItem({ url: 'https://example.org/manga/.secret', title: 'DotHidden' }),
      makeItem({ url: 'https://example.org/manga/%2ehidden', title: 'EncodedHidden' }),
      makeItem({ url: 'https://example.org/hidden/series', title: 'HiddenSeg' }),
      makeItem({ url: 'https://example.org/manga/one/chapter-1', title: 'ChapterDash' }),
      makeItem({ url: 'https://example.org/manga/two/ch-12', title: 'ChDash' }),
      makeItem({ url: 'https://example.org/manga/three/15', title: 'TrailingChapterNum' }),
      makeItem({ url: 'https://example.org/read/four', title: 'ReaderPath' }),
      makeItem({ url: 'https://example.org/manga/five?manga_id=1&chapter_id=2', title: 'ChapterQuery' }),
      makeItem({ url: 'https://www.webtoons.com/fr/genre/six/ep-1/viewer?title_no=9&episode_no=1', title: 'WebtoonEp' }),
      makeItem({ url: 'https://example.org/manga/seven.js', title: 'ScriptExt' }),
      makeItem({ url: 'https://example.org/en/manga/98765', title: 'NumericSeriesId' }),
    ]);

    const res = seedFavorites(emptySnapshot(), sources, incoming, NOW);
    expect(res.mangas.map((m) => m.title)).toEqual(['NumericSeriesId']);
  });

  it('skips duplicates, ambiguity, existing aliases, and tombstones without merging by title', () => {
    const existingManga = makeManga(`m_${hashStableId('existingtitle')}`, 'Existing Title', {
      altTitles: ['Known Alias'],
    });
    const existingLink = makeLink(
      existingManga.id,
      'other-src',
      'https://example.org/manga/already-linked',
      'Source Alias',
    );
    const snapshot: LibrarySnapshot = {
      mangas: [existingManga],
      mangaSources: [existingLink],
      chapters: [],
      history: [],
    };
    const sources = [makeSource('main', 'https://example.org')];
    const tombstonedId = `m_${hashStableId('deletedseries')}`;
    const removed: Record<string, number> = {
      [tombstonedId]: NOW - 5000,
      'example.org/manga/tomb-url': NOW - 5000,
    };

    const incoming = makeLibrary([
      makeItem({ url: 'https://www.example.org/manga/already-linked', title: 'Brand New Name' }),
      makeItem({ url: 'https://example.org/manga/same-title', title: 'Existing-Title' }),
      makeItem({ url: 'https://example.org/manga/alt-match', title: 'known alias' }),
      makeItem({ url: 'https://example.org/manga/src-alias', title: 'Source Alias' }),
      makeItem({ url: 'https://example.org/manga/deleted-one', title: 'Deleted Series' }),
      makeItem({ url: 'https://example.org/manga/tomb-url', title: 'Tomb URL Series' }),
      makeItem({ url: 'https://example.org/manga/dup-1', title: 'Same Title' }),
      makeItem({ url: 'https://example.org/manga/dup-2', title: 'Same-Title' }),
      makeItem({ url: 'https://example.org/manga/jp-1', title: '鬼滅の刃' }),
      makeItem({ url: 'https://example.org/manga/jp-2', title: '鬼滅の刃' }),
      makeItem({ url: 'https://example.org/manga/constructor-manga', title: 'Constructor' }),
    ]);

    const res = seedFavorites(snapshot, sources, incoming, NOW, removed);
    expect(res.mangas.map((m) => m.title)).toEqual(['Constructor']);
  });
});
