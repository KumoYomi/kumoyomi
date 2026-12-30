import { browser } from 'wxt/browser';
import { db, getOrCreateSettings } from '@/src/core/db/db';
import { syncSourceChapters } from '@/src/core/db/mangaRepository';
import { notifyBadgeCount, type UpdateCheckSummary } from '@/src/core/extension/browserBridge';
import { parserEngine } from '@/src/core/parser/engine';
import { CloudflareChallengeError } from '@/src/core/parser/httpClient';
import type { InstalledSourceRecord, MangaEntity, MangaSourceLink } from '@/src/core/types/manga';

const UPDATE_LOCK_KEY = 'kumoyomi_update_lock_until';
const UPDATE_HEARTBEAT_KEY = 'kumoyomi_update_heartbeat';
const UPDATE_LOCK_TTL_MS = 120_000;
const HEARTBEAT_INTERVAL_MS = 12_000;

interface QueuedUpdateTarget {
  manga: MangaEntity;
  link: MangaSourceLink;
  sourceRecord: InstalledSourceRecord;
  host: string;
}

function safeHostOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).host.toLowerCase();
  } catch {
    return rawUrl;
  }
}

function interleaveBySource(targets: QueuedUpdateTarget[]): QueuedUpdateTarget[] {
  const buckets = new Map<string, QueuedUpdateTarget[]>();
  for (const item of targets) {
    const list = buckets.get(item.sourceRecord.id);
    if (list) {
      list.push(item);
    } else {
      buckets.set(item.sourceRecord.id, [item]);
    }
  }

  const queues = Array.from(buckets.values());
  const interleaved: QueuedUpdateTarget[] = [];
  let added = true;
  while (added) {
    added = false;
    for (const q of queues) {
      const next = q.shift();
      if (next) {
        interleaved.push(next);
        added = true;
      }
    }
  }
  return interleaved;
}

function getSessionStorage() {
  try {
    return browser.storage?.session ?? null;
  } catch {
    return null;
  }
}

async function acquireUpdateLock(): Promise<boolean> {
  const session = getSessionStorage();
  if (!session) return true;
  try {
    const stored = await session.get(UPDATE_LOCK_KEY);
    const lockUntil = Number(stored[UPDATE_LOCK_KEY] ?? 0);
    if (lockUntil > Date.now()) {
      return false;
    }
    await session.set({ [UPDATE_LOCK_KEY]: Date.now() + UPDATE_LOCK_TTL_MS });
    return true;
  } catch {
    return true;
  }
}

async function releaseUpdateLock(): Promise<void> {
  const session = getSessionStorage();
  if (!session) return;
  try {
    await session.remove(UPDATE_LOCK_KEY);
  } catch {
    // Ignore
  }
}

async function sendSwHeartbeat(): Promise<void> {
  const session = getSessionStorage();
  if (!session) return;
  try {
    const now = Date.now();
    await session.set({
      [UPDATE_HEARTBEAT_KEY]: now,
      [UPDATE_LOCK_KEY]: now + UPDATE_LOCK_TTL_MS,
    });
  } catch {
    // Ignore
  }
}

export async function checkLibraryUpdates(
  onProgress?: (current: number, total: number, title: string) => void,
  options?: { minHostIntervalMs?: number },
): Promise<UpdateCheckSummary> {
  const lockAcquired = await acquireUpdateLock();
  if (!lockAcquired) {
    return {
      checkedMangas: 0,
      newChaptersCount: 0,
      errors: [],
    };
  }

  try {
    const minHostIntervalMs = options?.minHostIntervalMs ?? 650;
    const settings = await getOrCreateSettings();
    const allowedStatuses =
      Array.isArray(settings.updateCheckStatuses) && settings.updateCheckStatuses.length > 0
        ? new Set(settings.updateCheckStatuses)
        : null;

    const allFavorites = await db.mangas.filter((m) => m.favorite).toArray();
    const favorites = allowedStatuses
      ? allFavorites.filter((m) => allowedStatuses.has(m.libraryStatus ?? 'reading'))
      : allFavorites;
    const sources = await db.sources.toArray();
    const sourceById = new Map(sources.map((s) => [s.id, s]));

    const targets: QueuedUpdateTarget[] = [];
    for (const manga of favorites) {
      const links = await db.mangaSources.where('mangaId').equals(manga.id).toArray();
      const link = links.find((l) => l.sourceId === manga.preferredSourceId) ?? links[0];
      if (!link) continue;
      const sourceRecord = sourceById.get(link.sourceId);
      if (!sourceRecord || !sourceRecord.enabled) continue;
      targets.push({
        manga,
        link,
        sourceRecord,
        host: safeHostOf(sourceRecord.baseUrl),
      });
    }

    const queue = interleaveBySource(targets);
    let newChaptersCount = 0;
    const errors: UpdateCheckSummary['errors'] = [];
    const lastRequestAtByHost = new Map<string, number>();
    const cfErrorBySourceId = new Map<string, CloudflareChallengeError>();
    let lastHeartbeatAt = Date.now();

    for (let i = 0; i < queue.length; i += 1) {
      if (Date.now() - lastHeartbeatAt >= HEARTBEAT_INTERVAL_MS) {
        lastHeartbeatAt = Date.now();
        await sendSwHeartbeat();
      }

      const { manga, link, sourceRecord, host } = queue[i]!;
      onProgress?.(i + 1, queue.length, manga.title);

      const existingCfError = cfErrorBySourceId.get(sourceRecord.id);
      if (existingCfError) {
        errors.push({
          mangaTitle: manga.title,
          sourceId: sourceRecord.id,
          message: existingCfError.message,
          isCloudflare: true,
          probeUrl: existingCfError.requestUrl ?? existingCfError.url,
        });
        continue;
      }

      if (minHostIntervalMs > 0) {
        const lastAt = lastRequestAtByHost.get(host);
        if (lastAt !== undefined) {
          const waitMs = minHostIntervalMs - (Date.now() - lastAt);
          if (waitMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, waitMs));
          }
        }
        lastRequestAtByHost.set(host, Date.now());
      }

      try {
        const parsedChapters = await parserEngine.getChapters(
          sourceRecord.resolvedConfig,
          link.sourceMangaUrl,
        );
        const { newlyAddedCount } = await syncSourceChapters(
          manga.id,
          sourceRecord.id,
          parsedChapters,
          { markNewIfFavorite: true },
        );
        newChaptersCount += newlyAddedCount;
      } catch (err) {
        if (err instanceof CloudflareChallengeError) {
          cfErrorBySourceId.set(sourceRecord.id, err);
          errors.push({
            mangaTitle: manga.title,
            sourceId: sourceRecord.id,
            message: err.message,
            isCloudflare: true,
            probeUrl: err.requestUrl ?? err.url,
          });
        } else {
          errors.push({
            mangaTitle: manga.title,
            sourceId: sourceRecord.id,
            message: err instanceof Error ? err.message : 'Unknown error',
            isCloudflare: false,
          });
        }
      }
    }

    const hadSuccess =
      queue.length === 0 || errors.length < queue.length || newChaptersCount > 0;
    if (hadSuccess) {
      const latestSettings = await getOrCreateSettings();
      await db.settings.put({
        ...latestSettings,
        lastGlobalUpdateCheck: Date.now(),
      });
    }

    const totalNewChapters = await db.chapters.filter((c) => c.isNew && !c.read).count();
    await notifyBadgeCount(totalNewChapters);

    return {
      checkedMangas: queue.length,
      newChaptersCount,
      errors,
    };
  } finally {
    await releaseUpdateLock();
  }
}
