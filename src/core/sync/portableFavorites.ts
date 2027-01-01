import { hashStableId, normalizeMangaKey } from '@/src/core/db/db';
import type { LibrarySnapshot } from '@/src/core/sync/portable';
import { cleanUrl, urlKey, type PortableLibrary } from '@/src/core/sync/portableCodec';
import type { InstalledSourceRecord, MangaEntity, MangaSourceLink } from '@/src/core/types/manga';

const BLOCKED_SEGMENTS = new Set(
  'admin wp-admin wp-login wp-content wp-includes wp-json login logout signin sign-in signup sign-up register auth oauth account accounts profile profiles user users settings dashboard panel cpanel moderator staff api graphql rpc ajax cgi-bin cdn-cgi static assets scripts script uploads images img js css fonts feed rss atom sitemap search hidden private secret draft drafts internal debug trash deleted chapter chapters chap chapitre chapitres episode episodes viewer read reader page pages'.split(' '),
);
const INDEX_SEGMENTS = new Set(
  'home index manga mangas series comic comics webtoon webtoons title titles list catalog catalogue directory library browse explore discover genre genres tag tags category categories latest recent updates popular trending new hot top ranking rankings schedule bookmarks bookmark favorites favourites history notifications messages forum forums community blog news about contact help faq support privacy terms tos dmca legal author authors artist artists'.split(' '),
);
const TAXONOMY_PREFIXES = new Set(
  'genre genres tag tags category categories author authors artist artists news blog forum forums legal'.split(' '),
);
const SERIES_CONTAINERS = new Set(
  'manga mangas series comic comics webtoon webtoons title titles work works book books'.split(' '),
);
const CHAPTER_SEG_RE = /^(?:chapter|chapitre|chap|ch|episode|ep|vol|volume|tome|page)[-_.\s]?\d/i;
const BAD_EXT_RE = /\.(?:js|mjs|cjs|ts|css|json|xml|rss|svg|png|jpe?g|webp|gif|ico|pdf|zip|cbz|cbr|txt|php|aspx?|jsp|cgi|sh|exe|wasm|map)$/i;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
const BAD_ESC_RE = /%(?:0[0-9a-f]|1[0-9a-f]|2f|5c|7f)/i;

const normTitle = (s: string): string => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const bump = (map: Map<string, number>, key: string): void => { map.set(key, (map.get(key) ?? 0) + 1); };
const hasTombstone = (removed: Record<string, number>, key: string): boolean => {
  if (!Object.prototype.hasOwnProperty.call(removed, key)) return false;
  const v = removed[key];
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
};

function sourceHost(host: string): string {
  const name = host.replace(/^www\./, '');
  return name === 'm.webtoons.com' ? 'webtoons.com' : name;
}

function parseSourceOrigin(rawBase: string): { host: string; basePath: string; baseDepth: number } | null {
  if (typeof rawBase !== 'string' || /[?#]/.test(rawBase)) return null;
  const probe = cleanUrl(`${rawBase.replace(/\/+$/, '')}/_`);
  if (!probe || !probe.startsWith('https://')) return null;
  const slash = probe.indexOf('/', 8);
  if (slash === -1) return null;
  const basePath = probe.slice(slash, -2);
  if (basePath.includes('//') || BAD_ESC_RE.test(basePath)) return null;
  return { host: sourceHost(probe.slice(8, slash)), basePath, baseDepth: basePath ? basePath.slice(1).split('/').length : 0 };
}

function isSafeSeriesPath(fullPath: string, query: string, baseDepth: number): boolean {
  if (fullPath.includes('//') || BAD_ESC_RE.test(fullPath) || /(?:^|&)(?:episode_no|chapter_id)=/.test(query)) return false;
  const decoded: string[] = [];
  for (const raw of fullPath.slice(1).split('/')) {
    let seg: string;
    try { seg = decodeURIComponent(raw).toLowerCase(); } catch { return false; }
    if (!seg || seg.startsWith('.') || CTRL_RE.test(seg) || /[\s/\\]/.test(seg) || BLOCKED_SEGMENTS.has(seg) || CHAPTER_SEG_RE.test(seg)) return false;
    decoded.push(seg);
  }
  const rel = decoded.slice(baseDepth);
  const first = rel[0], last = rel[rel.length - 1], prev = decoded[decoded.length - 2];
  const hasId = /(?:^|&)(?:title_no|manga_id|id)=/.test(query);
  if (!first || !last || BAD_EXT_RE.test(last) || last === 'index.html' || last === 'index.htm') return false;
  if (!hasId && ((rel.length === 1 && INDEX_SEGMENTS.has(first)) || TAXONOMY_PREFIXES.has(first))) return false;
  if (!hasId && decoded.length >= 3 && /^\d+(?:\.\d+)?$/.test(last) && prev !== undefined && !SERIES_CONTAINERS.has(prev)) return false;
  return true;
}

export function seedFavorites(
  data: LibrarySnapshot,
  sources: readonly InstalledSourceRecord[],
  incoming: PortableLibrary,
  now: number,
  removed: Record<string, number> = {},
): { mangas: MangaEntity[]; mangaSources: MangaSourceLink[] } {
  if (!incoming || incoming.format !== 'kumoyomi.library' || incoming.version !== 1 || !Array.isArray(incoming.items) || incoming.items.length > 10_000) {
    return { mangas: [], mangaSources: [] };
  }
  const safeNow = typeof now === 'number' && Number.isFinite(now) && now >= 1 ? Math.floor(now) : 1;
  const enabledSources: Array<{ id: string; host: string; basePath: string; baseDepth: number }> = [];
  const sourceIdCounts = new Map<string, number>();
  for (const src of sources) {
    if (!src || !src.enabled || typeof src.id !== 'string' || !src.id.trim()) continue;
    bump(sourceIdCounts, src.id);
    const parsed = parseSourceOrigin(src.baseUrl);
    if (parsed) enabledSources.push({ id: src.id, ...parsed });
  }
  if (enabledSources.length === 0) return { mangas: [], mangaSources: [] };

  const usedIds = new Set<string>(), usedKeys = new Set<string>(), usedTitles = new Set<string>();
  const usedLinkIds = new Set<string>(), usedUrls = new Set<string>(), usedPairs = new Set<string>();
  const addTitle = (raw: string): void => {
    if (typeof raw !== 'string') return;
    const nt = normTitle(raw), nk = normalizeMangaKey(raw);
    if (nt) usedTitles.add(nt);
    if (nk) usedKeys.add(nk);
  };
  for (const m of data.mangas) {
    usedIds.add(m.id);
    if (m.normalizedKey) usedKeys.add(m.normalizedKey);
    addTitle(m.title);
    for (const alt of m.altTitles ?? []) addTitle(alt);
  }
  for (const l of data.mangaSources) {
    usedLinkIds.add(l.id);
    usedPairs.add(`${l.mangaId}\0${l.sourceId}`);
    const uk = urlKey(l.sourceMangaUrl);
    if (uk) usedUrls.add(uk);
    addTitle(l.sourceTitle);
  }
  for (const c of data.chapters) {
    const uk = urlKey(c.sourceChapterUrl);
    if (uk) usedUrls.add(uk);
  }

  const urlCounts = new Map<string, number>(), titleCounts = new Map<string, number>();
  const keyCounts = new Map<string, number>(), idCounts = new Map<string, number>();
  const candidates: Array<{ url: string; uKey: string; host: string; fullPath: string; query: string; title: string; tNorm: string; normKey: string; mangaId: string }> = [];
  for (const item of incoming.items) {
    if (!item || typeof item.url !== 'string' || typeof item.title !== 'string' || item.title.length > 512 || CTRL_RE.test(item.title)) continue;
    const title = item.title.trim(), tNorm = normTitle(title);
    if (!title || !tNorm) continue;
    const url = cleanUrl(item.url), uKey = url ? urlKey(url) : null, rawKey = normalizeMangaKey(title);
    if (uKey) bump(urlCounts, uKey);
    bump(titleCounts, tNorm);
    if (rawKey) bump(keyCounts, rawKey);
    if (!url || !uKey || !url.startsWith('https://')) continue;
    const normKey = rawKey || hashStableId(url), mangaId = `m_${hashStableId(normKey)}`;
    if (!rawKey) bump(keyCounts, normKey);
    bump(idCounts, mangaId);
    if (item.favorite !== true) continue;
    const qIdx = url.indexOf('?'), beforeQ = qIdx === -1 ? url : url.slice(0, qIdx), slash = beforeQ.indexOf('/', 8);
    if (slash === -1) continue;
    candidates.push({ url, uKey, host: sourceHost(beforeQ.slice(8, slash)), fullPath: beforeQ.slice(slash), query: qIdx === -1 ? '' : url.slice(qIdx + 1), title, tNorm, normKey, mangaId });
  }

  // Multiple sources may publish distinct editions with exactly the same title.
  // Keep separate reading histories. Never attach an edition by its title alone.
  const editions = new Map<string, Set<string>>();
  const eligible = [];
  for (const candidate of candidates) {
    const { host, fullPath, query, tNorm, uKey } = candidate;
    const matches = enabledSources.filter(s => s.host === host && (!s.basePath || fullPath.startsWith(s.basePath + '/')));
    const source = matches.length === 1 ? matches[0] : undefined;
    if (!source || sourceIdCounts.get(source.id) !== 1 || urlCounts.get(uKey) !== 1) continue;
    if (!isSafeSeriesPath(fullPath, query, source.baseDepth)) continue;
    const ids = editions.get(tNorm) ?? new Set<string>();
    ids.add(source.id);
    editions.set(tNorm, ids);
    eligible.push({ candidate, sourceId: source.id });
  }

  const mangas: MangaEntity[] = [], mangaSources: MangaSourceLink[] = [];
  for (const { candidate: c, sourceId } of eligible) {
    const count = titleCounts.get(c.tNorm) ?? 0;
    const distinctEditions = count > 1 && editions.get(c.tNorm)?.size === count;
    if (count !== 1 && !distinctEditions) continue;
    const allowed = distinctEditions && normalizeMangaKey(c.title) ? count : 1;
    if (keyCounts.get(c.normKey) !== allowed || idCounts.get(c.mangaId) !== allowed) continue;
    const normalizedKey = distinctEditions ? 'edition:' + c.uKey : c.normKey;
    const mangaId = distinctEditions ? 'm_' + hashStableId(normalizedKey) : c.mangaId;
    if (usedUrls.has(c.uKey) || usedTitles.has(c.tNorm) || usedKeys.has(c.normKey) || usedIds.has(c.mangaId)) continue;
    if (usedKeys.has(normalizedKey) || usedIds.has(mangaId)) continue;
    const linkId = 'ms_' + hashStableId(mangaId + '::' + sourceId);
    const pair = mangaId + '\0' + sourceId;
    if (usedLinkIds.has(linkId) || usedPairs.has(pair)) continue;
    const keys = [c.mangaId, c.normKey, c.uKey, c.url, mangaId, normalizedKey, linkId];
    if (keys.some(key => hasTombstone(removed, key))) continue;
    usedIds.add(mangaId);
    usedKeys.add(normalizedKey);
    usedLinkIds.add(linkId);
    usedPairs.add(pair);
    mangas.push({
      id: mangaId, normalizedKey, title: c.title, altTitles: [], publicationStatus: 'unknown', genres: [],
      favorite: false, categories: [], libraryStatus: 'reading', preferredSourceId: sourceId, unreadCount: 0,
      addedAt: safeNow, updatedAt: safeNow,
    });
    mangaSources.push({ id: linkId, mangaId, sourceId, sourceMangaUrl: c.url, sourceTitle: c.title, lastSyncedAt: safeNow });
  }
  return { mangas, mangaSources };
}
