import { describe, expect, it, vi } from 'vitest';
import { importBackupJson, inspectBackupJson } from '@/src/core/db/backup';
import { DEFAULT_APP_SETTINGS, db } from '@/src/core/db/db';
import { decodeHtmlEntitiesSafe } from '@/src/core/parser/domParser';
import { parseKeiyoushiRepoUrl } from '@/src/core/parser/keiyoushiImporter';
import { FRENCH_CUSTOM_RECIPES } from '@/src/core/parser/keiyoushiThemes';
import {
  installSelectedJsonRepoSources,
  refreshInstalledJsonRepoSources,
  scanJsonRepositoryCatalog,
} from '@/src/core/parser/repositoryService';
import { computeCustomAccentTokens, normalizeHexColor } from '@/src/core/theme/theme';
import type { InstalledSourceRecord } from '@/src/core/types/manga';
import { rankAndFilterSearchResults } from '@/src/features/explore/searchRanking';

function makeSource(id: string, name: string, favorite = false): InstalledSourceRecord {
  return {
    id,
    repoId: 'repo_test',
    name,
    lang: 'fr',
    baseUrl: `https://${id}.example.com`,
    enabled: true,
    favorite,
    rawConfig: {
      id,
      name,
      lang: 'fr',
      baseUrl: `https://${id}.example.com`,
    } as InstalledSourceRecord['rawConfig'],
    resolvedConfig: {
      id,
      name,
      lang: 'fr',
      baseUrl: `https://${id}.example.com`,
    } as InstalledSourceRecord['resolvedConfig'],
    updatedAt: 0,
  };
}

describe('v0.5.0 pre-release fixes', () => {
  it('decodes HTML entities cleanly without relying on innerHTML', () => {
    expect(decodeHtmlEntitiesSafe('&Eacute;t&eacute; &laquo;One Piece&raquo; &amp; Co&#33; &#x20AC;')).toBe(
      'Été «One Piece» & Co! €',
    );
    expect(decodeHtmlEntitiesSafe('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe(
      '<script>alert(1)</script>',
    );
    expect(decodeHtmlEntitiesSafe('Bad &#99999999; entity')).toBe('Bad &#99999999; entity');
    expect(decodeHtmlEntitiesSafe('No entities here')).toBe('No entities here');
  });

  it('does not hijack KumoYomi official JSON repo URL as a Keiyoushi repo', () => {
    expect(parseKeiyoushiRepoUrl('https://github.com/KumoYomi-Sources/extensions-source')).toBeNull();
    expect(parseKeiyoushiRepoUrl('https://github.com/KumoYomi/kumoyomi')).toBeNull();
    const keiyoushi = parseKeiyoushiRepoUrl('https://github.com/keiyoushi/extensions-source');
    expect(keiyoushi).not.toBeNull();
    expect(keiyoushi?.owner.toLowerCase()).toBe('keiyoushi');
    const explicitTree = parseKeiyoushiRepoUrl(
      'https://github.com/KumoYomi-Sources/extensions-source/tree/main/src/fr',
    );
    expect(explicitTree).not.toBeNull();
  });

  it('configures clientFilterFields on BigSolo search recipe', () => {
    const bigsoloFactory = FRENCH_CUSTOM_RECIPES.bigsolo;
    expect(bigsoloFactory).toBeDefined();
    const bigsolo = bigsoloFactory!(
      {
        slug: 'bigsolo',
        id: 'bigsolo-fr',
        name: 'BigSolo',
        lang: 'fr',
        baseUrl: 'https://bigsolo.org',
        nsfw: false,
      },
      '',
    );
    expect(bigsolo.search?.clientFilterFields).toEqual(['title', 'alt_titles', 'slug', 'author']);
    expect(bigsolo.search?.clientPaginate).toBe(true);
  });

  it('computes contrast-safe custom accent tokens for dark and light themes', () => {
    expect(normalizeHexColor('#ABC')).toBe('#aabbcc');
    expect(normalizeHexColor('invalid')).toBeNull();

    const brightYellowDark = computeCustomAccentTokens('#facc15', false);
    expect(brightYellowDark['--ky-accent']).toBe('#facc15');
    expect(brightYellowDark['--ky-accent-on']).toBe('#141414');

    const brightYellowPaper = computeCustomAccentTokens('#facc15', true);
    expect(brightYellowPaper['--ky-accent-on']).toBe('#141414');
    expect(brightYellowPaper['--ky-accent-text']).not.toBe('#facc15');

    const deepIndigoDark = computeCustomAccentTokens('#1e1b4b', false);
    expect(deepIndigoDark['--ky-accent-on']).toBe('#ffffff');
    expect(deepIndigoDark['--ky-accent-text']).not.toBe('#1e1b4b');
  });

  it('keeps separate per-source search cards and isolates noisy Aniverse partial matches', () => {
    const aniverse = makeSource('aniverse', 'Aniverse');
    const mangamoins = makeSource('mangamoins', 'MangaMoins', true);
    const punkrecords = makeSource('punkrecords', 'Punk Records');

    const ranked = rankAndFilterSearchResults(
      [
        {
          source: aniverse,
          item: { sourceId: 'aniverse', title: 'One Piece', url: 'https://aniverse.fr/manga/one-piece' },
        },
        {
          source: mangamoins,
          item: { sourceId: 'mangamoins', title: 'One Piece', url: 'https://mangamoins.com/manga/one-piece' },
        },
        {
          source: punkrecords,
          item: { sourceId: 'punkrecords', title: 'One Piece', url: 'https://punk.fr/manga/one-piece' },
        },
        {
          source: aniverse,
          item: {
            sourceId: 'aniverse',
            title: 'One Piece - Colored Version',
            url: 'https://aniverse.fr/manga/one-piece-colored',
          },
        },
        {
          source: aniverse,
          item: {
            sourceId: 'aniverse',
            title: 'Female Cultivators Are After Me',
            url: 'https://aniverse.fr/manga/female-cultivators',
          },
        },
        {
          source: aniverse,
          item: {
            sourceId: 'aniverse',
            title: 'The 31st Piece Turns the Tables',
            url: 'https://aniverse.fr/manga/31st-piece',
          },
        },
        {
          source: aniverse,
          item: {
            sourceId: 'aniverse',
            title: 'Shokugeki no Sanji',
            url: 'https://aniverse.fr/manga/sanji',
          },
        },
        // Exact duplicate inside same source should be deduplicated
        {
          source: aniverse,
          item: { sourceId: 'aniverse', title: 'One Piece', url: 'https://aniverse.fr/manga/one-piece' },
        },
      ],
      'one piece',
    );

    expect(ranked.primary).toHaveLength(4);
    expect(ranked.primary.slice(0, 3).map((r) => r.source.id)).toEqual([
      'mangamoins',
      'aniverse',
      'punkrecords',
    ]);
    expect(ranked.partial.map((r) => r.item.title)).toEqual([
      'The 31st Piece Turns the Tables',
      'Female Cultivators Are After Me',
      'Shokugeki no Sanji',
    ]);
  });

  it('validates and sanitizes backup payloads via inspectBackupJson', () => {
    expect(() => inspectBackupJson('null')).toThrow(/Invalid backup file/);
    expect(() => inspectBackupJson(JSON.stringify({ schemaVersion: 2 }))).toThrow(
      /Unsupported backup version/,
    );

    const preview = inspectBackupJson(
      JSON.stringify({
        schemaVersion: 1,
        exportedAt: 1700000000000,
        repositories: [
          { id: 'r1', name: 'Valid Repo', url: 'https://example.com/index.json', lastFetchedAt: 1 },
          { id: 'r2', name: 'Evil Repo', url: 'javascript:alert(1)', lastFetchedAt: 1 },
        ],
        sources: [
          {
            id: 's1',
            repoId: 'r1',
            name: 'Valid',
            lang: 'fr',
            baseUrl: 'https://example.com',
            enabled: true,
            rawConfig: {},
            resolvedConfig: {},
            updatedAt: 1,
          },
          {
            id: 's2',
            repoId: 'r1',
            name: 'Evil',
            lang: 'fr',
            baseUrl: 'data:text/html,hi',
            enabled: true,
            rawConfig: {},
            resolvedConfig: {},
            updatedAt: 1,
          },
        ],
        mangas: [{ id: 'm1', title: 'One Piece', normalizedKey: 'onepiece' }],
        chapters: [
          {
            id: 'c1',
            mangaId: 'm1',
            sourceId: 's1',
            sourceChapterUrl: 'https://example.com/ch1',
            title: 'Ch 1',
            chapterNumber: 1,
            orderIndex: 0,
            read: false,
            lastPageRead: 0,
            totalPages: 20,
            isNew: false,
            fetchedAt: 1,
          },
          {
            id: 'c2',
            mangaId: 'm1',
            sourceId: 's1',
            sourceChapterUrl: 'javascript:void(0)',
            title: 'Bad',
            chapterNumber: 2,
            orderIndex: 1,
            read: false,
            lastPageRead: 0,
            totalPages: 0,
            isNew: false,
            fetchedAt: 1,
          },
        ],
      }),
    );

    expect(preview.repositoriesCount).toBe(1);
    expect(preview.sourcesCount).toBe(1);
    expect(preview.mangasCount).toBe(1);
    expect(preview.chaptersCount).toBe(1);
    expect(preview.exportedAt).toBe(1700000000000);
  });

  it('supports merge mode preserving progress and replace mode clearing offline caches', async () => {
    const existingChapter = {
      id: 'c1',
      mangaId: 'm1',
      sourceId: 's1',
      sourceChapterUrl: 'https://example.com/ch1',
      title: 'Ch 1',
      chapterNumber: 1,
      orderIndex: 0,
      read: true,
      lastPageRead: 14,
      totalPages: 20,
      isNew: false,
      fetchedAt: 10,
    };

    const storedChapters = new Map<string, typeof existingChapter>([['c1', existingChapter]]);
    const clearCalls: string[] = [];

    const txSpy = vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      const cb = args[args.length - 1] as () => Promise<unknown>;
      return cb();
    }) as never);

    vi.spyOn(db.repositories, 'clear').mockImplementation((async () => { clearCalls.push('repositories'); }) as never);
    vi.spyOn(db.templates, 'clear').mockImplementation((async () => { clearCalls.push('templates'); }) as never);
    vi.spyOn(db.sources, 'clear').mockImplementation((async () => { clearCalls.push('sources'); }) as never);
    vi.spyOn(db.mangas, 'clear').mockImplementation((async () => { clearCalls.push('mangas'); }) as never);
    vi.spyOn(db.mangaSources, 'clear').mockImplementation((async () => { clearCalls.push('mangaSources'); }) as never);
    vi.spyOn(db.chapters, 'clear').mockImplementation((async () => { clearCalls.push('chapters'); }) as never);
    vi.spyOn(db.history, 'clear').mockImplementation((async () => { clearCalls.push('history'); }) as never);
    vi.spyOn(db.offlineChapters, 'clear').mockImplementation((async () => { clearCalls.push('offlineChapters'); }) as never);
    vi.spyOn(db.chapterPageBlobs, 'clear').mockImplementation((async () => { clearCalls.push('chapterPageBlobs'); }) as never);
    vi.spyOn(db.pendingResume, 'clear').mockImplementation((async () => { clearCalls.push('pendingResume'); }) as never);
    vi.spyOn(db.chapterPageLists, 'clear').mockImplementation((async () => { clearCalls.push('chapterPageLists'); }) as never);

    vi.spyOn(db.chapters, 'get').mockImplementation((async (id: string) => storedChapters.get(id)) as never);
    vi.spyOn(db.chapters, 'put').mockImplementation((async (row: typeof existingChapter) => {
      storedChapters.set(row.id, row);
      return row.id;
    }) as never);
    vi.spyOn(db.settings, 'get').mockResolvedValue(DEFAULT_APP_SETTINGS);
    vi.spyOn(db.settings, 'put').mockResolvedValue('default');

    const incomingPayload = JSON.stringify({
      schemaVersion: 1,
      exportedAt: 20,
      chapters: [
        {
          ...existingChapter,
          read: false,
          isNew: true,
          lastPageRead: 3,
          totalPages: 18,
        },
        {
          ...existingChapter,
          id: 'c2',
          sourceChapterUrl: 'https://example.com/ch2',
          title: 'Ch 2',
          chapterNumber: 2,
          read: false,
          lastPageRead: 5,
          totalPages: 22,
        },
      ],
      settings: { ...DEFAULT_APP_SETTINGS, customCategories: ['Action'] },
    });

    const mergeRes = await importBackupJson(incomingPayload, { mode: 'merge' });
    expect(mergeRes.mode).toBe('merge');
    expect(clearCalls).toEqual([]);
    expect(storedChapters.get('c1')?.read).toBe(true);
    expect(storedChapters.get('c1')?.isNew).toBe(false);
    expect(storedChapters.get('c1')?.lastPageRead).toBe(14);
    expect(storedChapters.get('c1')?.totalPages).toBe(20);
    expect(storedChapters.get('c2')?.lastPageRead).toBe(5);

    vi.spyOn(db.chapters, 'bulkPut').mockResolvedValue(undefined as never);
    const replaceRes = await importBackupJson(incomingPayload, { mode: 'replace' });
    expect(replaceRes.mode).toBe('replace');
    expect(clearCalls).toContain('offlineChapters');
    expect(clearCalls).toContain('chapterPageBlobs');
    expect(clearCalls).toContain('chapterPageLists');
    expect(clearCalls).toContain('pendingResume');

    txSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('scans a JSON repo selectively without bulk-installing all sources and refreshes only installed ones', async () => {
    const manifestUrl = 'https://raw.githubusercontent.com/KumoYomi-Sources/extensions-source/main/index.json';
    const baseSource = (id: string, name: string, nsfw = false) => ({
      id,
      name,
      lang: 'fr',
      extends: 'madara',
      baseUrl: `https://${id}.example`,
      ...(nsfw ? { nsfw: true } : {}),
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === manifestUrl) {
        return new Response(
          JSON.stringify({
            name: 'KumoYomi Extensions Source',
            version: '2.0.0',
            templates: [],
            sources: ['./sources/fr/a-fr.json', './sources/fr/b-fr.json', './sources/fr/c-fr.json'],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/a-fr.json')) return new Response(JSON.stringify(baseSource('a-fr', 'Alpha')), { status: 200 });
      if (url.endsWith('/b-fr.json')) return new Response(JSON.stringify(baseSource('b-fr', 'Beta')), { status: 200 });
      if (url.endsWith('/c-fr.json')) return new Response(JSON.stringify(baseSource('c-fr', 'Gamma', true)), { status: 200 });
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch);

    const savedRepos = new Map<string, unknown>();
    const savedSources = new Map<string, InstalledSourceRecord>();

    vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      const cb = args[args.length - 1] as () => Promise<unknown>;
      return cb();
    }) as never);
    vi.spyOn(db.templates, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.templates, 'bulkPut').mockResolvedValue(undefined as never);
    vi.spyOn(db.repositories, 'put').mockImplementation((async (repo: { id: string }) => {
      savedRepos.set(repo.id, repo);
      return repo.id;
    }) as never);
    vi.spyOn(db.sources, 'toArray').mockImplementation((async () =>
      Array.from(savedSources.values())) as never);
    vi.spyOn(db.sources, 'bulkPut').mockImplementation((async (rows: InstalledSourceRecord[]) => {
      for (const r of rows) savedSources.set(r.id, r);
    }) as never);
    vi.spyOn(db.sources, 'where').mockImplementation((() => ({
      equals: (repoId: string) => ({
        toArray: async () => Array.from(savedSources.values()).filter((s) => s.repoId === repoId),
      }),
    })) as never);

    // 1. Scanning must NOT install any sources automatically
    const progressCalls: Array<[number, number]> = [];
    const scan = await scanJsonRepositoryCatalog(
      'https://github.com/KumoYomi-Sources/extensions-source',
      (done, total) => progressCalls.push([done, total]),
    );
    expect(scan.entries.map((e) => e.id)).toEqual(['a-fr', 'b-fr', 'c-fr']);
    expect(scan.entries[2]?.nsfw).toBe(true);
    expect(progressCalls[progressCalls.length - 1]).toEqual([3, 3]);
    expect(savedSources.size).toBe(0);
    expect(savedRepos.size).toBe(0);

    // 2. Installing ONLY ['a-fr'] installs strictly 1 source
    const res1 = await installSelectedJsonRepoSources(scan, ['a-fr'], {
      skipAlreadyInstalled: true,
    });
    expect(res1.installedCount).toBe(1);
    expect(Array.from(savedSources.keys())).toEqual(['a-fr']);
    expect(savedRepos.size).toBe(1);

    // 3. Refreshing repo updates ONLY already-installed ['a-fr'], never bulk-adding b-fr / c-fr
    const refRes = await refreshInstalledJsonRepoSources(scan.repoId, scan.manifestUrl);
    expect(refRes.sourcesCount).toBe(1);
    expect(Array.from(savedSources.keys())).toEqual(['a-fr']);

    vi.restoreAllMocks();
  });
});
