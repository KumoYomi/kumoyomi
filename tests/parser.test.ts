import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildHashUrl, parseHashRoute, replaceHashSilently } from '@/src/app/router';
import { db, DEFAULT_APP_SETTINGS, normalizeMangaKey } from '@/src/core/db/db';
import {
  addCustomCategory,
  resolveEffectiveReadingPrefs,
  setMangaCategories,
} from '@/src/core/db/mangaRepository';
import { LOCALE_OPTIONS, translate } from '@/src/core/i18n';
import { en } from '@/src/core/i18n/locales/en';
import { es } from '@/src/core/i18n/locales/es';
import { fr } from '@/src/core/i18n/locales/fr';
import { zh } from '@/src/core/i18n/locales/zh';
import type { TranslationKey } from '@/src/core/i18n/types';
import { formatBytes } from '@/src/core/offline/offlineCache';
import { extractChapterNumber } from '@/src/core/parser/chapterNumber';
import {
  normalizeChaptersDescending,
  sortChaptersAsc,
  sortChaptersDesc,
} from '@/src/core/parser/chapterOrder';
import { parseFlexibleDate } from '@/src/core/parser/dateParser';
import { parserEngine, UniversalParserEngine } from '@/src/core/parser/engine';
import {
  createInstalledSourceMatcher,
  isCatalogSourceAlreadyInstalled,
  parseKeiyoushiGradleBuild,
  parseKeiyoushiRepoUrl,
} from '@/src/core/parser/keiyoushiImporter';
import {
  BUILT_IN_KEIYOUSHI_TEMPLATES,
  buildThemeSourceConfig,
  compileFrenchKotlinSource,
  FRENCH_CUSTOM_RECIPES,
} from '@/src/core/parser/keiyoushiThemes';
import {
  getLastCloudflareUnlockTime,
  notifyCloudflareDomainUnlocked,
  onCloudflareDomainUnlocked,
  registerInProcessTabProxyHandler,
} from '@/src/core/extension/browserBridge';
import { runWithAutoCloudflarePopup } from '@/src/core/extension/cfAutoVerify';
import * as cfPopup from '@/src/core/extension/cfPopup';
import {
  computeCoverTargetSize,
  resampleCoverBlobForDisplay,
} from '@/src/core/image-loader/coverResampler';
import {
  clearCoverBlobCache,
  clearImageProxyCache,
  clearPageBlobCache,
  fetchImageAsBlobUrl,
  getPageCacheStats,
  revokeScopeBlobUrls,
} from '@/src/core/image-loader/blobImageLoader';
import {
  getHostCooldownStatus,
  isHostInCooldownOrBlocked,
  recordHostCloudflareBlock,
  recordHostRateLimit,
  resetHostSchedulerState,
} from '@/src/core/image-loader/hostScheduler';
import {
  countCachedPagesForList,
  DEFAULT_PAGE_CACHE_MAX_MB,
  DEFAULT_PAGE_CACHE_TTL_DAYS,
  getCachedChapterPageList,
  getCachedPageBlob,
  getPageCacheConfig,
  isValidImageBlob,
  MAX_PAGE_CACHE_MB,
  putCachedChapterPageList,
  putCachedPageBlob,
} from '@/src/core/image-loader/pageCache';
import {
  isLowResCoverUrl,
  pickLargestSrcsetUrl,
  shouldReplaceCoverUrl,
  upgradeCoverImageUrl,
} from '@/src/core/parser/coverQuality';
import {
  isCloudflareChallengeResponse,
  isPureRateLimitResponse,
  looksLikeCloudflareChallengeTitle,
} from '@/src/core/parser/cloudflareDetect';
import {
  decodeHtmlEntitiesSafe,
  parseHtmlDocument,
} from '@/src/core/parser/domParser';
import {
  clearTabProxyCache,
  CloudflareChallengeError,
  extractNextJsFlightObjects,
} from '@/src/core/parser/httpClient';
import {
  isManualLocalRepoId,
  LOCAL_IMPORTS_REPO_ID,
  removeSource,
} from '@/src/core/parser/repositoryService';
import { buildSmartSpreads, resolvePagedClickZone } from '@/src/features/reader/PagedStage';
import {
  clampReaderZoom,
  computeWebtoonScaledWidth,
  computeWheelZoomDelta,
  stepReaderZoom,
} from '@/src/features/reader/zoomUtils';
import {
  resolveSourceWithTemplates,
  validateRawSourceConfig,
  validateTemplateConfig,
} from '@/src/core/parser/validator';
import type { SourceTemplateConfig } from '@/src/core/types/source';
import { checkLibraryUpdates } from '@/src/core/updater/updateChecker';
import { convertKeiyoushiDirectory } from '~/tools/mihon-converter/convert.mjs';

function loadFixtureJson<T>(relativePath: string): T {
  const full = resolve(__dirname, 'fixtures', relativePath);
  return JSON.parse(readFileSync(full, 'utf8')) as T;
}

describe('KumoYomi Universal Parser & Templates', () => {
  const originesTpl = validateTemplateConfig(loadFixtureJson('template-origines.json'));
  const madaraTpl = validateTemplateConfig(loadFixtureJson('template-madara.json'));
  const demoOriginesRaw = validateRawSourceConfig(
    loadFixtureJson('source-demo-origines.json'),
  );

  const templateMap = new Map<string, SourceTemplateConfig>([
    [originesTpl.id, originesTpl],
    [madaraTpl.id, madaraTpl],
  ]);

  afterEach(() => {
    vi.restoreAllMocks();
    registerInProcessTabProxyHandler(null);
    clearTabProxyCache();
    clearImageProxyCache();
    revokeScopeBlobUrls('reader-test');
  });

  it('résout correctement l’héritage extends="origines"', () => {
    const resolved = resolveSourceWithTemplates(demoOriginesRaw, templateMap);
    expect(resolved.id).toBe('demo-origines-fr');
    expect(resolved.baseUrl).toBe('https://demo-origines.example');
    expect(resolved.popular?.request.method).toBe('POST');
    expect(resolved.popular?.request.responseType).toBe('json-html');
    expect(resolved.chapters.request?.url).toBe('{{mangaUrlSlash}}ajax/chapters/');
    expect(resolved.pages.request.queryParams).toEqual({ style: 'list' });
  });

  it('parse le catalogue JSON-HTML, les détails <dt>/<dd>, les chapitres FR et les planches ?style=list (Origines)', async () => {
    const resolved = resolveSourceWithTemplates(demoOriginesRaw, templateMap);
    const engine = new UniversalParserEngine();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://demo-origines.example/wp-admin/admin-ajax.php') {
        expect(init?.method).toBe('POST');
        expect(String(init?.body)).toContain('action=madara_child_catalogue');
        expect(String(init?.body)).toContain('s=Kumo');
        return new Response(
          JSON.stringify({
            data: {
              more: true,
              html: `
                <a class="ori-card" href="/oeuvre/les-chroniques-de-kumo/">
                  <img data-src="/wp-content/uploads/kumo.jpg" />
                  <span class="ori-card-title">Les Chroniques de Kumo</span>
                </a>
              `,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === 'https://demo-origines.example/oeuvre/les-chroniques-de-kumo/') {
        return new Response(
          `
          <html><body>
            <h1 class="ori-sr-title">Les Chroniques de Kumo</h1>
            <div class="ori-sr-cover"><img src="https://demo-origines.example/cover-kumo.webp" /></div>
            <div class="ori-sr-infos">
              <dl>
                <dt>Auteur</dt><dd>Kumo Studio</dd>
                <dt>Artiste</dt><dd>Yomi Art</dd>
                <dt>Statut</dt><dd>En cours</dd>
                <dt>Nom alternatif</dt><dd>Kumo Chronicles; Kumo no Kioku</dd>
              </dl>
            </div>
            <div class="ori-sr-syn-texte">
              <p>Paragraphe un du synopsis.</p>
              <p>Paragraphe deux du synopsis.</p>
            </div>
            <div class="ori-sr-genres">
              <a class="ori-sr-genre">Action</a>
              <a class="ori-sr-genre">Fantastique</a>
            </div>
          </body></html>
        `,
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }

      if (url === 'https://demo-origines.example/oeuvre/les-chroniques-de-kumo/ajax/chapters/') {
        expect(init?.method).toBe('POST');
        return new Response(
          `
          <div class="ori-chl-row">
            <a class="ori-chl-corps" href="/oeuvre/les-chroniques-de-kumo/chapitre-142-5/">
              <span class="ori-chl-nom">Chapitre 142.5 - Éveil</span>
              <span class="ori-chl-date" title="8 Août 2026">Il y a 2 jours</span>
            </a>
          </div>
          <div class="ori-chl-row">
            <a class="ori-chl-corps" href="/oeuvre/les-chroniques-de-kumo/chapitre-1/">
              <span class="ori-chl-nom">Chapitre 1</span>
              <span class="ori-chl-date" title="12 Févr 2025">12 Févr 2025</span>
            </a>
          </div>
        `,
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }

      if (url === 'https://demo-origines.example/oeuvre/les-chroniques-de-kumo/chapitre-142-5/?style=list') {
        return new Response(
          `
          <div class="reading-content">
            <img class="wp-manga-chapter-img" data-src="\n\t  https://cdn.demo-origines.example/pages/01.webp  \n" />
            <img class="wp-manga-chapter-img" src="/pages/02.webp" />
          </div>
        `,
          { status: 200, headers: { 'Content-Type': 'text/html' } },
        );
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    vi.stubGlobal('fetch', fetchMock);

    const searchRes = await engine.search(resolved, 'Kumo', 1);
    expect(searchRes.hasNextPage).toBe(true);
    expect(searchRes.items).toEqual([
      {
        sourceId: 'demo-origines-fr',
        title: 'Les Chroniques de Kumo',
        url: 'https://demo-origines.example/oeuvre/les-chroniques-de-kumo/',
        coverUrl: 'https://demo-origines.example/wp-content/uploads/kumo.jpg',
        latestChapter: undefined,
      },
    ]);

    const mangaUrl = searchRes.items[0]!.url;
    const details = await engine.getMangaDetails(resolved, mangaUrl);
    expect(details.title).toBe('Les Chroniques de Kumo');
    expect(details.author).toBe('Kumo Studio');
    expect(details.artist).toBe('Yomi Art');
    expect(details.status).toBe('ongoing');
    expect(details.genres).toEqual(['Action', 'Fantastique']);
    expect(details.altTitles).toEqual(['Kumo Chronicles', 'Kumo no Kioku']);
    expect(details.description).toBe('Paragraphe un du synopsis.\n\nParagraphe deux du synopsis.');

    const chapters = await engine.getChapters(resolved, mangaUrl, details.rawHtml);
    expect(chapters).toHaveLength(2);
    expect(chapters[0]?.title).toBe('Chapitre 142.5 - Éveil');
    expect(chapters[0]?.chapterNumber).toBe(142.5);
    expect(chapters[0]?.url).toBe('https://demo-origines.example/oeuvre/les-chroniques-de-kumo/chapitre-142-5/');
    expect(chapters[0]?.publishedAt).toBe(new Date(2026, 7, 8).getTime());

    const pages = await engine.getChapterPages(resolved, chapters[0]!.url);
    expect(pages).toEqual([
      { index: 0, imageUrl: 'https://cdn.demo-origines.example/pages/01.webp' },
      { index: 1, imageUrl: 'https://demo-origines.example/pages/02.webp' },
    ]);
  });

  it('parse correctement un site Madara et gère le fallbackInline des chapitres', async () => {
    const madaraSource = resolveSourceWithTemplates(
      {
        id: 'madara-demo',
        name: 'Madara Demo',
        lang: 'fr',
        extends: 'madara',
        baseUrl: 'https://madara.example.org',
      },
      templateMap,
    );
    const engine = new UniversalParserEngine();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/manga/hero-return/')) {
          return new Response(
            `
            <html><body>
              <div class="post-title"><h1><span class="manga-title-badges">HOT</span> Hero Return</h1></div>
              <div class="summary_image"><img data-lazy-src="/covers/hero.jpg" /></div>
              <div class="post-content_item">
                <div class="summary-heading"><h5>Statut</h5></div>
                <div class="summary-content">Terminé</div>
              </div>
              <div class="description-summary"><div class="summary__content"><p>Histoire complète.</p></div></div>
              <ul class="main version-chap">
                <li class="wp-manga-chapter">
                  <a href="/manga/hero-return/chapitre-10/">Chapitre 10</a>
                  <span class="chapter-release-date"><i>15/10/2026</i></span>
                </li>
              </ul>
            </body></html>
          `,
            { status: 200 },
          );
        }
        if (url.endsWith('/ajax/chapters/')) {
          return new Response('Not Found', { status: 404, statusText: 'Not Found' });
        }
        throw new Error(`Unexpected URL ${url}`);
      }),
    );

    const details = await engine.getMangaDetails(
      madaraSource,
      'https://madara.example.org/manga/hero-return/',
    );
    expect(details.title).toBe('Hero Return');
    expect(details.status).toBe('completed');
    expect(details.coverUrl).toBe('https://madara.example.org/covers/hero.jpg');

    const chapters = await engine.getChapters(
      madaraSource,
      'https://madara.example.org/manga/hero-return/',
      details.rawHtml,
    );
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.title).toBe('Chapitre 10');
    expect(chapters[0]?.chapterNumber).toBe(10);
  });

  it('détecte proprement les challenges Cloudflare (HTTP 403 + cf-mitigated)', async () => {
    const resolved = resolveSourceWithTemplates(demoOriginesRaw, templateMap);
    const engine = new UniversalParserEngine();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>cf</body></html>',
          {
            status: 403,
            headers: { 'cf-mitigated': 'challenge' },
          },
        );
      }),
    );

    await expect(engine.getPopular(resolved, 1)).rejects.toBeInstanceOf(CloudflareChallengeError);
  });

  it('normalise les clés manga, numéros de chapitre et dates FR/EN + Unix epoch', () => {
    expect(normalizeMangaKey('Les Chroniques de Kumo !')).toBe(
      normalizeMangaKey('les-chroniques-de-kumo'),
    );
    expect(extractChapterNumber('Tome 2 - Chapitre 14.5 : Final')).toBe(14.5);
    expect(extractChapterNumber('Prologue')).toBeNull();
    expect(parseFlexibleDate('8 Août 2026')).toBe(new Date(2026, 7, 8).getTime());
    expect(parseFlexibleDate('il y a 2 heures', 1_700_000_000_000)).toBe(
      1_700_000_000_000 - 7_200_000,
    );
    expect(parseFlexibleDate('1700000000')).toBe(1_700_000_000_000);
    expect(parseFlexibleDate('1700000000000')).toBe(1_700_000_000_000);
  });

  it('supporte API JSON générique, warmupUrl non-Cloudflare et pages numérotées désobfusquées', async () => {
    const jsonApiSource = resolveSourceWithTemplates(
      validateRawSourceConfig({
        id: 'api-demo-fr',
        name: 'API Demo',
        lang: 'fr',
        baseUrl: 'https://api-demo.example',
        warmupUrl: '{{baseUrl}}',
        popular: {
          request: { method: 'GET', url: '{{baseUrl}}/api/v1/trend', responseType: 'json' },
          itemsPath: 'data',
          fields: {
            title: { jsonPath: 'title', decodeHtmlEntities: true },
            url: { jsonPath: ['mangaSlug', 'slug'], prefix: '{{baseUrl}}/manga/' },
            cover: { jsonPath: 'cover', absoluteUrl: true },
          },
        },
        latest: {
          request: {
            method: 'GET',
            url: '{{baseUrl}}/api/v1/latest',
            queryParams: { page: '{{page}}', limit: '20' },
            responseType: 'json',
          },
          itemsPath: 'data',
          fields: {
            title: { jsonPath: 'title', decodeHtmlEntities: true },
            url: { jsonPath: ['mangaSlug', 'slug'], prefix: '{{baseUrl}}/manga/' },
            latestChapter: { jsonPath: 'chapitre', prefix: 'Chapitre ' },
          },
          hasNextPageCalc: { totalPath: 'total', limitPath: 'limit', pagePath: 'page', pageSize: 20 },
          pageSize: 20,
        },
        mangaDetails: {
          request: {
            method: 'GET',
            url: '{{baseUrl}}/api/v1/manga',
            queryParams: { manga: '{{mangaSlug}}' },
            responseType: 'json',
          },
          fields: {
            title: { jsonPath: 'info.title', decodeHtmlEntities: true },
            cover: { jsonPath: 'info.cover', absoluteUrl: true },
            author: { jsonPath: 'info.author', decodeHtmlEntities: true },
            description: { jsonPath: 'info.description', decodeHtmlEntities: true },
            status: { jsonPath: 'info.status' },
          },
        },
        chapters: {
          request: {
            method: 'GET',
            url: '{{baseUrl}}/api/v1/manga',
            queryParams: { manga: '{{mangaSlug}}' },
            responseType: 'json',
          },
          itemsPath: 'chapters',
          fields: {
            title: {
              jsonTemplate: 'Chapitre {{num}} - {{title}}',
              decodeHtmlEntities: true,
              replace: [
                { pattern: '\\s*-\\s*$', replacement: '' },
                { pattern: '^(Chapitre\\s+\\S+)\\s*-\\s*\\1$', replacement: '$1', flags: 'i' },
              ],
            },
            url: {
              jsonPath: 'slug',
              replace: [{ pattern: '^/?\\??scan/', replacement: '' }],
              prefix: '{{baseUrl}}/scan/',
            },
            chapterNumber: { jsonPath: 'num' },
            date: { jsonPath: 'time' },
          },
        },
        pages: {
          request: {
            method: 'GET',
            url: '{{baseUrl}}/api/v1/scan',
            queryParams: { slug: '{{chapterSlug}}' },
            responseType: 'json',
          },
          numberedPages: {
            countJsonPath: 'pageNumbers',
            baseUrlJsonPath: 'pagesBaseUrl',
            padStart: 2,
            extension: 'webp',
            stripSuffixes: ['_b'],
            stripTokensFromScript: {
              url: '{{baseUrl}}/js/reader.js',
              regexes: ["salt\\s*=\\s*['\"]([^'\"]+)['\"]"],
              minLength: 3,
              fallbackTokens: ['Z9_x'],
            },
          },
        },
      }),
      new Map(),
    );

    let warmedUp = false;
    let scriptFetchCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api-demo.example/') {
        warmedUp = true;
        return new Response('<html>ok</html>', { status: 200 });
      }
      if (url.startsWith('https://api-demo.example/api/v1/trend')) {
        if (!warmedUp) {
          return new Response('Session cookie required', { status: 403 });
        }
        return new Response(
          JSON.stringify({
            data: [{ title: 'Blade &amp; Soul', slug: 'blade_soul', cover: '/covers/bs.png' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://api-demo.example/api/v1/latest')) {
        return new Response(
          JSON.stringify({
            total: 25,
            page: 1,
            limit: 20,
            data: [{ title: 'Alpha', mangaSlug: 'alpha', chapitre: '42' }],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api-demo.example/api/v1/manga?manga=blade_soul') {
        return new Response(
          JSON.stringify({
            info: {
              title: 'Blade &amp; Soul',
              author: 'Kuro',
              status: 'En cours',
              cover: '/covers/bs.png',
              description: 'L&#039;histoire d&#039;un héros.',
            },
            chapters: [
              { slug: '/?scan/BS12', num: 12, title: 'Chapitre 12', time: 1_700_000_000 },
              { slug: 'BS11', num: 11, title: '', time: 1_699_900_000 },
              { slug: 'BS10', num: 10, title: 'Sp&eacute;cial', time: 1_699_800_000 },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api-demo.example/api/v1/scan?slug=BS12') {
        return new Response(
          JSON.stringify({
            pageNumbers: 3,
            pagesBaseUrl: 'https://cdn.api-demo.example/scans/bs12_x7q_b/',
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api-demo.example/js/reader.js') {
        scriptFetchCount += 1;
        return new Response(`const salt = "\\x5f\\x78\\x37\\x71";`, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const localEngine = new UniversalParserEngine();
    const pop = await localEngine.getPopular(jsonApiSource, 1);
    expect(warmedUp).toBe(true);
    expect(pop.hasNextPage).toBe(false);
    expect(pop.items[0]).toEqual({
      sourceId: 'api-demo-fr',
      title: 'Blade & Soul',
      url: 'https://api-demo.example/manga/blade_soul',
      coverUrl: 'https://api-demo.example/covers/bs.png',
      latestChapter: undefined,
    });

    const latest = await localEngine.getLatest(jsonApiSource, 1);
    expect(latest.hasNextPage).toBe(true);
    expect(latest.items[0]?.latestChapter).toBe('Chapitre 42');
    expect(latest.items[0]?.url).toBe('https://api-demo.example/manga/alpha');

    const details = await localEngine.getMangaDetails(
      jsonApiSource,
      'https://api-demo.example/manga/blade_soul',
    );
    expect(details.description).toBe("L'histoire d'un héros.");
    expect(details.status).toBe('ongoing');

    const chapters = await localEngine.getChapters(
      jsonApiSource,
      'https://api-demo.example/manga/blade_soul',
    );
    expect(chapters.map((c) => [c.title, c.url, c.publishedAt])).toEqual([
      ['Chapitre 12', 'https://api-demo.example/scan/BS12', 1_700_000_000_000],
      ['Chapitre 11', 'https://api-demo.example/scan/BS11', 1_699_900_000_000],
      ['Chapitre 10 - Spécial', 'https://api-demo.example/scan/BS10', 1_699_800_000_000],
    ]);

    const pages1 = await localEngine.getChapterPages(
      jsonApiSource,
      'https://api-demo.example/scan/BS12',
    );
    const pages2 = await localEngine.getChapterPages(
      jsonApiSource,
      'https://api-demo.example/scan/BS12',
    );
    expect(scriptFetchCount).toBe(1);
    expect(pages1).toEqual([
      { index: 0, imageUrl: 'https://cdn.api-demo.example/scans/bs12/01.webp' },
      { index: 1, imageUrl: 'https://cdn.api-demo.example/scans/bs12/02.webp' },
      { index: 2, imageUrl: 'https://cdn.api-demo.example/scans/bs12/03.webp' },
    ]);
    expect(pages2).toEqual(pages1);

    // Un 403 Cloudflare doit lever CloudflareChallengeError sans déclencher warmupUrl
    let cfWarmupCalled = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === 'https://api-demo.example/') {
          cfWarmupCalled = true;
          return new Response('ok', { status: 200 });
        }
        return new Response('<title>Just a moment...</title>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        });
      }),
    );
    await expect(localEngine.getLatest(jsonApiSource, 1)).rejects.toBeInstanceOf(
      CloudflareChallengeError,
    );
    expect(cfWarmupCalled).toBe(false);
  });

  it('bascule sur un onglet ouvert débloqué si le fetch direct subit Cloudflare', async () => {
    const resolved = resolveSourceWithTemplates(demoOriginesRaw, templateMap);
    const engine = new UniversalParserEngine();

    const directFetch = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response('<title>Just a moment...</title>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        }),
    );
    vi.stubGlobal('fetch', directFetch);

    const proxyHandler = vi.fn(async () => ({
      foundTab: true,
      ok: true,
      status: 200,
      statusText: 'OK',
      finalUrl: 'https://demo-origines.example/wp-admin/admin-ajax.php',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({
        data: {
          html: `<a class="ori-card" href="/oeuvre/sky-blade/">
            <img data-src="https://demo-origines.example/uploads/sky.jpg" />
            <span class="ori-card-title">Sky Blade</span>
          </a>`,
          more: false,
        },
      }),
    }));
    registerInProcessTabProxyHandler(proxyHandler);

    const first = await engine.getPopular(resolved, 1);
    expect(first.items).toHaveLength(1);
    expect(first.items[0]?.title).toBe('Sky Blade');
    expect(directFetch).toHaveBeenCalledTimes(1);
    expect(proxyHandler).toHaveBeenCalledTimes(1);

    // L'appel suivant doit passer directement par l'onglet ouvert sans refaire un 403 direct inutile
    const second = await engine.getPopular(resolved, 1);
    expect(second.items[0]?.title).toBe('Sky Blade');
    expect(directFetch).toHaveBeenCalledTimes(1);
    expect(proxyHandler).toHaveBeenCalledTimes(2);

    // Si l'onglet lui-même reçoit encore un challenge Cloudflare, l'erreur remonte avec reason='tab_blocked'
    registerInProcessTabProxyHandler(async () => ({
      foundTab: true,
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      headers: { 'cf-mitigated': 'challenge' },
      bodyText: '<title>Just a moment...</title>',
    }));
    await expect(engine.getPopular(resolved, 1)).rejects.toMatchObject({
      name: 'CloudflareChallengeError',
      reason: 'tab_blocked',
    });

    // Sans aucun onglet ouvert, l'erreur remonte avec reason='no_tab'
    registerInProcessTabProxyHandler(async () => ({ foundTab: false }));
    await expect(engine.getPopular(resolved, 1)).rejects.toMatchObject({
      name: 'CloudflareChallengeError',
      reason: 'no_tab',
    });
  });

  it('récupère les images de sous-domaines CDN Cloudflare via l’onglet parent ouvert et retente sur HTTP 429', async () => {
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockImplementation(() => `blob:test-image-${Math.random()}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const directFetch = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response('<title>Just a moment...</title>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        }),
    );
    vi.stubGlobal('fetch', directFetch);

    const sampleBase64 = Buffer.from('fake-webp-bytes').toString('base64');
    let attemptCount = 0;
    const proxyHandler = vi.fn(async (req) => {
      expect(req.fallbackTabOrigin).toBe('https://demo-origines.example');
      expect(req.responseMode).toBe('base64');
      attemptCount += 1;
      if (attemptCount === 2) {
        return {
          foundTab: true,
          ok: false,
          status: 429,
          statusText: 'Too Many Requests',
          headers: {} as Record<string, string>,
          bodyText: 'rate limit',
        };
      }
      return {
        foundTab: true,
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'image/webp' } as Record<string, string>,
        bodyBase64: sampleBase64,
      };
    });
    registerInProcessTabProxyHandler(proxyHandler);

    const blob1 = await fetchImageAsBlobUrl(
      'https://cdn.demo-origines.example/scans/01.webp',
      'https://demo-origines.example',
      'reader-test',
      { priority: 'high' },
    );
    const blob2 = await fetchImageAsBlobUrl(
      'https://cdn.demo-origines.example/scans/02.webp',
      'https://demo-origines.example',
      'reader-test',
      { priority: 'normal' },
    );

    const httpsCalls = directFetch.mock.calls.filter(([u]) => String(u).startsWith('https://'));
    expect(blob1.startsWith('blob:')).toBe(true);
    expect(blob2.startsWith('blob:')).toBe(true);
    expect(httpsCalls).toHaveLength(1);
    expect(proxyHandler).toHaveBeenCalledTimes(3);
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);
  });

  it('convertit une extension Keiyoushi Origines via convert.mjs', () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'kumoyomi-conv-'));
    try {
      const srcKtDir = join(tempDir, 'src', 'eu', 'kanade');
      mkdirSync(srcKtDir, { recursive: true });
      writeFileSync(
        join(tempDir, 'build.gradle.kts'),
        `keiyoushi {
          name = "Demo Origines"
          theme = "origines"
          source {
            lang = "fr"
            baseUrl = "https://demo-origines.example"
          }
        }`,
      );
      writeFileSync(
        join(srcKtDir, 'DemoOrigines.kt'),
        `class DemoOrigines : Origines() { override val mangaPath = "oeuvre" }`,
      );

      const res = convertKeiyoushiDirectory(tempDir);
      expect(res.ok).toBe(true);
      expect(res.config).toEqual({
        id: 'demo-origines-fr',
        name: 'Demo Origines',
        lang: 'fr',
        extends: 'origines',
        baseUrl: 'https://demo-origines.example',
        vars: { mangaPath: 'oeuvre' },
      });
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('réutilise rawJson entre getMangaDetails et getChapters, persiste tabProxy et absorbe un flicker Cloudflare', async () => {
    const jsonSource = validateRawSourceConfig({
      id: 'demo-json-api',
      name: 'Demo JSON',
      lang: 'fr',
      baseUrl: 'https://demo-json.example',
      mangaDetails: {
        request: {
          method: 'GET',
          url: '/api/v1/manga',
          queryParams: { manga: '{{mangaSlug}}' },
          responseType: 'json',
        },
        fields: {
          title: { jsonPath: 'info.title' },
          author: { jsonPath: 'info.author' },
        },
      },
      chapters: {
        request: {
          method: 'GET',
          url: '/api/v1/manga',
          queryParams: { manga: '{{mangaSlug}}' },
          responseType: 'json',
        },
        itemsPath: 'chapters',
        fields: {
          title: { jsonPath: 'title' },
          url: { jsonTemplate: '/scan/{{id}}', absoluteUrl: true },
          chapterNumber: { jsonPath: 'num' },
        },
      },
      pages: {
        request: {
          method: 'GET',
          url: '/api/v1/chapter',
          queryParams: { chapter: '{{chapterSlug}}' },
          responseType: 'json',
        },
        itemsPath: 'pages',
        imageUrl: { jsonPath: 'url' },
      },
    });
    const resolved = resolveSourceWithTemplates(jsonSource, templateMap);
    const engine = new UniversalParserEngine();

    const directFetch = vi.fn(
      async () =>
        new Response('<title>Just a moment...</title>', {
          status: 403,
          headers: { 'cf-mitigated': 'challenge' },
        }),
    );
    vi.stubGlobal('fetch', directFetch);

    let proxyAttempts = 0;
    const proxyHandler = vi.fn(async () => {
      proxyAttempts += 1;
      if (proxyAttempts === 1) {
        return {
          foundTab: true,
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          headers: { 'cf-mitigated': 'challenge' } as Record<string, string>,
          bodyText: '<title>Just a moment...</title>',
        };
      }
      return {
        foundTab: true,
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' } as Record<string, string>,
        bodyText: JSON.stringify({
          info: { title: 'Test JSON Manga', author: 'Auteur Test' },
          chapters: [{ id: 'ch-10', title: 'Chapitre 10', num: 10 }],
        }),
      };
    });
    registerInProcessTabProxyHandler(proxyHandler);

    const details = await engine.getMangaDetails(
      resolved,
      'https://demo-json.example/manga/test-slug',
    );
    expect(details.title).toBe('Test JSON Manga');
    expect(details.rawJson).toBeDefined();
    expect(directFetch).toHaveBeenCalledTimes(1);
    expect(proxyHandler).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem('kumoyomi:tab_proxied_domains_v2')).toContain('demo-json.example');

    const chapters = await engine.getChapters(
      resolved,
      details.url,
      details.rawHtml,
      details.rawJson,
    );
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.url).toBe('https://demo-json.example/scan/ch-10');
    // Aucune requête réseau supplémentaire pour les chapitres
    expect(directFetch).toHaveBeenCalledTimes(1);
    expect(proxyHandler).toHaveBeenCalledTimes(2);

    clearTabProxyCache();
    expect(sessionStorage.getItem('kumoyomi:tab_proxied_domains')).toBeNull();
  });

  it('lit une planche hors-ligne depuis IndexedDB sans requête réseau et formate les tailles', async () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');

    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:offline-cached-page');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const blob = new Blob(['cached-bytes'], { type: 'image/webp' });
    const getSpy = vi.spyOn(db.chapterPageBlobs, 'get').mockResolvedValue({
      id: 'ch-offline:2',
      chapterId: 'ch-offline',
      pageIndex: 2,
      imageUrl: 'https://cdn.example.invalid/ch/03.webp',
      mimeType: 'image/webp',
      blob,
    });

    const url = await fetchImageAsBlobUrl(
      'https://cdn.example.invalid/ch/03.webp',
      'https://example.invalid',
      'reader-offline-test',
      { offlineChapterId: 'ch-offline', pageIndex: 2 },
    );

    expect(url).toBe('blob:offline-cached-page');
    expect(getSpy).toHaveBeenCalledWith('ch-offline:2');
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    revokeScopeBlobUrls('reader-offline-test');
  });

  it('couvre toutes les clés i18n dans les 4 langues (en, fr, es, zh) avec interpolation', () => {
    const keys = Object.keys(en) as TranslationKey[];
    expect(LOCALE_OPTIONS.map((o) => o.value)).toEqual(['en', 'fr', 'es', 'zh']);
    for (const dict of [en, fr, es, zh]) {
      for (const k of keys) {
        expect(typeof dict[k]).toBe('string');
        expect(dict[k].trim().length).toBeGreaterThan(0);
      }
    }
    expect(translate('en', 'library.subtitle', { count: 4 })).toContain('4');
    expect(translate('zh', 'library.subtitle', { count: 4 })).toContain('4');
    expect(translate('es', 'library.subtitle', { count: 4 })).toContain('4');
  });

  it('extrait le JSON embarqué dans <script> (__NEXT_DATA__ & ts_reader.run) avec réutilisation details/chapters', async () => {
    const scriptSourceRaw = validateRawSourceConfig({
      id: 'script-hydration-demo',
      name: 'Script Hydration Demo',
      lang: 'en',
      baseUrl: 'https://hydration-demo.example',
      popular: {
        request: {
          method: 'GET',
          url: '/catalogue?page={{page}}',
          responseType: 'json',
          scriptJson: { selector: 'script#__NEXT_DATA__' },
        },
        itemsPath: 'props.pageProps.items',
        fields: {
          title: { jsonPath: 'name' },
          url: { jsonPath: 'slug', prefix: '/series/', absoluteUrl: true },
          cover: { jsonPath: 'cover', absoluteUrl: true },
        },
      },
      mangaDetails: {
        request: {
          method: 'GET',
          url: '{{mangaUrl}}',
          responseType: 'json',
          scriptJson: { selector: 'script#__NEXT_DATA__' },
        },
        fields: {
          title: { jsonPath: 'props.pageProps.series.title' },
          author: { jsonPath: 'props.pageProps.series.author' },
          status: { jsonPath: 'props.pageProps.series.status' },
          genres: { jsonPath: 'props.pageProps.series.genres', joinAll: ', ' },
        },
      },
      chapters: {
        request: {
          method: 'GET',
          url: '{{mangaUrl}}',
          responseType: 'json',
          scriptJson: { selector: 'script#__NEXT_DATA__' },
        },
        itemsPath: 'props.pageProps.series.chapters',
        fields: {
          title: { jsonPath: 'title' },
          url: { jsonPath: 'path', absoluteUrl: true },
          chapterNumber: { jsonPath: 'number' },
        },
      },
      pages: {
        request: {
          method: 'GET',
          url: '{{chapterUrl}}',
          responseType: 'json',
          scriptJson: { regex: 'ts_reader\\.run\\((\\{[\\s\\S]*?\\})\\)\\s*;?' },
        },
        itemsPath: 'sources.0.images',
        imageUrl: { jsonPath: '' },
      },
    });
    const resolved = resolveSourceWithTemplates(scriptSourceRaw, templateMap);
    const engine = new UniversalParserEngine();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://hydration-demo.example/catalogue?page=1') {
        const nextPayload = {
          props: { pageProps: { items: [{ name: 'Cloud Reader', slug: 'cloud-reader', cover: '/c.jpg' }] } },
        };
        return new Response(
          `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextPayload)}</script></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (url === 'https://hydration-demo.example/series/cloud-reader') {
        const detailPayload = {
          props: {
            pageProps: {
              series: {
                title: 'Cloud Reader',
                author: 'Sora K.',
                status: 'ongoing',
                genres: ['Action', 'Sci-Fi'],
                chapters: [{ title: 'Chapter 1', path: '/read/ch-1', number: 1 }],
              },
            },
          },
        };
        return new Response(
          `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(detailPayload)}</script></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      if (url === 'https://hydration-demo.example/read/ch-1') {
        const tsReader = { sources: [{ source: 'CDN1', images: ['https://cdn.example/1.webp', 'https://cdn.example/2.webp'] }] };
        return new Response(
          `<html><body><script>var ignored = 1;</script><script>ts_reader.run(${JSON.stringify(tsReader)});</script></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const cat = await engine.getPopular(resolved, 1);
    expect(cat.items).toHaveLength(1);
    expect(cat.items[0]?.url).toBe('https://hydration-demo.example/series/cloud-reader');

    const details = await engine.getMangaDetails(resolved, cat.items[0]!.url);
    expect(details.title).toBe('Cloud Reader');
    expect(details.genres).toEqual(['Action', 'Sci-Fi']);

    const chapters = await engine.getChapters(
      resolved,
      details.url,
      details.rawHtml,
      details.rawJson,
    );
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.chapterNumber).toBe(1);
    // Details and chapters share one HTTP fetch
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const pages = await engine.getChapterPages(resolved, chapters[0]!.url);
    expect(pages).toHaveLength(2);
    expect(pages[1]?.imageUrl).toBe('https://cdn.example/2.webp');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('notifie le déblocage Cloudflare aux bannières et stabilise les réessais post-popup', async () => {
    const unlockedSpy = vi.fn();
    const unsub = onCloudflareDomainUnlocked('https://cf-site.example', unlockedSpy);
    notifyCloudflareDomainUnlocked('https://cdn.cf-site.example/page1.jpg');
    expect(unlockedSpy).toHaveBeenCalledTimes(1);
    expect(getLastCloudflareUnlockTime('https://cf-site.example')).toBeGreaterThan(0);
    unsub();

    const g = globalThis as { browser?: unknown };
    const prevBrowser = g.browser;
    g.browser = { runtime: { id: 'kumoyomi-test' } };
    vi.spyOn(db.settings, 'get').mockResolvedValue(DEFAULT_APP_SETTINGS);
    const popupSpy = vi
      .spyOn(cfPopup, 'openCloudflareVerificationPopup')
      .mockResolvedValue({ unlocked: true, mode: 'pinned_tab' });

    let attempts = 0;
    try {
      const res = await runWithAutoCloudflarePopup(async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new CloudflareChallengeError({
            sourceId: 'cf-src',
            sourceName: 'CF Site',
            url: 'https://cf-site.example',
            status: 403,
            reason: 'no_tab',
          });
        }
        if (attempts === 2) {
          throw new Error('Transient docked tab settle error');
        }
        return 'unlocked-ok';
      });
      expect(res).toBe('unlocked-ok');
      expect(attempts).toBe(3);
      expect(popupSpy).toHaveBeenCalledTimes(1);
    } finally {
      g.browser = prevBrowser;
    }
  });

  it('alterne les domaines lors de checkLibraryUpdates et court-circuite une source bloquée Cloudflare', async () => {
    const srcA = {
      id: 'src-a',
      repoId: 'r1',
      name: 'Source A',
      lang: 'en',
      baseUrl: 'https://a.example',
      enabled: true,
      rawConfig: demoOriginesRaw,
      resolvedConfig: resolveSourceWithTemplates(
        { ...demoOriginesRaw, id: 'src-a', baseUrl: 'https://a.example' },
        templateMap,
      ),
      updatedAt: 1,
    };
    const srcB = {
      ...srcA,
      id: 'src-b',
      name: 'Source B',
      baseUrl: 'https://b.example',
      resolvedConfig: resolveSourceWithTemplates(
        { ...demoOriginesRaw, id: 'src-b', baseUrl: 'https://b.example' },
        templateMap,
      ),
    };

    const favorites = [
      { id: 'm1', title: 'A1', favorite: true, preferredSourceId: 'src-a' },
      { id: 'm2', title: 'A2', favorite: true, preferredSourceId: 'src-a' },
      { id: 'm3', title: 'B1', favorite: true, preferredSourceId: 'src-b' },
    ];
    vi.spyOn(db.mangas, 'filter').mockReturnValue({
      toArray: async () => favorites,
    } as never);
    vi.spyOn(db.sources, 'toArray').mockResolvedValue([srcA, srcB] as never);
    vi.spyOn(db.mangaSources, 'where').mockImplementation(
      () =>
        ({
          equals: (mangaId: string) => ({
            toArray: async () => [
              {
                id: `ms-${mangaId}`,
                mangaId,
                sourceId: mangaId === 'm3' ? 'src-b' : 'src-a',
                sourceMangaUrl:
                  mangaId === 'm3'
                    ? 'https://b.example/m/b1'
                    : `https://a.example/m/${mangaId}`,
              },
            ],
          }),
        }) as never,
    );
    vi.spyOn(db.settings, 'get').mockResolvedValue(DEFAULT_APP_SETTINGS);
    vi.spyOn(db.settings, 'put').mockResolvedValue('default' as never);
    vi.spyOn(db.chapters, 'filter').mockReturnValue({ count: async () => 0 } as never);
    vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      const cb = args[args.length - 1] as () => Promise<unknown>;
      return cb();
    }) as never);
    vi.spyOn(db.mangas, 'get').mockResolvedValue(undefined);
    vi.spyOn(db.chapters, 'where').mockImplementation(
      () =>
        ({
          equals: () => ({ toArray: async () => [], delete: async () => 0 }),
        }) as never,
    );
    vi.spyOn(db.chapters, 'bulkPut').mockResolvedValue(undefined as never);

    const calledUrls: string[] = [];
    vi.spyOn(parserEngine, 'getChapters').mockImplementation(async (cfg, url) => {
      calledUrls.push(`${cfg.id}:${url}`);
      if (cfg.id === 'src-a') {
        throw new CloudflareChallengeError({
          sourceId: 'src-a',
          sourceName: 'Source A',
          url: 'https://a.example',
          requestUrl: url,
          status: 403,
        });
      }
      return [{ title: 'Chapter 1', url: `${url}/ch1`, chapterNumber: 1 }];
    });

    const summary = await checkLibraryUpdates(undefined, { minHostIntervalMs: 0 });
    expect(summary.checkedMangas).toBe(3);
    // Source A was queried ONCE and short-circuited on its second title; Source B still succeeded
    expect(calledUrls).toEqual(['src-a:https://a.example/m/m1', 'src-b:https://b.example/m/b1']);
    expect(summary.errors).toHaveLength(2);
    expect(summary.errors[0]?.isCloudflare).toBe(true);
    expect(summary.errors[1]?.isCloudflare).toBe(true);
  });

  it('supprime le cache hors-ligne via removeSource et gère les catégories personnalisées', async () => {
    vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      const cb = args[args.length - 1] as () => Promise<unknown>;
      return cb();
    }) as never);
    vi.spyOn(db.sources, 'get').mockResolvedValue({
      id: 'manual-1',
      repoId: 'local_manual',
      name: 'Manual',
      lang: 'en',
      baseUrl: 'https://manual.example',
      enabled: true,
      rawConfig: demoOriginesRaw,
      resolvedConfig: resolveSourceWithTemplates(demoOriginesRaw, templateMap),
      updatedAt: 1,
    });
    const sourceDeleteSpy = vi.spyOn(db.sources, 'delete').mockResolvedValue(undefined);
    const offlineDeleteSpy = vi.spyOn(db.offlineChapters, 'delete').mockResolvedValue(undefined);
    const blobDeleteSpy = vi.fn().mockResolvedValue(1);
    vi.spyOn(db.offlineChapters, 'where').mockImplementation(
      () =>
        ({
          equals: () => ({ primaryKeys: async () => ['ch-101'] }),
        }) as never,
    );
    vi.spyOn(db.chapterPageBlobs, 'where').mockImplementation(
      () =>
        ({
          equals: () => ({ delete: blobDeleteSpy }),
        }) as never,
    );
    vi.spyOn(db.sources, 'where').mockImplementation(
      () => ({ equals: () => ({ count: async () => 0 }) }) as never,
    );
    vi.spyOn(db.templates, 'where').mockImplementation(
      () => ({ equals: () => ({ count: async () => 0 }) }) as never,
    );
    const repoDeleteSpy = vi.spyOn(db.repositories, 'delete').mockResolvedValue(undefined);
    vi.spyOn(db.sources, 'toArray').mockResolvedValue([]);

    await removeSource('manual-1');
    expect(sourceDeleteSpy).toHaveBeenCalledWith('manual-1');
    expect(blobDeleteSpy).toHaveBeenCalledTimes(1);
    expect(offlineDeleteSpy).toHaveBeenCalledWith('ch-101');
    expect(repoDeleteSpy).toHaveBeenCalledWith('local_manual');

    vi.spyOn(db.settings, 'get').mockResolvedValue({ ...DEFAULT_APP_SETTINGS, customCategories: [] });
    const putSettingsSpy = vi.spyOn(db.settings, 'put').mockResolvedValue('default' as never);
    const mangaUpdateSpy = vi.spyOn(db.mangas, 'update').mockResolvedValue(1);

    const cats = await addCustomCategory('  Action  ');
    expect(cats).toEqual(['Action']);
    expect(putSettingsSpy).toHaveBeenCalled();

    await setMangaCategories('m1', ['Action', 'action', 'Favorites', '']);
    expect(mangaUpdateSpy).toHaveBeenCalledWith(
      'm1',
      expect.objectContaining({ categories: ['Action', 'Favorites'] }),
    );
  });
});

describe('Keiyoushi / Mihon FR Importer & Compiler', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('recognizes Keiyoushi GitHub URLs while leaving standard KumoYomi JSON URLs untouched', () => {
    const repo = parseKeiyoushiRepoUrl('https://github.com/keiyoushi/extensions-source');
    expect(repo).not.toBeNull();
    expect(repo?.owner).toBe('keiyoushi');
    expect(repo?.repo).toBe('extensions-source');
    expect(repo?.langPath).toBe('src/fr');

    const branchRepo = parseKeiyoushiRepoUrl(
      'https://github.com/keiyoushi/extensions-source/tree/dev/src/fr',
    );
    expect(branchRepo?.branch).toBe('dev');
    expect(branchRepo?.langPath).toBe('src/fr');

    expect(parseKeiyoushiRepoUrl('https://github.com/user/my-kumoyomi-repo')).toBeNull();
    expect(
      parseKeiyoushiRepoUrl('https://github.com/keiyoushi/custom/blob/main/index.json'),
    ).toBeNull();
  });

  it('parses modern keiyoushi {} DSL and legacy build.gradle formats including NSFW and multi-source blocks', () => {
    const modernDsl = `
      plugins { alias(kei.plugins.extension) }
      keiyoushi {
        name = "Demo Manga"
        theme = "mangathemesia"
        contentWarning = ContentWarning.NSFW
        source {
          lang = "en"
          baseUrl = "https://en.demo-site.example"
        }
        source {
          lang = "fr"
          baseUrl = "https://fr.demo-site.example/"
        }
      }
    `;
    const metaModern = parseKeiyoushiGradleBuild(modernDsl, 'demomanga', 'fr');
    expect(metaModern).toEqual({
      slug: 'demomanga',
      id: 'demo-manga-fr',
      name: 'Demo Manga',
      lang: 'fr',
      baseUrl: 'https://fr.demo-site.example',
      nsfw: true,
      theme: 'mangathemesia',
    });

    const legacyGradle = `
      extName = 'Origines Demo'
      themePkg = 'origines'
      baseUrl = 'https://origines-demo.example'
      extLang = 'fr'
    `;
    const metaLegacy = parseKeiyoushiGradleBuild(legacyGradle, 'originesdemo', 'fr');
    expect(metaLegacy).toEqual({
      slug: 'originesdemo',
      id: 'origines-demo-fr',
      name: 'Origines Demo',
      lang: 'fr',
      baseUrl: 'https://origines-demo.example',
      theme: 'origines',
    });
  });

  it('validates all 7 built-in generic Keiyoushi multisrc templates and resolves theme overrides', () => {
    const tplMap = new Map<string, SourceTemplateConfig>();
    for (const [id, rawTpl] of Object.entries(BUILT_IN_KEIYOUSHI_TEMPLATES)) {
      const validated = validateTemplateConfig(rawTpl);
      tplMap.set(id, validated);
    }

    const madaraRaw = buildThemeSourceConfig(
      {
        slug: 'demo-madara',
        id: 'demo-madara-fr',
        name: 'Demo Madara',
        lang: 'fr',
        baseUrl: 'https://madara-demo.example',
        theme: 'madara',
      },
      'madara',
      `
        class DemoMadara : MadaraNoAjax() {
          override val mangaSubString = "webtoon"
          override fun archiveSelector() = ".mo2-archive-card"
        }
      `,
    );
    const madaraResolved = resolveSourceWithTemplates(madaraRaw, tplMap);
    expect(madaraResolved.vars?.mangaSubString).toBe('webtoon');
    expect(madaraResolved.popular?.itemSelector).toBe('.mo2-archive-card');
    expect(madaraResolved.chapters.request).toBeUndefined();
    expect(madaraResolved.chapters.fallbackInline).toBe(true);

    for (const themeId of [
      'origines',
      'mangathemesia',
      'pizzareader',
      'fuzzydoodle',
      'mmrcms',
      'scanreader',
    ]) {
      const raw = buildThemeSourceConfig(
        {
          slug: `demo-${themeId}`,
          id: `demo-${themeId}-fr`,
          name: `Demo ${themeId}`,
          lang: 'fr',
          baseUrl: `https://${themeId}-demo.example`,
          theme: themeId,
        },
        themeId,
        themeId === 'fuzzydoodle' ? 'override val latestFromHomePage = true' : '',
      );
      const resolved = resolveSourceWithTemplates(raw, tplMap);
      expect(resolved.extends).toBe(themeId);
      if (themeId === 'fuzzydoodle') {
        expect(resolved.latest?.request.url).toBe('{{baseUrl}}/?page={{page}}');
      }
    }
  });

  it('compiles French custom recipes cleanly and honestly flags Canvas/Turnstile/NextJS sources', () => {
    const tplMap = new Map<string, SourceTemplateConfig>(
      Object.entries(BUILT_IN_KEIYOUSHI_TEMPLATES),
    );
    const punkRes = compileFrenchKotlinSource(
      {
        slug: 'punkrecords',
        id: 'punk-demo-fr',
        name: 'Punk Demo',
        lang: 'fr',
        baseUrl: 'https://punk-demo.example',
      },
      '',
    );
    expect(punkRes.compatible).toBe(true);
    expect(punkRes.reason).toBe('supported_recipe');
    const resolvedPunk = resolveSourceWithTemplates(punkRes.config!, tplMap);
    expect(resolvedPunk.pages.request.url).toContain('{{chapterParentSlug}}');

    for (const slug of Object.keys(FRENCH_CUSTOM_RECIPES)) {
      const customRes = compileFrenchKotlinSource(
        {
          slug,
          id: `${slug}-fr`,
          name: `Test ${slug}`,
          lang: 'fr',
          baseUrl: `https://${slug}.example`,
        },
        '',
      );
      expect(customRes.compatible).toBe(true);
      const resolved = resolveSourceWithTemplates(customRes.config!, tplMap);
      expect(resolved.id).toBe(`${slug}-fr`);
    }

    const canvasRes = compileFrenchKotlinSource(
      {
        slug: 'canvas-demo',
        id: 'canvas-demo-fr',
        name: 'Canvas Demo',
        lang: 'fr',
        baseUrl: 'https://canvas-demo.example',
      },
      'class Demo { fun descramble(bmp: Bitmap) { val c = Canvas(bmp) } }',
    );
    expect(canvasRes.compatible).toBe(false);
    expect(canvasRes.reason).toBe('incompatible_canvas');

    const turnstileRes = compileFrenchKotlinSource(
      {
        slug: 'cf-demo',
        id: 'cf-demo-fr',
        name: 'Turnstile Demo',
        lang: 'fr',
        baseUrl: 'https://cf-demo.example',
      },
      'if (doc.selectFirst(".cf-turnstile") != null) throw Exception("turnstile")',
    );
    expect(turnstileRes.compatible).toBe(false);
    expect(turnstileRes.reason).toBe('incompatible_turnstile');

    const nextRes = compileFrenchKotlinSource(
      {
        slug: 'next-demo',
        id: 'next-demo-fr',
        name: 'NextJS Demo',
        lang: 'fr',
        baseUrl: 'https://next-demo.example',
      },
      'client.get(url, Fetch.XHR).extractNextJs<ReaderDto>()',
    );
    expect(nextRes.compatible).toBe(false);
    expect(nextRes.reason).toBe('incompatible_nextjs_rsc');
  });

  it('executes ScanReader extractVarsFromDetails + base64Reverse and MangaThemesia ts_reader JSON parsing', async () => {
    const tplMap = new Map<string, SourceTemplateConfig>(
      Object.entries(BUILT_IN_KEIYOUSHI_TEMPLATES),
    );
    const scanReader = resolveSourceWithTemplates(
      {
        id: 'sr-demo-fr',
        name: 'ScanReader Demo',
        lang: 'fr',
        extends: 'scanreader',
        baseUrl: 'https://sr-demo.example',
      },
      tplMap,
    );

    const reversed1 = Buffer.from('https://sr-demo.example/p/1.webp'.split('').reverse().join('')).toString('base64');
    const reversed2 = Buffer.from('https://sr-demo.example/p/2.webp'.split('').reverse().join('')).toString('base64');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://sr-demo.example/mangas/test-title/') {
        return new Response(
          `<html><body>
            <h1 class="manga-title">Test Title</h1>
            <div id="secure-chapters-container" data-manga-id="42" data-nonce="abc999"></div>
          </body></html>`,
          { status: 200 },
        );
      }
      if (url === 'https://sr-demo.example/wp-admin/admin-ajax.php' && init?.method === 'POST') {
        expect(String(init.body)).toContain('manga_id=42');
        expect(String(init.body)).toContain('nonce=abc999');
        return new Response(
          JSON.stringify({
            data: `<div><a href="https://sr-demo.example/chapitre/10">Chapitre 10</a></div>`,
          }),
          { status: 200 },
        );
      }
      if (url === 'https://sr-demo.example/chapitre/10') {
        return new Response(
          `<html><script>const imgs = ["${reversed1}", "${reversed2}"];</script></html>`,
          { status: 200 },
        );
      }
      if (url === 'https://mt-demo.example/ch-1') {
        return new Response(
          `<html><script>ts_reader.run({"sources":[{"images":["https://mt-demo.example/1.jpg","https://mt-demo.example/2.jpg"]}]});</script></html>`,
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const chapters = await parserEngine.getChapters(
      scanReader,
      'https://sr-demo.example/mangas/test-title/',
    );
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.url).toBe('https://sr-demo.example/chapitre/10');

    const pages = await parserEngine.getChapterPages(
      scanReader,
      'https://sr-demo.example/chapitre/10',
    );
    expect(pages.map((p) => p.imageUrl)).toEqual([
      'https://sr-demo.example/p/1.webp',
      'https://sr-demo.example/p/2.webp',
    ]);

    const mtSource = resolveSourceWithTemplates(
      {
        id: 'mt-demo-fr',
        name: 'MT Demo',
        lang: 'fr',
        extends: 'mangathemesia',
        baseUrl: 'https://mt-demo.example',
      },
      tplMap,
    );
    const mtPages = await parserEngine.getChapterPages(
      mtSource,
      'https://mt-demo.example/ch-1',
    );
    expect(mtPages.map((p) => p.imageUrl)).toEqual([
      'https://mt-demo.example/1.jpg',
      'https://mt-demo.example/2.jpg',
    ]);
  });

  it('converts modern keiyoushi {} extension directory via CLI converter', () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'kei-conv-'));
    try {
      const extDir = join(tmpDir, 'demopizza');
      mkdirSync(join(extDir, 'src'), { recursive: true });
      writeFileSync(
        join(extDir, 'build.gradle.kts'),
        `
        keiyoushi {
          name = "Pizza Demo"
          theme = "pizzareader"
          source {
            lang = "fr"
            baseUrl = "https://pizza-demo.example"
          }
        }
        `,
        'utf8',
      );
      writeFileSync(
        join(extDir, 'src', 'PizzaDemo.kt'),
        `class PizzaDemo : PizzaReader() { override val apiPath = "/v2" }`,
        'utf8',
      );
      const res = convertKeiyoushiDirectory(extDir);
      expect(res.ok).toBe(true);
      expect(res.config?.extends).toBe('pizzareader');
      expect(res.config?.baseUrl).toBe('https://pizza-demo.example');
      expect(res.config?.vars?.apiPath).toBe('/v2');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports iken multisrc theme with apiUrl derivation and chapterQueryId pages', async () => {
    const rawCfg = buildThemeSourceConfig(
      {
        slug: 'vortexdemo',
        id: 'vortex-demo-en',
        name: 'Vortex Demo',
        lang: 'en',
        baseUrl: 'https://vortex-demo.example',
        theme: 'iken',
      },
      'iken',
      `class VortexDemo : Iken("Vortex Demo", "en", "https://vortex-demo.example", "https://api.vortex-demo.example")`,
    );
    const tplMap = new Map(Object.entries(BUILT_IN_KEIYOUSHI_TEMPLATES));
    const resolved = resolveSourceWithTemplates(rawCfg, tplMap);
    expect(resolved.vars?.apiUrl).toBe('https://api.vortex-demo.example');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://api.vortex-demo.example/api/post?postSlug=solo-demo') {
        return new Response(
          JSON.stringify({
            post: {
              postTitle: 'Solo Demo',
              featuredImage: 'https://cdn.vortex-demo.example/cover.webp',
              chapters: [
                { id: 901, slug: 'chapter-1', number: '1', title: 'Awaken', createdAt: '2026-10-01' },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (url === 'https://api.vortex-demo.example/api/chapter?chapterId=901') {
        return new Response(
          JSON.stringify({
            chapter: {
              images: [
                { url: 'https://cdn.vortex-demo.example/p1.webp' },
                { url: 'https://cdn.vortex-demo.example/p2.webp' },
              ],
            },
          }),
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const chapters = await parserEngine.getChapters(
      resolved,
      'https://vortex-demo.example/series/solo-demo',
    );
    expect(chapters).toHaveLength(1);
    expect(chapters[0]?.url).toBe('https://vortex-demo.example/series/solo-demo/chapter-1?id=901');

    const pages = await parserEngine.getChapterPages(
      resolved,
      chapters[0]!.url,
    );
    expect(pages.map((p) => p.imageUrl)).toEqual([
      'https://cdn.vortex-demo.example/p1.webp',
      'https://cdn.vortex-demo.example/p2.webp',
    ]);
  });

  it('supports objectEntriesKeyField, findEntry+parseJsonArrayField, followPageLinks, and nextjs-flight recipes', async () => {
    const tplMap = new Map(Object.entries(BUILT_IN_KEIYOUSHI_TEMPLATES));

    const bigsolo = resolveSourceWithTemplates(
      FRENCH_CUSTOM_RECIPES.bigsolo!(
        { slug: 'bigsolo', id: 'bigsolo-fr', name: 'BigSolo', lang: 'fr', baseUrl: 'https://bs-demo.example' },
        '',
      ),
      tplMap,
    );
    const blossom = resolveSourceWithTemplates(
      FRENCH_CUSTOM_RECIPES.blossomscans!(
        { slug: 'blossomscans', id: 'blossomscans-fr', name: 'Blossom Scans', lang: 'fr', baseUrl: 'https://blossom-demo.example' },
        '',
      ),
      tplMap,
    );
    const lelscan = resolveSourceWithTemplates(
      FRENCH_CUSTOM_RECIPES.lelscan!(
        { slug: 'lelscan', id: 'lelscan-fr', name: 'Lelscan', lang: 'fr', baseUrl: 'https://lel-demo.example' },
        '',
      ),
      tplMap,
    );
    const rimu = resolveSourceWithTemplates(
      FRENCH_CUSTOM_RECIPES.rimuscans!(
        { slug: 'rimuscans', id: 'rimuscans-fr', name: 'Rimu Scans', lang: 'fr', baseUrl: 'https://rimu-demo.example' },
        '',
      ),
      tplMap,
    );
    const aniverse = resolveSourceWithTemplates(
      FRENCH_CUSTOM_RECIPES.aniverse!(
        { slug: 'aniverse', id: 'aniverse-fr', name: 'Aniverse', lang: 'fr', baseUrl: 'https://ani-demo.example' },
        '',
      ),
      tplMap,
    );

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://bs-demo.example/data/series/one-demo') {
        return new Response(
          JSON.stringify({
            title: 'One Demo',
            chapters: {
              '10': { title: 'Dix', timestamp: 1700000000 },
              '11': { title: 'Onze', timestamp: 1700001000 },
            },
          }),
          { status: 200 },
        );
      }
      if (url === 'https://bs-demo.example/data/series/one-demo/11') {
        return new Response(
          JSON.stringify({ images: ['https://bs-demo.example/11/01.jpg'] }),
          { status: 200 },
        );
      }
      if (url === 'https://blossom-demo.example/api/series/flower-demo') {
        return new Response(
          JSON.stringify({
            title: 'Flower Demo',
            chapters: [
              {
                chapterId: 'ch-abc',
                number: '5',
                title: 'Bloom',
                pages: JSON.stringify([
                  'https://cdn.blossom-demo.example/5/1.webp',
                  'https://cdn.blossom-demo.example/5/2.webp',
                ]),
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://lel-demo.example/scan-demo/100/1') {
        return new Response(
          `<html>
            <div id="navigation">
              <select></select>
              <select></select>
              <select>
                <option value="/scan-demo/100/1">1</option>
                <option value="/scan-demo/100/2">2</option>
              </select>
            </div>
            <div id="image"><img src="/imgs/p1.png" /></div>
          </html>`,
          { status: 200 },
        );
      }
      if (url === 'https://lel-demo.example/scan-demo/100/2') {
        return new Response(
          `<html><div id="image"><img src="/imgs/p2.png" /></div></html>`,
          { status: 200 },
        );
      }
      if (url === 'https://rimu-demo.example/manga/slime-demo') {
        const flightPayload = JSON.stringify([
          '0',
          {
            initialChapters: [
              { number: 12, title: 'Tempest', type: 'chapter', images: [{ url: '/p/1.jpg' }], releaseDate: '2026-10-10' },
            ],
          },
        ]);
        return new Response(
          `<html><script>self.__next_f.push([1,${JSON.stringify(`5:${flightPayload}\n`)}])</script></html>`,
          { status: 200 },
        );
      }
      if (url === 'https://rimu-demo.example/read/slime-demo/12') {
        const flightPayload = JSON.stringify([
          '0',
          {
            chapters: [
              { number: '12', images: [{ url: '/rimu/12/1.webp' }, { url: '/rimu/12/2.webp' }] },
            ],
          },
        ]);
        return new Response(
          `<html><script>self.__next_f.push([1,${JSON.stringify(`6:${flightPayload}\n`)}])</script></html>`,
          { status: 200 },
        );
      }
      if (url === 'https://ani-demo.example/read/hero-demo/ch99') {
        const flightPayload = JSON.stringify([
          '0',
          {
            locked: false,
            pages: [{ src: 'https://cdn.ani-demo.example/ch99/1.webp' }],
          },
        ]);
        return new Response(
          `<html><script>self.__next_f.push([1,${JSON.stringify(`9:${flightPayload}\n`)}])</script></html>`,
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // BigSolo keyed object chapters & images
    const bsChapters = await parserEngine.getChapters(bigsolo, 'https://bs-demo.example/manga/one-demo');
    expect(bsChapters.map((c) => c.title)).toEqual(['Ch. 11 – Onze', 'Ch. 10 – Dix']);
    const bsPages = await parserEngine.getChapterPages(bigsolo, bsChapters[0]!.url);
    expect(bsPages.map((p) => p.imageUrl)).toEqual(['https://bs-demo.example/11/01.jpg']);

    // BlossomScans findEntry + stringified JSON pages array
    const blPages = await parserEngine.getChapterPages(
      blossom,
      'https://blossom-demo.example/serie/flower-demo/chapitre/5?id=ch-abc',
    );
    expect(blPages.map((p) => p.imageUrl)).toEqual([
      'https://cdn.blossom-demo.example/5/1.webp',
      'https://cdn.blossom-demo.example/5/2.webp',
    ]);

    // Lelscan multi-page <option> crawling
    const lelPages = await parserEngine.getChapterPages(lelscan, 'https://lel-demo.example/scan-demo/100');
    expect(lelPages.map((p) => p.imageUrl)).toEqual([
      'https://lel-demo.example/imgs/p1.png',
      'https://lel-demo.example/imgs/p2.png',
    ]);

    // RimuScans nextjs-flight chapters & pages
    const rimuChs = await parserEngine.getChapters(rimu, 'https://rimu-demo.example/manga/slime-demo');
    expect(rimuChs).toHaveLength(1);
    expect(rimuChs[0]?.url).toBe('https://rimu-demo.example/read/slime-demo/12');
    const rimuPages = await parserEngine.getChapterPages(rimu, rimuChs[0]!.url);
    expect(rimuPages.map((p) => p.imageUrl)).toEqual([
      'https://rimu-demo.example/rimu/12/1.webp',
      'https://rimu-demo.example/rimu/12/2.webp',
    ]);

    // Aniverse nextjs-flight reader pages
    const aniPages = await parserEngine.getChapterPages(aniverse, 'https://ani-demo.example/read/hero-demo/ch99');
    expect(aniPages.map((p) => p.imageUrl)).toEqual(['https://cdn.ani-demo.example/ch99/1.webp']);

    // `:contains(...)` & `:has(...:containsOwn(...))` compat selectors in HTML catalogues/details
    const dassou = resolveSourceWithTemplates(
      FRENCH_CUSTOM_RECIPES.dassouscan!(
        { slug: 'dassouscan', id: 'dassouscan-fr', name: 'Dassou Scan', lang: 'fr', baseUrl: 'https://dassou-demo.example' },
        '',
      ),
      tplMap,
    );
    const mtDetailsSource = resolveSourceWithTemplates(
      { id: 'mt-contains-fr', name: 'MT Contains', lang: 'fr', extends: 'mangathemesia', baseUrl: 'https://mtc-demo.example' },
      tplMap,
    );
    const containsFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://dassou-demo.example/catalogue')) {
        return new Response(
          `<html>
            <article class="dsc-cat-card">
              <a class="dsc-cat-card__cover-link" href="/manga/demo-1"><img data-src="/c.jpg"/></a>
              <div class="dsc-cat-card__title"><a href="/manga/demo-1">Demo One</a></div>
            </article>
            <a class="dsc-cat__pager-btn" href="/catalogue?page=2">Suivant →</a>
          </html>`,
          { status: 200 },
        );
      }
      if (url === 'https://mtc-demo.example/manga/hero') {
        return new Response(
          `<html>
            <h1 class="entry-title">Hero Title</h1>
            <div class="fmed"><b>Author</b><span>Jane Author</span></div>
            <div class="imptdt">Status <i>Ongoing</i></div>
          </html>`,
          { status: 200 },
        );
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', containsFetch);
    const dassouPage = await parserEngine.getPopular(dassou, 1);
    expect(dassouPage.items).toHaveLength(1);
    expect(dassouPage.hasNextPage).toBe(true);
    const mtDetails = await parserEngine.getMangaDetails(mtDetailsSource, 'https://mtc-demo.example/manga/hero');
    expect(mtDetails.author).toBe('Jane Author');
    expect(mtDetails.status).toBe('ongoing');
  });

  it('supports langOverride and multi-source listOf gradle metadata in keiyoushiImporter', () => {
    const enTarget = parseKeiyoushiRepoUrl('https://github.com/keiyoushi/extensions-source', 'en');
    expect(enTarget?.langCode).toBe('en');
    expect(enTarget?.langPath).toBe('src/en');

    const explicitAll = parseKeiyoushiRepoUrl('https://github.com/keiyoushi/extensions-source/tree/main/src/all');
    expect(explicitAll?.langCode).toBe('all');

    const meta = parseKeiyoushiGradleBuild(
      `
      ext {
        extName = 'Multi Demo'
        extClass = '.MultiDemo'
        extVersionCode = 1
        isNsfw = true
      }
      baseUrl = "https://multi-demo.example"
      lang = listOf("fr", "en")
      `,
      'multidemo',
      'all',
    );
    expect(meta).not.toBeNull();
    expect(meta?.lang).toBe('fr');
    expect(meta?.nsfw).toBe(true);
    expect(meta?.baseUrl).toBe('https://multi-demo.example');
  });

  it('supports poseidonscans RSC endpoints and scanmanga LEL compressed page decoder', async () => {
    const { deflateSync } = await import('node:zlib');
    const tplMap = new Map(Object.entries(BUILT_IN_KEIYOUSHI_TEMPLATES));

    const poseidon = resolveSourceWithTemplates(
      FRENCH_CUSTOM_RECIPES.poseidonscans!(
        { slug: 'poseidonscans', id: 'poseidon-fr', name: 'Poseidon Scans', lang: 'fr', baseUrl: 'https://pos-demo.example' },
        '',
      ),
      tplMap,
    );
    const scanmanga = resolveSourceWithTemplates(
      FRENCH_CUSTOM_RECIPES.scanmanga!(
        { slug: 'scanmanga', id: 'scanmanga-fr', name: 'Scan-Manga', lang: 'fr', baseUrl: 'https://m.sm-demo.example' },
        '',
      ),
      tplMap,
    );

    const chapterId = 583837;
    const rawPayloadJson = JSON.stringify({
      dN: 'data.sm-demo.example',
      s: 'demo-series',
      v: '32209',
      c: String(chapterId),
      p: {
        '2': { f: '2_two', e: 'jpg' },
        '1': { f: '1_one', e: 'jpg' },
      },
    });
    const b64Payload = Buffer.from(rawPayloadJson, 'utf8').toString('base64');
    const reversedWithSuffix = b64Payload.split('').reverse().join('') + chapterId.toString(16);
    const compressedResp = deflateSync(Buffer.from(reversedWithSuffix, 'utf8')).toString('base64');

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://pos-demo.example/' || url === 'https://pos-demo.example') {
        return new Response(
          `18:${JSON.stringify([{ id: '1', position: 1, manga: { title: 'Pos Title', slug: 'pos-title' } }])}\n`,
          { status: 200 },
        );
      }
      if (url === 'https://pos-demo.example/serie/pos-title') {
        return new Response(
          `18:${JSON.stringify({
            manga: {
              title: 'Pos Title',
              slug: 'pos-title',
              description: 'Desc test',
              status: 'En cours',
              categories: [{ name: 'Action' }, { name: 'Magie' }],
              chapters: [{ number: 9, title: null, createdAt: '$D2026-10-24T19:59:53.926Z' }],
            },
          })}\n`,
          { status: 200 },
        );
      }
      if (url === 'https://pos-demo.example/serie/pos-title/chapter/9') {
        return new Response(
          `17:${JSON.stringify({
            currentChapter: { isPremium: false },
            initialData: { images: [{ originalUrl: '/api/chapters/pos-title/ch9/p1.webp', order: 0 }] },
          })}\n`,
          { status: 200 },
        );
      }
      if (url === 'https://m.sm-demo.example/TOP-Manga-Webtoon-47.html') {
        return new Response(
          `<html><div id="liste_series"><div class="image_listing"><a href="https://www.sm-demo.example/10834/Demo-Title.html"><img data-original="https://static.sm-demo.example/img/manga/demo.jpg" alt="Demo Title" /></a></div></div></html>`,
          { status: 200 },
        );
      }
      if (url === 'https://www.sm-demo.example/10834/Demo-Title.html') {
        return new Response(
          `<html>
            <meta itemprop="name" content="Demo Title" />
            <meta itemprop="image" content="https://static.sm-demo.example/img/manga/demo.jpg" />
            <div class="chapitre_nom"><a href="https://www.sm-demo.example/lecture-en-ligne/Demo-Chapitre-1_583837.html">Chapitre 1</a></div>
          </html>`,
          { status: 200 },
        );
      }
      if (url === 'https://www.sm-demo.example/lecture-en-ligne/Demo-Chapitre-1_583837.html') {
        return new Response(
          `<html><script>var sml='bVal';var sme='aVal';var smi='dVal';</script></html>`,
          { status: 200 },
        );
      }
      if (url === 'https://bqj.sm-demo.example/lel/583837.json') {
        return new Response(compressedResp, { status: 200 });
      }
      return new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // Verify PoseidonScans flow
    const posPop = await parserEngine.getPopular(poseidon, 1);
    expect(posPop.items[0]?.title).toBe('Pos Title');
    expect(posPop.items[0]?.coverUrl).toBe('https://pos-demo.example/api/covers/pos-title.webp');
    const posDet = await parserEngine.getMangaDetails(poseidon, 'https://pos-demo.example/serie/pos-title');
    expect(posDet.genres).toEqual(['Action', 'Magie']);
    const posChs = await parserEngine.getChapters(poseidon, 'https://pos-demo.example/serie/pos-title');
    expect(posChs[0]?.title).toBe('Chapitre 9');
    expect(posChs[0]?.publishedAt).toBeGreaterThan(0);
    const posPages = await parserEngine.getChapterPages(poseidon, posChs[0]!.url);
    expect(posPages.map((p) => p.imageUrl)).toEqual(['https://pos-demo.example/api/chapters/pos-title/ch9/p1.webp']);

    // Verify Scan-Manga flow
    const smPop = await parserEngine.getPopular(scanmanga, 1);
    expect(smPop.items[0]?.title).toBe('Demo Title');
    const smChs = await parserEngine.getChapters(scanmanga, smPop.items[0]!.url);
    expect(smChs[0]?.url).toBe('https://www.sm-demo.example/lecture-en-ligne/Demo-Chapitre-1_583837.html');
    const smPages = await parserEngine.getChapterPages(scanmanga, smChs[0]!.url);
    expect(smPages.map((p) => p.imageUrl)).toEqual([
      'https://data.sm-demo.example/demo-series/32209/583837/1_one.jpg',
      'https://data.sm-demo.example/demo-series/32209/583837/2_two.jpg',
    ]);
    expect(smPages[0]?.headers?.Referer).toBe('https://www.sm-demo.example/lecture-en-ligne/Demo-Chapitre-1_583837.html');

    // Verify blobImageLoader credentials:'omit' fallback when credentials:'include' hits CORS '*' TypeError
    const origCreateObjectUrl = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:mock-omit-url');
    try {
      const omitFetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        if (init?.credentials === 'include') {
          throw new TypeError('Failed to fetch');
        }
        return new Response(new Uint8Array([137, 80, 78, 71]), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      });
      vi.stubGlobal('fetch', omitFetchMock);
      const blobUrl = await fetchImageAsBlobUrl(
        'https://cdn-wildcard.example/page-1.jpg',
        'https://sm-demo.example/chapter-1',
        'test-omit-fallback',
      );
      expect(blobUrl).toBe('blob:mock-omit-url');
      expect(omitFetchMock).toHaveBeenCalledTimes(2);
    } finally {
      revokeScopeBlobUrls('test-omit-fallback');
      URL.createObjectURL = origCreateObjectUrl;
    }
  });
});

describe('v0.4.7 Service Worker, Flight RSC, Cloudflare, Cache LRU & Reader Spreads', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetHostSchedulerState();
  });

  it('parses HTML & entities via linkedom fallback when DOMParser is absent (Chrome MV3 SW)', () => {
    const origDOMParser = globalThis.DOMParser;
    vi.stubGlobal('DOMParser', undefined);
    try {
      const doc = parseHtmlDocument(
        '<html><body><h1 class="ori-sr-title">One &amp; Only</h1><div class="card"><a href="/manga/test"><span>Lire &#039;Test&#039;</span></a></div></body></html>',
      );
      expect(doc.querySelector('h1.ori-sr-title')?.textContent).toBe('One & Only');
      expect(doc.querySelector('.card a')?.getAttribute('href')).toBe('/manga/test');
      expect(decodeHtmlEntitiesSafe('L&#039;Instant &amp; &laquo;Test&raquo;')).toBe(
        "L'Instant & «Test»",
      );
    } finally {
      vi.stubGlobal('DOMParser', origDOMParser);
    }
  });

  it('resolves Next.js Flight $@xx, $xx, $D..., and T<hex>,... chunks cleanly', () => {
    const desc = 'Une description longue & détaillée.';
    const descByteLen = new TextEncoder().encode(desc).byteLength.toString(16);
    const stream = [
      `44:T${descByteLen},${desc}`,
      '4b:[{"id":"ch1","number":1,"title":"Pilot","updatedAt":"$D2026-12-01T12:00:00.000Z"}]',
      '1:["$","div",null,{"manga":{"title":"Demo","description":"$44","slug":"demo"},"chapters":"$@4b"}]',
    ].join('\n');
    const html = `<script>self.__next_f.push([1,${JSON.stringify(stream.slice(0, 40))}])</script><script>self.__next_f.push([1,${JSON.stringify(stream.slice(40))}])</script>`;

    const matched = extractNextJsFlightObjects(html, ['manga', 'chapters']) as Array<{
      manga: { description: string };
      chapters: Array<{ id: string; updatedAt: string }>;
    }>;
    expect(matched).toHaveLength(1);
    expect(matched[0]?.manga.description).toBe(desc);
    expect(matched[0]?.chapters).toHaveLength(1);
    expect(matched[0]?.chapters[0]?.id).toBe('ch1');
    expect(matched[0]?.chapters[0]?.updatedAt).toBe('2026-12-01T12:00:00.000Z');
  });

  it('distinguishes strict Cloudflare challenges from normal manga titles and pure HTTP 429', () => {
    expect(looksLikeCloudflareChallengeTitle('Instant Death — Chapitre 12')).toBe(false);
    expect(looksLikeCloudflareChallengeTitle('Vérification en cours — Tome 3')).toBe(false);
    expect(looksLikeCloudflareChallengeTitle('Just a moment...')).toBe(true);
    expect(looksLikeCloudflareChallengeTitle('Un instant...')).toBe(true);
    expect(looksLikeCloudflareChallengeTitle('Attention Required! | Cloudflare')).toBe(true);

    const h429 = new Headers({ 'content-type': 'text/plain', 'retry-after': '10' });
    expect(isCloudflareChallengeResponse(429, h429, 'Too Many Requests')).toBe(false);
    expect(isPureRateLimitResponse(429, h429, 'Too Many Requests')).toBe(true);

    const hCf = new Headers({ 'cf-mitigated': 'challenge' });
    expect(isCloudflareChallengeResponse(403, hCf, '')).toBe(true);
    expect(isPureRateLimitResponse(429, hCf, '')).toBe(false);
  });

  it('handles Mangas Kaï client-side filter/sort/paginate, Astral-Manga, BlossomScans, Iken & excludeIf', async () => {
    const tplMap = new Map<string, SourceTemplateConfig>(
      Object.entries(BUILT_IN_KEIYOUSHI_TEMPLATES),
    );
    const blossom = resolveSourceWithTemplates(
      compileFrenchKotlinSource(
        { slug: 'blossomscans', id: 'blossomscans-fr', name: 'Blossom', lang: 'fr', baseUrl: 'https://blossom.example', theme: 'blossomscans' },
        '',
      ).config!,
      tplMap,
    );
    expect(blossom.latest?.request.url).toContain('sort=recent');

    const mangaskai = resolveSourceWithTemplates(
      compileFrenchKotlinSource(
        { slug: 'mangasoriginesfr', id: 'mangaskai-fr', name: 'Mangas Kaï', lang: 'fr', baseUrl: 'https://kai.example' },
        '',
      ).config!,
      tplMap,
    );
    const astral = resolveSourceWithTemplates(
      compileFrenchKotlinSource(
        { slug: 'astralmanga', id: 'astral-fr', name: 'Astral', lang: 'fr', baseUrl: 'https://astral.example' },
        '',
      ).config!,
      tplMap,
    );
    const vortex = resolveSourceWithTemplates(
      buildThemeSourceConfig(
        { slug: 'vortexscans', id: 'vortex-en', name: 'Vortex', lang: 'en', baseUrl: 'https://vortex.example', theme: 'iken' },
        'iken',
        'override val chapterPagesFromHtml = true',
      ),
      tplMap,
    );
    expect(vortex.pages.itemSelector).toContain('comic-images-wrapper');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://kai.example/wp/oeuvres') {
          return new Response(
            JSON.stringify({
              s: [
                [1, 'Alpha Novel', 'alpha-novel', 'a.webp', 'a.webp', 3, [], 999, 999, 5, 0, 10, 100, ''],
                [2, 'Épée Magique', 'epee-magique', 'e.webp', 'e.webp', 0, [], 500, 900, 4.9, 0, 120, 200, 'Magic Sword'],
                [3, 'Beta Comic', 'beta-comic', 'b.webp', 'b.webp', 0, [], 800, 850, 4.5, 0, 50, 300, ''],
              ],
            }),
            { status: 200 },
          );
        }
        if (url === 'https://kai.example/wp/fiche/epee-magique') {
          return new Response(
            JSON.stringify({
              s: {
                t: 'Épée Magique',
                couv: 'cover.webp',
                auteurs: ['Auteur A'],
                artistes: ['Artiste B'],
                synopsis: 'Line1\r\nLine2',
                genres: [{ nom: 'Action', slug: 'action' }],
                autres: 'Alt1|Alt2',
                statut: 'on-going',
                chapitres: [{ nom: 'Chapitre 1', ext: '', slug: 'chapitre-1', date: 1700000000 }],
              },
            }),
            { status: 200 },
          );
        }
        if (url === 'https://astral.example/' || url === 'https://astral.example') {
          return new Response(
            '<html><body><h2>Dernières sorties</h2><div><div><a href="/manga/one"><img src="/c.webp"></a><a href="/manga/one">One</a></div></div></body></html>',
            { status: 200 },
          );
        }
        if (url === 'https://api.vortex.example/api/post?postSlug=demo') {
          return new Response(
            JSON.stringify({ post: { id: 42, postTitle: 'Demo', chapters: [] } }),
            { status: 200 },
          );
        }
        if (url.includes('https://api.vortex.example/api/chapters?postId=42')) {
          return new Response(
            JSON.stringify({
              post: {
                chapters: [
                  { id: 100, slug: 'ch-2', number: 2, title: '', createdAt: '2026-12-01T00:00:00Z', isLocked: true },
                  { id: 101, slug: 'ch-1', number: 1, title: '', createdAt: '2026-11-30T00:00:00Z', isLocked: false },
                ],
              },
            }),
            { status: 200 },
          );
        }
        return new Response('', { status: 404 });
      }),
    );

    const kaiPop = await parserEngine.getPopular(mangaskai, 1);
    expect(kaiPop.items.map((x) => x.title)).toEqual(['Beta Comic', 'Épée Magique']);
    const kaiSearch = await parserEngine.search(mangaskai, 'epee magic', 1);
    expect(kaiSearch.items.map((x) => x.title)).toEqual(['Épée Magique']);
    const kaiDet = await parserEngine.getMangaDetails(mangaskai, 'https://kai.example/manga/epee-magique/');
    expect(kaiDet.genres).toEqual(['Action']);
    const kaiChs = await parserEngine.getChapters(mangaskai, kaiDet.url, kaiDet.rawHtml, kaiDet.rawJson);
    expect(kaiChs[0]?.title).toBe('Chapitre 1');

    const astralLatest = await parserEngine.getLatest(astral, 1);
    expect(astralLatest.items).toHaveLength(1);
    expect(astralLatest.items[0]?.title).toBe('One');

    const vortexChs = await parserEngine.getChapters(vortex, 'https://vortex.example/series/demo');
    expect(vortexChs).toHaveLength(1);
    expect(vortexChs[0]?.title).toBe('Chapter 1');
  });

  it('tracks Dexie v3 LRU page cache, host cooldown/CF breaker reset, manual repo ids & smart spreads', async () => {
    const memCache = new Map<string, {
      url: string;
      chapterId?: string;
      host: string;
      referer: string;
      mimeType: string;
      sizeBytes: number;
      blob: Blob;
      cachedAt: number;
      lastAccessedAt: number;
    }>();
    vi.spyOn(db.settings, 'get').mockResolvedValue({ ...DEFAULT_APP_SETTINGS, pageCacheMaxMb: 250 });
    vi.spyOn(db.pageCacheBlobs, 'put').mockImplementation(((entry: typeof memCache extends Map<string, infer V> ? V : never) => {
      memCache.set(entry.url, entry);
      return Promise.resolve(entry.url);
    }) as never);
    vi.spyOn(db.pageCacheBlobs, 'get').mockImplementation(((key: unknown) =>
      Promise.resolve(memCache.get(String(key)))) as never);
    vi.spyOn(db.pageCacheBlobs, 'clear').mockImplementation((() => {
      memCache.clear();
      return Promise.resolve();
    }) as never);
    vi.spyOn(db.pageCacheBlobs, 'each').mockImplementation(((cb: (obj: unknown, cursor: unknown) => void) => {
      for (const row of memCache.values()) {
        cb(row, {});
      }
      return Promise.resolve();
    }) as never);

    await clearPageBlobCache();
    await putCachedPageBlob({
      url: 'https://cdn-cache.example/p1.webp',
      chapterId: 'ch-1',
      referer: 'https://cdn-cache.example/',
      blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' }),
    });
    const stats = await getPageCacheStats();
    expect(stats.count).toBe(1);
    expect(stats.totalBytes).toBe(4);
    const hit = await getCachedPageBlob('https://cdn-cache.example/p1.webp');
    expect(hit?.size).toBe(4);
    await clearPageBlobCache();
    expect((await getPageCacheStats()).count).toBe(0);

    recordHostRateLimit('https://limited.example/1.jpg', '5');
    expect(isHostInCooldownOrBlocked('https://limited.example/2.jpg')).toBe(true);
    expect(getHostCooldownStatus('https://limited.example/2.jpg').rateLimitedUntil).toBeGreaterThan(Date.now());

    recordHostCloudflareBlock('https://cf-img.example/1.jpg', 403);
    expect(isHostInCooldownOrBlocked('https://cf-img.example/2.jpg')).toBe(true);
    notifyCloudflareDomainUnlocked('https://cf-img.example/');
    expect(isHostInCooldownOrBlocked('https://cf-img.example/2.jpg')).toBe(false);

    expect(isManualLocalRepoId(LOCAL_IMPORTS_REPO_ID)).toBe(true);
    expect(isManualLocalRepoId('local_manual')).toBe(true);
    expect(isManualLocalRepoId('repo_github_abc')).toBe(false);

    const pages = [0, 1, 2, 3, 4].map((i) => ({ index: i, imageUrl: `https://p.example/${i}.jpg` }));
    const spreads = buildSmartSpreads(pages, {
      doubleOffset: true,
      autoSplitWideSpreads: true,
      pageDimensions: {
        0: { width: 800, height: 1200 },
        1: { width: 800, height: 1200 },
        2: { width: 1800, height: 1200 }, // wide landscape spread
        3: { width: 800, height: 1200 },
        4: { width: 800, height: 1200 },
      },
      isNarrowViewport: false,
    });
    expect(spreads.map((g) => g.map((p) => p.index))).toEqual([[0], [1], [2], [3, 4]]);
    const narrow = buildSmartSpreads(pages, {
      doubleOffset: true,
      autoSplitWideSpreads: true,
      pageDimensions: {},
      isNarrowViewport: true,
    });
    expect(narrow).toHaveLength(5);
  });

  it('active le défilement continu Webtoon par défaut et met à jour le hash silencieusement sans hashchange', () => {
    expect(DEFAULT_APP_SETTINGS.continuousWebtoon).toBe(true);

    const onHashChange = vi.fn();
    window.addEventListener('hashchange', onHashChange);
    try {
      replaceHashSilently({ name: 'reader', mangaId: 'm-1', chapterId: 'ch-2' });
      expect(window.location.hash).toBe('#/reader/m-1/ch-2');
      expect(onHashChange).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('hashchange', onHashChange);
    }

    const exploreHash = buildHashUrl({
      name: 'explore',
      sourceId: 'fmteam-fr',
      mode: 'latest',
      query: 'frieren',
    });
    expect(exploreHash).toBe('#/explore?source=fmteam-fr&mode=latest&q=frieren');
    expect(parseHashRoute(exploreHash)).toEqual({
      name: 'explore',
      sourceId: 'fmteam-fr',
      mode: 'latest',
      query: 'frieren',
    });
  });

  it('résout Blue Solo via API MangaDex (offset, prédicats relationships, wildcard et at-home _item)', async () => {
    const compiled = compileFrenchKotlinSource(
      {
        slug: 'bluesolo',
        id: 'blue-solo-fr',
        name: 'Blue Solo',
        lang: 'fr',
        baseUrl: 'https://bluesolo.org',
        theme: 'pizzareader',
      },
      '',
    );
    expect(compiled.compatible).toBe(true);
    expect(compiled.config?.baseUrl).toBe('https://mangadex.org');

    const resolved = resolveSourceWithTemplates(
      validateRawSourceConfig(compiled.config!),
      new Map(),
    );
    const engine = new UniversalParserEngine();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.mangadex.org/manga?')) {
        expect(url).toContain('offset=24');
        return new Response(
          JSON.stringify({
            total: 46,
            limit: 24,
            offset: 24,
            data: [
              {
                id: 'b0b721ff-c388-4486-aa0f-c2b0bb321512',
                attributes: { title: { 'ja-ro': 'Sousou no Frieren' } },
                relationships: [
                  { type: 'author', attributes: { name: 'Yamada' } },
                  { type: 'cover_art', attributes: { fileName: 'cov1.jpg' } },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.startsWith('https://api.mangadex.org/manga/b0b721ff')) {
        return new Response(
          JSON.stringify({
            data: {
              id: 'b0b721ff-c388-4486-aa0f-c2b0bb321512',
              attributes: {
                title: { 'ja-ro': 'Sousou no Frieren' },
                description: { fr: 'Voyage de Frieren' },
                status: 'ongoing',
                tags: [
                  { attributes: { name: { en: 'Adventure' } } },
                  { attributes: { name: { en: 'Fantasy' } } },
                ],
              },
              relationships: [
                { type: 'author', attributes: { name: 'Yamada Kanehito' } },
                { type: 'artist', attributes: { name: 'Abe Tsukasa' } },
                { type: 'cover_art', attributes: { fileName: 'cov1.jpg' } },
              ],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.startsWith('https://api.mangadex.org/chapter?')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'ch-uuid-143',
                attributes: {
                  chapter: '143',
                  title: null,
                  pages: 22,
                  externalUrl: null,
                  publishAt: '2025-08-22T16:02:26+00:00',
                },
              },
              {
                id: 'ch-uuid-empty',
                attributes: {
                  chapter: '142',
                  title: 'Removed',
                  pages: 0,
                  externalUrl: null,
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://api.mangadex.org/at-home/server/ch-uuid-143') {
        return new Response(
          JSON.stringify({
            baseUrl: 'https://node.mangadex.network',
            chapter: { hash: 'abc123', data: ['1-aaa.png', '2-bbb.png'] },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const cat = await engine.getPopular(resolved, 2);
    expect(cat.items).toHaveLength(1);
    expect(cat.items[0]?.title).toBe('Sousou no Frieren');
    expect(cat.items[0]?.coverUrl).toBe(
      'https://uploads.mangadex.org/covers/b0b721ff-c388-4486-aa0f-c2b0bb321512/cov1.jpg.512.jpg',
    );
    expect(cat.hasNextPage).toBe(false);

    const details = await engine.getMangaDetails(resolved, cat.items[0]!.url);
    expect(details.coverUrl).toBe(
      'https://uploads.mangadex.org/covers/b0b721ff-c388-4486-aa0f-c2b0bb321512/cov1.jpg',
    );
    expect(details.author).toBe('Yamada Kanehito');
    expect(details.artist).toBe('Abe Tsukasa');
    expect(details.genres).toEqual(['Adventure', 'Fantasy']);

    const chs = await engine.getChapters(resolved, details.url);
    expect(chs).toHaveLength(1);
    expect(chs[0]?.title).toBe('Chapitre 143');
    expect(chs[0]?.url).toBe('https://mangadex.org/chapter/ch-uuid-143');

    const pages = await engine.getChapterPages(resolved, chs[0]!.url);
    expect(pages.map((p) => p.imageUrl)).toEqual([
      'https://node.mangadex.network/data/abc123/1-aaa.png',
      'https://node.mangadex.network/data/abc123/2-bbb.png',
    ]);
  });

  it('normalise et trie les chapitres de façon déterministe même après un scan IndexedDB mélangé', async () => {
    const onePieceNums = [42, 1167, 11, 971, 1166, 1169, 1005, 144, 1168, 1149, 1148, 1198, 1199];
    const expectedDesc = [1199, 1198, 1169, 1168, 1167, 1166, 1149, 1148, 1005, 971, 144, 42, 11];
    const expectedAsc = [...expectedDesc].reverse();

    // 1) Valid descending orderIndex, scrambled by Dexie primary-key hash scan
    const descByIndex = expectedDesc.map((n, idx) => ({
      id: `ch_hash_${onePieceNums.indexOf(n)}`,
      orderIndex: idx,
      chapterNumber: n,
    }));
    const dexieScrambled = onePieceNums.map((n) => descByIndex.find((c) => c.chapterNumber === n)!);
    expect(sortChaptersDesc(dexieScrambled).map((c) => c.chapterNumber)).toEqual(expectedDesc);
    expect(sortChaptersAsc(dexieScrambled).map((c) => c.chapterNumber)).toEqual(expectedAsc);

    // 2) Jumbled upload-date orderIndex (including decimal 1167.5 and unnumbered Prologue)
    const jumbledWithDecimal = [
      { id: 'ch_1', orderIndex: 0, chapterNumber: 42 },
      { id: 'ch_2', orderIndex: 1, chapterNumber: 1167.5 },
      { id: 'ch_3', orderIndex: 2, chapterNumber: null },
      { id: 'ch_4', orderIndex: 3, chapterNumber: 1167 },
      { id: 'ch_5', orderIndex: 4, chapterNumber: 1199 },
      { id: 'ch_6', orderIndex: 5, chapterNumber: 11 },
    ];
    expect(sortChaptersDesc(jumbledWithDecimal).map((c) => c.chapterNumber)).toEqual([
      1199,
      1167.5,
      1167,
      42,
      11,
      null,
    ]);
    expect(sortChaptersAsc(jumbledWithDecimal).map((c) => c.chapterNumber)).toEqual([
      null,
      11,
      42,
      1167,
      1167.5,
      1199,
    ]);

    // 3) Strictly ascending list gets reversed to descending
    const ascList = [1, 2, 3, 4, 5].map((n) => ({ chapterNumber: n }));
    expect(normalizeChaptersDescending(ascList).map((c) => c.chapterNumber)).toEqual([
      5, 4, 3, 2, 1,
    ]);

    // 4) Multi-season reset and unnumbered anthologies remain untouched
    const multiSeason = [
      { title: 'S2 Ch 3', chapterNumber: 3 },
      { title: 'S2 Ch 2', chapterNumber: 2 },
      { title: 'S2 Ch 1', chapterNumber: 1 },
      { title: 'S1 Ch 3', chapterNumber: 3 },
      { title: 'S1 Ch 2', chapterNumber: 2 },
      { title: 'S1 Ch 1', chapterNumber: 1 },
    ];
    expect(normalizeChaptersDescending(multiSeason)).toEqual(multiSeason);

    const anthology = [
      { title: 'Extra A', chapterNumber: null },
      { title: 'Extra B', chapterNumber: null },
      { title: 'One Shot', chapterNumber: 1 },
    ];
    expect(normalizeChaptersDescending(anthology)).toEqual(anthology);

    // 5) engine.getChapters handles comma decimals, prefixed raw numbers, and unsorted JSON without sortByNumber
    const unsortedSource = {
      id: 'unsorted-json-test',
      name: 'Unsorted JSON Test',
      lang: 'fr',
      baseUrl: 'https://unsorted.example',
      mangaDetails: {
        request: { method: 'GET' as const, url: '{{mangaUrl}}', responseType: 'json' as const },
        fields: { title: { jsonPath: 'title' } },
      },
      chapters: {
        request: { method: 'GET' as const, url: '{{mangaUrl}}', responseType: 'json' as const },
        itemsPath: 'chapters',
        fields: {
          title: { jsonPath: 'title' },
          url: { jsonPath: 'slug', prefix: '{{baseUrl}}/ch/' },
          chapterNumber: { jsonPath: 'num' },
        },
      },
      pages: {
        request: { method: 'GET' as const, url: '{{chapterUrl}}' },
        itemSelector: 'img',
        imageUrl: { attr: 'src' },
      },
    };
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          title: 'Demo',
          chapters: [
            { title: 'Ch 42', slug: '42', num: '42' },
            { title: 'Spécial', slug: '12-5', num: '12,5' },
            { title: 'Bonus', slug: '12-6', num: 'Ch. 12.6' },
            { title: 'Ch 1199', slug: '1199', num: '1199' },
            { title: 'Ch 11', slug: '11', num: '11' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const parsed = await new UniversalParserEngine().getChapters(
      unsortedSource,
      'https://unsorted.example/api/demo',
    );
    expect(parsed.map((c) => c.chapterNumber)).toEqual([1199, 42, 12.6, 12.5, 11]);
  });

  it('calcule correctement les pas de zoom molette/trackpad et largeur Webtoon', () => {
    expect(clampReaderZoom(10)).toBe(25);
    expect(clampReaderZoom(100)).toBe(100);
    expect(clampReaderZoom(950)).toBe(800);

    // Proportional button/keyboard stepping (snaps cleanly through 100% up to 800%)
    expect(stepReaderZoom(100, 1)).toBe(115);
    expect(stepReaderZoom(115, 1)).toBe(130);
    expect(stepReaderZoom(400, 1)).toBe(460);
    expect(stepReaderZoom(750, 1)).toBe(800);
    expect(stepReaderZoom(112, -1)).toBe(100);
    expect(stepReaderZoom(92, 1)).toBe(100);

    // Notched mouse wheel (~100px per detent) -> +15% at 100%, +60% at 400%
    expect(computeWheelZoomDelta(-100, 0, false, 100)).toBe(15);
    expect(computeWheelZoomDelta(100, 0, false, 100)).toBe(-15);
    expect(computeWheelZoomDelta(-100, 0, false, 400)).toBe(60);
    // Firefox line mode (deltaMode=1, -3 lines) -> ~+14.85%
    expect(Math.round(computeWheelZoomDelta(-3, 1, false, 100))).toBe(15);
    // macOS trackpad pinch (ctrlKey + small delta) -> fine smooth steps
    expect(computeWheelZoomDelta(-4, 0, true, 100)).toBeCloseTo(3.2, 5);
    // Fast flick clamped proportionally
    expect(computeWheelZoomDelta(-500, 0, false, 100)).toBe(25);
    expect(computeWheelZoomDelta(500, 0, true, 100)).toBe(-25);

    // Webtoon scaled width (fixed column & full-bleed)
    expect(computeWebtoonScaledWidth(820, 1440, 100)).toBe(820);
    expect(computeWebtoonScaledWidth(820, 1440, 150)).toBe(1230);
    expect(computeWebtoonScaledWidth(820, 1440, 600)).toBe(4920);
    expect(computeWebtoonScaledWidth(0, 1440, 150)).toBe(2160);
    expect(computeWebtoonScaledWidth(0, 1440, 50)).toBe(720);
  });

  it('améliore la qualité des couvertures (srcset, MangaDex, WordPress, Jetpack, Next.js, PizzaReader)', () => {
    // srcset with lazy SVG placeholder and multi-width URLs
    expect(
      pickLargestSrcsetUrl(
        'data:image/svg+xml;base64,PHN2Zz4= 1w, https://site.test/wp-content/uploads/a-175x238.jpg 175w, https://site.test/wp-content/uploads/a.jpg 800w',
      ),
    ).toBe('https://site.test/wp-content/uploads/a.jpg');

    // Jetpack commas inside query params must not break srcset splitting
    expect(
      pickLargestSrcsetUrl(
        'https://i0.wp.com/site.test/wp-content/uploads/cov.jpg?resize=175,238&ssl=1 175w, https://i0.wp.com/site.test/wp-content/uploads/cov.jpg?resize=600,800&ssl=1 600w',
      ),
    ).toBe('https://i0.wp.com/site.test/wp-content/uploads/cov.jpg?resize=600,800&ssl=1');

    // MangaDex `.256.jpg` -> `.512.jpg` (catalogue) and original (detail)
    const md256 = 'https://uploads.mangadex.org/covers/abc/file.jpg.256.jpg';
    expect(upgradeCoverImageUrl(md256, { mode: 'catalogue' })).toBe(
      'https://uploads.mangadex.org/covers/abc/file.jpg.512.jpg',
    );
    expect(upgradeCoverImageUrl(md256, { mode: 'detail' })).toBe(
      'https://uploads.mangadex.org/covers/abc/file.jpg',
    );
    expect(
      upgradeCoverImageUrl('https://uploads.mangadex.org/covers/abc/file.jpg.512.jpg', {
        mode: 'detail',
      }),
    ).toBe('https://uploads.mangadex.org/covers/abc/file.jpg');

    // WordPress cropped thumbnail
    expect(
      upgradeCoverImageUrl('https://site.test/wp-content/uploads/2025/01/solo-193x278.webp'),
    ).toBe('https://site.test/wp-content/uploads/2025/01/solo.webp');
    // Already HD suffix stays untouched
    expect(
      upgradeCoverImageUrl('https://site.test/wp-content/uploads/2025/01/solo-600x850.jpg'),
    ).toBe('https://site.test/wp-content/uploads/2025/01/solo-600x850.jpg');

    // Jetpack Photon
    expect(
      upgradeCoverImageUrl('https://i0.wp.com/site.test/uploads/c.jpg?resize=193,278&ssl=1'),
    ).toBe('https://i0.wp.com/site.test/uploads/c.jpg?ssl=1');

    // Next.js /_next/image
    expect(
      upgradeCoverImageUrl('https://site.test/_next/image?url=%2Fc.webp&w=128&q=75'),
    ).toBe('https://site.test/_next/image?url=%2Fc.webp&w=640&q=90');

    // PizzaReader -small
    expect(
      upgradeCoverImageUrl('https://fmteam.fr/storage/comics/batuque/A1-small.jpg?v=1'),
    ).toBe('https://fmteam.fr/storage/comics/batuque/A1.jpg?v=1');

    // Low-res detection & replacement logic
    expect(isLowResCoverUrl(md256)).toBe(true);
    expect(isLowResCoverUrl('https://site.test/uploads/a-175x238.jpg')).toBe(true);
    expect(isLowResCoverUrl('https://site.test/uploads/a.jpg')).toBe(false);
    expect(
      shouldReplaceCoverUrl(
        md256,
        'https://uploads.mangadex.org/covers/abc/file.jpg.512.jpg',
      ),
    ).toBe(true);
    expect(
      shouldReplaceCoverUrl(
        'https://uploads.mangadex.org/covers/abc/file.jpg',
        md256,
      ),
    ).toBe(false);
  });

  it('tente la couverture HD dans blobImageLoader avec repli 404 et repli cache Cloudflare', async () => {
    const coverMem = new Map<string, { url: string; referer: string; mimeType: string; blob: Blob; cachedAt: number }>();
    vi.spyOn(db.coverBlobs, 'get').mockImplementation(((key: unknown) =>
      Promise.resolve(coverMem.get(String(key)))) as never);
    vi.spyOn(db.coverBlobs, 'put').mockImplementation(((entry: { url: string; referer: string; mimeType: string; blob: Blob; cachedAt: number }) => {
      coverMem.set(entry.url, entry);
      return Promise.resolve(entry.url);
    }) as never);
    vi.spyOn(db.coverBlobs, 'delete').mockImplementation(((key: unknown) => {
      coverMem.delete(String(key));
      return Promise.resolve();
    }) as never);
    vi.spyOn(db.coverBlobs, 'count').mockImplementation((() => Promise.resolve(coverMem.size)) as never);

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let objSeq = 0;
    URL.createObjectURL = vi.fn(() => `blob:test-${++objSeq}`);
    URL.revokeObjectURL = vi.fn();

    try {
      // 1) MangaDex .256.jpg upgrades cleanly to original when HTTP 200
      const md256 = 'https://uploads.mangadex.org/covers/u1/pic.jpg.256.jpg';
      const mdOrig = 'https://uploads.mangadex.org/covers/u1/pic.jpg';
      const requested: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          requested.push(url);
          if (url === mdOrig) {
            return new Response(new Uint8Array([1, 2, 3, 4]), {
              status: 200,
              headers: { 'content-type': 'image/jpeg' },
            });
          }
          return new Response('missing', { status: 404 });
        }),
      );
      await fetchImageAsBlobUrl(md256, 'https://mangadex.org', 'covers');
      expect(requested[0]).toBe(mdOrig);
      expect(coverMem.has(mdOrig)).toBe(true);

      // 2) WordPress -193x278.jpg falls back to thumbnail when uncropped returns 404
      revokeScopeBlobUrls('covers');
      const wpThumb = 'https://wp.test/wp-content/uploads/hero-193x278.jpg';
      const wpFull = 'https://wp.test/wp-content/uploads/hero.jpg';
      const wpReq: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          wpReq.push(url);
          if (url === wpFull) return new Response('not found', { status: 404 });
          if (url === wpThumb) {
            return new Response(new Uint8Array([9, 8, 7]), {
              status: 200,
              headers: { 'content-type': 'image/jpeg' },
            });
          }
          return new Response('err', { status: 500 });
        }),
      );
      await fetchImageAsBlobUrl(wpThumb, 'https://wp.test', 'covers');
      expect(wpReq).toEqual([wpFull, wpThumb]);
      expect(coverMem.has(wpThumb)).toBe(true);

      // 3) Cached low-res cover remains readable when HD upgrade hits Cloudflare 403
      revokeScopeBlobUrls('covers');
      resetHostSchedulerState();
      const cfThumb = 'https://cf-site.test/wp-content/uploads/c-193x278.jpg';
      const cfFull = 'https://cf-site.test/wp-content/uploads/c.jpg';
      const cachedBlob = new Blob([new Uint8Array([5, 5, 5])], { type: 'image/jpeg' });
      coverMem.set(cfThumb, {
        url: cfThumb,
        referer: 'https://cf-site.test',
        mimeType: 'image/jpeg',
        blob: cachedBlob,
        cachedAt: Date.now(),
      });
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (url === cfFull) {
            return new Response('<html>Just a moment...</html>', {
              status: 403,
              headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge' },
            });
          }
          return new Response('err', { status: 500 });
        }),
      );
      const fallbackUrl = await fetchImageAsBlobUrl(cfThumb, 'https://cf-site.test', 'covers');
      expect(fallbackUrl).toMatch(/^blob:test-/);
    } finally {
      await clearCoverBlobCache();
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      vi.restoreAllMocks();
    }
  });

  it('gère le cache persistant 5 jours / 5 Go, rejette text/html et conserve chapterPageLists', async () => {
    expect(DEFAULT_PAGE_CACHE_MAX_MB).toBe(2048);
    expect(MAX_PAGE_CACHE_MB).toBe(5120);
    expect(DEFAULT_PAGE_CACHE_TTL_DAYS).toBe(5);
    expect(DEFAULT_APP_SETTINGS.pageCacheMaxMb).toBe(2048);
    expect(DEFAULT_APP_SETTINGS.pageCacheTtlDays).toBe(5);

    expect(isValidImageBlob(new Blob(['<html>cf</html>'], { type: 'text/html' }))).toBe(false);
    expect(isValidImageBlob(new Blob(['{}'], { type: 'application/json' }))).toBe(false);
    expect(isValidImageBlob(new Blob([], { type: 'image/jpeg' }))).toBe(false);
    expect(isValidImageBlob(new Blob([new Uint8Array([1, 2])], { type: 'image/webp' }))).toBe(true);

    const settingsSpy = vi.spyOn(db.settings, 'get');
    settingsSpy.mockResolvedValue({
      ...DEFAULT_APP_SETTINGS,
      pageCacheMaxMb: 9999,
      pageCacheTtlDays: 5,
    });
    const clampedCfg = await getPageCacheConfig();
    expect(clampedCfg.maxBytes).toBe(5120 * 1024 * 1024);
    expect(clampedCfg.ttlMs).toBe(5 * 24 * 60 * 60 * 1000);

    // Expired page cache blob (> 5 days) returns null
    const pageMem = new Map<string, { url: string; host: string; referer: string; mimeType: string; sizeBytes: number; blob: Blob; cachedAt: number; lastAccessedAt: number }>();
    const listMem = new Map<string, { chapterId: string; sourceId: string; sourceChapterUrl: string; pages: Array<{ index: number; imageUrl: string; referer?: string }>; cachedAt: number; lastAccessedAt: number }>();

    vi.spyOn(db.pageCacheBlobs, 'get').mockImplementation(((k: unknown) =>
      Promise.resolve(pageMem.get(String(k)))) as never);
    vi.spyOn(db.pageCacheBlobs, 'put').mockImplementation(((e: { url: string; host: string; referer: string; mimeType: string; sizeBytes: number; blob: Blob; cachedAt: number; lastAccessedAt: number }) => {
      pageMem.set(e.url, e);
      return Promise.resolve(e.url);
    }) as never);
    vi.spyOn(db.pageCacheBlobs, 'delete').mockImplementation(((k: unknown) => {
      pageMem.delete(String(k));
      return Promise.resolve();
    }) as never);
    vi.spyOn(db.pageCacheBlobs, 'bulkGet').mockImplementation(((keys: readonly unknown[]) =>
      Promise.resolve(keys.map((k) => pageMem.get(String(k))))) as never);

    vi.spyOn(db.chapterPageLists, 'get').mockImplementation(((k: unknown) =>
      Promise.resolve(listMem.get(String(k)))) as never);
    vi.spyOn(db.chapterPageLists, 'put').mockImplementation(((e: { chapterId: string; sourceId: string; sourceChapterUrl: string; pages: Array<{ index: number; imageUrl: string; referer?: string }>; cachedAt: number; lastAccessedAt: number }) => {
      listMem.set(e.chapterId, e);
      return Promise.resolve(e.chapterId);
    }) as never);
    vi.spyOn(db.chapterPageLists, 'delete').mockImplementation(((k: unknown) => {
      listMem.delete(String(k));
      return Promise.resolve();
    }) as never);

    try {
      const sixDaysAgo = Date.now() - 6 * 24 * 60 * 60 * 1000;
      pageMem.set('https://img.test/old.webp', {
        url: 'https://img.test/old.webp',
        host: 'img.test',
        referer: '',
        mimeType: 'image/webp',
        sizeBytes: 4,
        blob: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' }),
        cachedAt: sixDaysAgo,
        lastAccessedAt: sixDaysAgo,
      });
      expect(await getCachedPageBlob('https://img.test/old.webp')).toBeNull();

      await putCachedPageBlob({
        url: 'https://img.test/fresh-html.jpg',
        blob: new Blob(['<html>blocked</html>'], { type: 'text/html' }),
      });
      expect(pageMem.has('https://img.test/fresh-html.jpg')).toBe(false);

      await putCachedPageBlob({
        url: 'https://img.test/p1.webp',
        blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
      });
      await putCachedChapterPageList({
        chapterId: 'ch_1',
        sourceId: 'src_1',
        sourceChapterUrl: 'https://src.test/ch1',
        pages: [{ index: 0, imageUrl: 'https://img.test/p1.webp' }],
      });
      const restored = await getCachedChapterPageList('ch_1');
      expect(restored).toEqual([{ index: 0, imageUrl: 'https://img.test/p1.webp' }]);
      expect(await countCachedPagesForList(restored!)).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('calcule correctement le redimensionnement progressif des couvertures (1x/2x DPR et repli)', async () => {
    // 1x DPR (max 280x420)
    const t1 = computeCoverTargetSize(1400, 2100, 1);
    expect(t1).toEqual({ width: 280, height: 420, shouldResample: true });

    // 2x Retina DPR (max 560x840)
    const t2 = computeCoverTargetSize(1400, 2100, 2);
    expect(t2).toEqual({ width: 560, height: 840, shouldResample: true });

    // Aspect ratio preserved for wider covers
    const tWide = computeCoverTargetSize(1200, 1200, 1);
    expect(tWide).toEqual({ width: 280, height: 280, shouldResample: true });

    // Small covers near display size are left untouched
    const tSmall = computeCoverTargetSize(300, 420, 1);
    expect(tSmall.shouldResample).toBe(false);

    // Unsupported formats (GIF/SVG) and jsdom without createImageBitmap return original blob
    const gifBlob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/gif' });
    expect(await resampleCoverBlobForDisplay(gifBlob, { dpr: 1 })).toBe(gifBlob);
    const svgBlob = new Blob(['<svg></svg>'], { type: 'image/svg+xml' });
    expect(await resampleCoverBlobForDisplay(svgBlob, { dpr: 1 })).toBe(svgBlob);
    const pngBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
    expect(await resampleCoverBlobForDisplay(pngBlob, { dpr: 1 })).toBe(pngBlob);
  });

  it('calcule des zones de clic gauche/droite larges avec une petite bande centrale (180px max, 88px min)', () => {
    // 1440px desktop: center band = min(1440 * 0.18, 180) = 180px -> [630, 810]
    expect(resolvePagedClickZone(540, 0, 1440)).toBe('left');
    expect(resolvePagedClickZone(629, 0, 1440)).toBe('left');
    expect(resolvePagedClickZone(630, 0, 1440)).toBe('center');
    expect(resolvePagedClickZone(720, 0, 1440)).toBe('center');
    expect(resolvePagedClickZone(810, 0, 1440)).toBe('center');
    expect(resolvePagedClickZone(811, 0, 1440)).toBe('right');
    expect(resolvePagedClickZone(900, 0, 1440)).toBe('right');

    // 1920px wide desktop: center band stays capped at 180px -> [870, 1050]
    expect(resolvePagedClickZone(800, 0, 1920)).toBe('left');
    expect(resolvePagedClickZone(960, 0, 1920)).toBe('center');
    expect(resolvePagedClickZone(1120, 0, 1920)).toBe('right');

    // 390px mobile: center band floors at 88px -> [151, 239]
    expect(resolvePagedClickZone(140, 0, 390)).toBe('left');
    expect(resolvePagedClickZone(195, 0, 390)).toBe('center');
    expect(resolvePagedClickZone(250, 0, 390)).toBe('right');

    // Degenerate zero-width rect defaults safely to center
    expect(resolvePagedClickZone(0, 0, 0)).toBe('center');
  });

  it('détecte de manière fiable les sources déjà installées dans le catalogue Keiyoushi sans faux positifs', () => {
    const installed = [
      { id: 'fmteam-fr', name: 'FMTEAM', lang: 'fr', baseUrl: 'https://fmteam.fr' },
      { id: 'mangamoins-fr', name: 'MangaMoins', lang: 'fr', baseUrl: 'https://mangamoins.com' },
      { id: 'bluesolo-fr', name: 'Blue Solo', lang: 'fr', baseUrl: 'https://mangadex.org' },
      {
        id: 'mangas-origines-fr',
        name: 'Mangas Kaï',
        lang: 'fr',
        baseUrl: 'https://mangaskai.com',
      },
      { id: 'lelscan-fr', name: 'Lelscan', lang: 'fr', baseUrl: 'https://lelscan.net' },
    ];
    const isInstalled = createInstalledSourceMatcher(installed);

    // Exact ID match
    expect(
      isInstalled({
        id: 'fmteam-fr',
        slug: 'fmteam',
        name: 'FMTEAM',
        lang: 'fr',
        baseUrl: 'https://fmteam.fr',
      }),
    ).toBe(true);

    // Delimited lang suffix & keiyoushi- prefix normalization
    expect(
      isInstalled({
        id: 'keiyoushi-fmteam-fr',
        slug: 'fmteam-fr',
        name: 'FM Team Mirror',
        lang: 'fr',
        baseUrl: 'https://mirror.example',
      }),
    ).toBe(true);
    expect(
      isCatalogSourceAlreadyInstalled(
        {
          id: 'fmteam',
          slug: 'fmteam',
          name: 'Different Name',
          lang: 'fr',
          baseUrl: 'https://other.example',
        },
        installed,
      ),
    ).toBe(true);

    // Hostname normalization (www. and trailing slash)
    expect(
      isInstalled({
        id: 'other-id',
        slug: 'other-slug',
        name: 'Other Name',
        lang: 'fr',
        baseUrl: 'https://www.fmteam.fr/',
      }),
    ).toBe(true);

    // Migrated domain name match (Blue Solo installed on mangadex.org matches bluesolo.org)
    expect(
      isInstalled({
        id: 'bluesolo-other',
        slug: 'bluesolo',
        name: 'Blue Solo',
        lang: 'fr',
        baseUrl: 'https://bluesolo.org',
      }),
    ).toBe(true);

    // Shared aggregator host protection (MangaDex must NOT match Blue Solo on mangadex.org)
    expect(
      isInstalled({
        id: 'mangadex-all',
        slug: 'mangadex',
        name: 'MangaDex',
        lang: 'all',
        baseUrl: 'https://mangadex.org',
      }),
    ).toBe(false);
    expect(
      isInstalled({
        id: 'mangadex-fr',
        slug: 'mangadex',
        name: 'MangaDex',
        lang: 'fr',
        baseUrl: 'https://mangadex.org',
      }),
    ).toBe(false);

    // Cross-repo Mangas Kaï (mangaskai.com) matches Keiyoushi Mangas-Origines (mangas-origines.fr)
    expect(
      isInstalled({
        id: 'mangas-origines-fr',
        slug: 'mangasoriginesfr',
        name: 'Mangas-Origines',
        lang: 'fr',
        baseUrl: 'https://mangas-origines.fr',
      }),
    ).toBe(true);

    // Distinct non-installed source and non-delimited suffix (lelscanfr vs lelscan)
    expect(
      isInstalled({
        id: 'lelscanfr-fr',
        slug: 'lelscanfr',
        name: 'LelscanFR',
        lang: 'fr',
        baseUrl: 'https://lelscanfr.com',
      }),
    ).toBe(false);
    expect(
      isInstalled({
        id: 'poseidon-scans-fr',
        slug: 'poseidonscans',
        name: 'Poseidon Scans',
        lang: 'fr',
        baseUrl: 'https://poseidon-scans.com',
      }),
    ).toBe(false);
  });

  it('détecte Attention Required Cloudflare 403, conserve le Referer Scan-Manga en cache, gère le mode par manga et la source URL', async () => {
    // 1. Cloudflare 403 WAF/Attention Required page (e.g. data2.scan-manga.com)
    expect(
      isCloudflareChallengeResponse(
        403,
        { server: 'cloudflare', 'cf-ray': 'abc-CDG' },
        '<html><head><title>Attention Required! | Cloudflare</title><link href="/cdn-cgi/styles/cf.errors.css"/></head></html>',
      ),
    ).toBe(true);
    expect(
      isPureRateLimitResponse(429, { server: 'cloudflare' }, 'Too many requests'),
    ).toBe(true);

    // 2. chapterPageLists preserves per-page Referer and restores legacy Scan-Manga Referer
    const storedLists = new Map<string, any>();
    const listTable = db.chapterPageLists as unknown as {
      get: (k: string) => Promise<any>;
      put: (v: any) => Promise<any>;
      update: (k: string, p: any) => Promise<any>;
      delete: (k: string) => Promise<any>;
    };
    const settingsGetSpy = vi
      .spyOn(db.settings, 'get')
      .mockResolvedValue({ ...DEFAULT_APP_SETTINGS });
    const getSpy = vi.spyOn(listTable, 'get').mockImplementation(async (k) => storedLists.get(k));
    const putSpy = vi.spyOn(listTable, 'put').mockImplementation(async (v) => {
      storedLists.set(v.chapterId, v);
      return v.chapterId;
    });
    const updSpy = vi.spyOn(listTable, 'update').mockResolvedValue(1);
    try {
      await putCachedChapterPageList({
        chapterId: 'ch_sm_1',
        sourceId: 'scan-manga-fr',
        sourceChapterUrl: 'https://m.scan-manga.com/lecture-en-ligne/test_123.html',
        pages: [
          {
            index: 0,
            imageUrl: 'https://data2.scan-manga.com/a/b/c/01.jpg',
            headers: { Referer: 'https://m.scan-manga.com/lecture-en-ligne/test_123.html' },
          },
        ],
      });
      const restored = await getCachedChapterPageList('ch_sm_1');
      expect(restored?.[0]?.headers?.Referer).toBe(
        'https://m.scan-manga.com/lecture-en-ligne/test_123.html',
      );

      // Legacy entry without saved per-page referer still restores chapter URL for Scan-Manga
      storedLists.set('ch_sm_legacy', {
        chapterId: 'ch_sm_legacy',
        sourceId: 'scan-manga-fr',
        sourceChapterUrl: 'https://m.scan-manga.com/lecture-en-ligne/old_456.html',
        pages: [{ index: 0, imageUrl: 'https://data2.scan-manga.com/a/b/c/01.jpg' }],
        cachedAt: Date.now(),
        lastAccessedAt: Date.now(),
      });
      const legacyRestored = await getCachedChapterPageList('ch_sm_legacy');
      expect(legacyRestored?.[0]?.headers?.Referer).toBe(
        'https://m.scan-manga.com/lecture-en-ligne/old_456.html',
      );
    } finally {
      settingsGetSpy.mockRestore();
      getSpy.mockRestore();
      putSpy.mockRestore();
      updSpy.mockRestore();
    }

    // 3. Per-manga reading mode & direction override without leaking to other mangas
    const defaults = { readerMode: 'webtoon' as const, readingDirection: 'rtl' as const };
    expect(resolveEffectiveReadingPrefs(undefined, defaults)).toEqual({
      readerMode: 'webtoon',
      readingDirection: 'rtl',
    });
    expect(
      resolveEffectiveReadingPrefs(
        { preferredReaderMode: 'single', preferredReadingDirection: 'ltr' },
        defaults,
      ),
    ).toEqual({
      readerMode: 'single',
      readingDirection: 'ltr',
    });
    expect(
      resolveEffectiveReadingPrefs({ preferredReaderMode: 'double' }, defaults),
    ).toEqual({
      readerMode: 'double',
      readingDirection: 'rtl',
    });

    // 4. Manga route preserves clicked sourceId in hash URL
    const hash = buildHashUrl({
      name: 'manga',
      mangaId: 'm_onepiece',
      sourceId: 'punk-records-fr',
    });
    expect(hash).toBe('#/manga/m_onepiece?source=punk-records-fr');
    expect(parseHashRoute(hash)).toEqual({
      name: 'manga',
      mangaId: 'm_onepiece',
      sourceId: 'punk-records-fr',
    });
    expect(parseHashRoute('#/manga/m_onepiece')).toEqual({
      name: 'manga',
      mangaId: 'm_onepiece',
      sourceId: undefined,
    });
  });
});
