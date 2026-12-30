import type { ChapterEntity } from '@/src/core/types/manga';

function isFiniteChapterNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Normalizes a list of chapters returned by a source so that chapters are ordered
 * newest-first (descending) whenever the list carries reliable numeric chapter numbers.
 *
 * Guards against anthologies and multi-season/volume number resets:
 * - Requires at least 2 numeric entries
 * - Requires >= 70% of entries to have a finite chapterNumber
 * - Requires >= 85% uniqueness among finite chapterNumber values
 */
export function normalizeChaptersDescending<T extends { chapterNumber: number | null }>(
  sourceOrdered: readonly T[],
): T[] {
  if (sourceOrdered.length <= 1) return [...sourceOrdered];

  const nums: number[] = [];
  for (const ch of sourceOrdered) {
    if (isFiniteChapterNumber(ch.chapterNumber)) {
      nums.push(ch.chapterNumber);
    }
  }

  const uniqueNums = new Set(nums);
  if (
    nums.length < 2 ||
    nums.length / sourceOrdered.length < 0.7 ||
    uniqueNums.size / nums.length < 0.85
  ) {
    return [...sourceOrdered];
  }

  let isDesc = true;
  let isAsc = true;
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i]! > nums[i - 1]!) isDesc = false;
    if (nums[i]! < nums[i - 1]!) isAsc = false;
  }

  if (isDesc) {
    return [...sourceOrdered];
  }

  if (isAsc && uniqueNums.size >= 2) {
    return [...sourceOrdered].reverse();
  }

  return sourceOrdered
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const an = isFiniteChapterNumber(a.item.chapterNumber) ? a.item.chapterNumber : null;
      const bn = isFiniteChapterNumber(b.item.chapterNumber) ? b.item.chapterNumber : null;
      if (an === null && bn === null) return a.idx - b.idx;
      if (an === null) return 1;
      if (bn === null) return -1;
      if (an !== bn) return bn - an;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

/**
 * Returns chapters ordered newest-first (descending), self-healing legacy rows
 * that were stored in IndexedDB with scrambled orderIndex or returned unsorted
 * by Dexie non-unique index scans.
 */
export function sortChaptersDesc<
  T extends Pick<ChapterEntity, 'id' | 'orderIndex' | 'chapterNumber'>,
>(chapters: readonly T[]): T[] {
  const byStoredOrder = [...chapters].sort((a, b) => {
    if (a.orderIndex !== b.orderIndex) return a.orderIndex - b.orderIndex;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
  return normalizeChaptersDescending(byStoredOrder);
}

/**
 * Returns chapters ordered oldest-first (ascending) for reading flow and pickers.
 */
export function sortChaptersAsc<
  T extends Pick<ChapterEntity, 'id' | 'orderIndex' | 'chapterNumber'>,
>(chapters: readonly T[]): T[] {
  return sortChaptersDesc(chapters).reverse();
}
