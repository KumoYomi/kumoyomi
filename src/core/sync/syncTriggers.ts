import { db, getOrCreateSettings } from '@/src/core/db/db';
import { normalizeTombstones } from '@/src/core/sync/syncMerge';
import type { SyncTombstones } from '@/src/core/types/manga';

const DEBOUNCED_SYNC_DELAY_MS = 20_000;
let debouncedSyncTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Records deletion timestamps so 2-way cloud sync propagates deletions across devices
 * instead of resurrecting deleted items from another PC.
 */
export async function recordSyncTombstone(
  kind: keyof SyncTombstones,
  ids: string | string[],
): Promise<void> {
  const idList = Array.isArray(ids) ? ids : [ids];
  if (idList.length === 0) return;

  try {
    const now = Date.now();
    const settings = await getOrCreateSettings();
    const tombstones = normalizeTombstones(settings.syncTombstones, now);
    const bucket = { ...tombstones[kind] };
    for (const id of idList) {
      if (id) bucket[id] = now;
    }
    await db.settings.put({
      ...settings,
      syncTombstones: {
        ...tombstones,
        [kind]: bucket,
      },
    });
  } catch {
    // Never block local operations if tombstone persistence fails
  }
}

/**
 * Schedules a quiet debounced cloud sync after local mutations (favorites, reading progress,
 * sources, categories, settings) when Google Drive auto-sync is connected & enabled.
 */
export function scheduleDebouncedCloudSync(): void {
  if (typeof window === 'undefined') return;
  if (debouncedSyncTimer !== null) {
    clearTimeout(debouncedSyncTimer);
  }
  debouncedSyncTimer = setTimeout(() => {
    debouncedSyncTimer = null;
    void (async () => {
      try {
        const settings = await getOrCreateSettings();
        const cfg = settings.googleDriveSync;
        if (!cfg?.connected || !cfg.autoSync) return;
        const { syncWithGoogleDrive } = await import('@/src/core/sync/googleDriveSync');
        await syncWithGoogleDrive({ mode: 'merge', interactive: false });
      } catch {
        // Silent background sync failures are reflected via googleDriveSync.lastSyncStatus
      }
    })();
  }, DEBOUNCED_SYNC_DELAY_MS);
}
