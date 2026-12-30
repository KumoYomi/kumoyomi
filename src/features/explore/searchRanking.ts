import type { InstalledSourceRecord } from '@/src/core/types/manga';
import type { ParsedCatalogueItem } from '@/src/core/types/source';

export interface SearchResultEntry {
  source: InstalledSourceRecord;
  item: ParsedCatalogueItem;
  score: number;
}

export interface RankedSearchResults {
  primary: SearchResultEntry[];
  partial: SearchResultEntry[];
}

export function normalizeSearchText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function scoreTitleRelevance(title: string, query: string): number {
  const normQuery = normalizeSearchText(query);
  if (!normQuery) return 4;
  const normTitle = normalizeSearchText(title);
  if (!normTitle) return 0;

  if (normTitle === normQuery) return 4;
  if (normTitle.includes(normQuery)) return 3;

  const queryTokens = normQuery.split(' ').filter(Boolean);
  if (queryTokens.length === 0) return 4;

  const titleTokens = new Set(normTitle.split(' ').filter(Boolean));
  const allTokensMatch = queryTokens.every((tok) =>
    titleTokens.has(tok) || normTitle.includes(tok),
  );
  if (allTokensMatch) return 2;

  const significantTokens = queryTokens.filter((tok) => tok.length >= 2);
  const tokensToCheck = significantTokens.length > 0 ? significantTokens : queryTokens;
  const anyTokenMatch = tokensToCheck.some((tok) => titleTokens.has(tok));
  return anyTokenMatch ? 1 : 0;
}

/**
 * Ranks per-source search hits without merging different sources together.
 * Deduplicates strictly inside the same (sourceId, url) pair.
 * For multi-word queries where strong matches (score >= 2) exist, partial/noisy
 * matches (e.g. Aniverse alt-title matches containing only "piece") are placed in `partial`.
 */
export function rankAndFilterSearchResults(
  entries: ReadonlyArray<{ source: InstalledSourceRecord; item: ParsedCatalogueItem }>,
  query: string,
): RankedSearchResults {
  const seen = new Set<string>();
  const scored: SearchResultEntry[] = [];

  for (const entry of entries) {
    const dedupeKey = `${entry.item.sourceId}::${entry.item.url}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    scored.push({
      source: entry.source,
      item: entry.item,
      score: scoreTitleRelevance(entry.item.title, query),
    });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const favA = a.source.favorite ? 1 : 0;
    const favB = b.source.favorite ? 1 : 0;
    if (favB !== favA) return favB - favA;
    const srcCmp = a.source.name.localeCompare(b.source.name, 'fr');
    if (srcCmp !== 0) return srcCmp;
    return a.item.title.localeCompare(b.item.title, 'fr');
  });

  const tokens = normalizeSearchText(query).split(' ').filter(Boolean);
  if (tokens.length >= 2) {
    const strong = scored.filter((e) => e.score >= 2);
    if (strong.length > 0) {
      return {
        primary: strong,
        partial: scored.filter((e) => e.score < 2),
      };
    }
  } else if (tokens.length === 1) {
    const matching = scored.filter((e) => e.score >= 1);
    if (matching.length > 0) {
      return {
        primary: matching,
        partial: scored.filter((e) => e.score === 0),
      };
    }
  }

  return { primary: scored, partial: [] };
}
