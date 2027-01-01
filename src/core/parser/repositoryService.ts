import { db, hashStableId } from '@/src/core/db/db';
import { syncUnreadNewBadge } from '@/src/core/db/mangaRepository';
import { sendBackgroundMessage } from '@/src/core/extension/browserBridge';
import { recordSyncTombstone, scheduleDebouncedCloudSync } from '@/src/core/sync/syncTriggers';
import {
  BUILT_IN_KEIYOUSHI_TEMPLATES,
  FRENCH_CUSTOM_RECIPES,
} from '@/src/core/parser/keiyoushiThemes';
import {
  resolveSourceWithTemplates,
  validateRawSourceConfig,
  validateRepositoryManifest,
  validateTemplateConfig,
} from '@/src/core/parser/validator';
import type { InstalledSourceRecord, RepositoryRecord, TemplateRecord } from '@/src/core/types/manga';
import type {
  RawSourceConfig,
  SourceConfig,
  SourceTemplateConfig,
} from '@/src/core/types/source';

export const KUMOYOMI_OFFICIAL_REPO_URL =
  'https://github.com/KumoYomi-Sources/extensions-source';

export const LOCAL_IMPORTS_REPO_ID = 'repo_local_imports';
const LEGACY_LOCAL_MANUAL_REPO_ID = 'local_manual';

export interface JsonRepoCatalogEntry {
  id: string;
  name: string;
  lang: string;
  baseUrl: string;
  iconUrl?: string;
  nsfw: boolean;
  extendsId?: string;
  rawConfig: RawSourceConfig;
  resolvedConfig: SourceConfig;
}

export interface JsonRepoCatalogScanResult {
  repoId: string;
  manifestUrl: string;
  name: string;
  description?: string;
  version?: string;
  templates: TemplateRecord[];
  entries: JsonRepoCatalogEntry[];
}

export function isManualLocalRepoId(repoId: string | undefined): boolean {
  return repoId === LOCAL_IMPORTS_REPO_ID || repoId === LEGACY_LOCAL_MANUAL_REPO_ID;
}

async function buildBaseTemplateMap(): Promise<Map<string, SourceTemplateConfig>> {
  const map = new Map<string, SourceTemplateConfig>(
    Object.entries(BUILT_IN_KEIYOUSHI_TEMPLATES),
  );
  const existingTemplates = await db.templates.toArray();
  for (const t of existingTemplates) {
    map.set(t.id, t.config);
  }
  return map;
}

/**
 * Transforme une URL GitHub web (ex: https://github.com/user/repo) en URL raw index.json.
 */
export function normalizeRepositoryInputUrl(inputUrl: string): string {
  const trimmed = inputUrl.trim();
  const parsed = new URL(trimmed);

  if (parsed.hostname === 'github.com') {
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length >= 2) {
      const owner = segments[0];
      const repo = segments[1]?.replace(/\.git$/, '');
      if (segments.length === 2) {
        return `https://raw.githubusercontent.com/${owner}/${repo}/main/index.json`;
      }
      if (segments[2] === 'blob' && segments.length >= 5) {
        const branch = segments[3];
        const filePath = segments.slice(4).join('/');
        return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`;
      }
      if (segments[2] === 'tree' && segments.length >= 4) {
        const branch = segments[3];
        const dirPath = segments.slice(4).join('/');
        const suffix = dirPath ? `${dirPath}/index.json` : 'index.json';
        return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${suffix}`;
      }
    }
  }

  return trimmed;
}

async function fetchJsonResource<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) {
    throw new Error(`Unable to download ${url} (HTTP ${response.status}).`);
  }
  return (await response.json()) as T;
}

export async function syncAllSourceRulesToBackground(): Promise<void> {
  const sources = await db.sources.toArray();
  await sendBackgroundMessage({
    type: 'SYNC_SOURCE_RULES',
    sources: sources.filter((s) => s.enabled).map((s) => ({ baseUrl: s.baseUrl })),
  });
}

/**
 * Upgrades already-installed sources whose upstream domain permanently migrated
 * (e.g. bluesolo.org -> MangaDex group API) so existing users don't have to re-import manually.
 */
export async function migrateLegacyInstalledSources(): Promise<number> {
  const sources = await db.sources.toArray();
  const bluesoloRecipe = FRENCH_CUSTOM_RECIPES.bluesolo;
  if (!bluesoloRecipe) return 0;

  const updates: InstalledSourceRecord[] = [];
  const templateMap = await buildBaseTemplateMap();
  const now = Date.now();

  for (const src of sources) {
    const cleanHost = (() => {
      try {
        return new URL(src.baseUrl).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();
    const isLegacyBlueSoloHost =
      cleanHost === 'bluesolo.org' || cleanHost === 'www.bluesolo.org';
    const isBlueSoloId = src.id === 'bluesolo' || src.id === 'bluesolo-fr' || src.name.toLowerCase().includes('blue solo');
    const popularCoverTpl = src.resolvedConfig?.popular?.fields?.cover?.jsonTemplate ?? '';
    const detailCoverTpl = src.resolvedConfig?.mangaDetails?.fields?.cover?.jsonTemplate ?? '';
    const hasLowResBlueSoloCover =
      isBlueSoloId &&
      cleanHost === 'mangadex.org' &&
      (popularCoverTpl.includes('.256.jpg') || detailCoverTpl.includes('.512.jpg'));

    if (isLegacyBlueSoloHost || hasLowResBlueSoloCover) {
      const nextRaw = validateRawSourceConfig(
        bluesoloRecipe(
          {
            slug: 'bluesolo',
            id: src.id,
            name: src.name,
            lang: src.lang,
            baseUrl: src.baseUrl,
            iconUrl: src.resolvedConfig?.iconUrl ?? src.rawConfig?.iconUrl,
            nsfw: Boolean(src.resolvedConfig?.nsfw ?? src.rawConfig?.nsfw),
          },
          '',
        ),
      );
      const nextResolved = resolveSourceWithTemplates(nextRaw, templateMap);
      updates.push({
        ...src,
        baseUrl: nextResolved.baseUrl,
        extendsId: nextResolved.extends,
        rawConfig: nextRaw,
        resolvedConfig: nextResolved,
        updatedAt: now,
      });
      continue;
    }

    const isBigSolo =
      cleanHost === 'bigsolo.org' ||
      cleanHost === 'www.bigsolo.org' ||
      src.id.toLowerCase().includes('bigsolo');
    if (
      isBigSolo &&
      src.rawConfig?.search &&
      (!Array.isArray(src.rawConfig.search.clientFilterFields) ||
        src.rawConfig.search.clientFilterFields.length === 0)
    ) {
      const nextRaw: RawSourceConfig = {
        ...src.rawConfig,
        search: {
          ...src.rawConfig.search,
          clientFilterFields: ['title', 'alt_titles', 'slug', 'author'],
          clientPaginate: true,
          pageSize: 36,
        },
      };
      const nextResolved = resolveSourceWithTemplates(nextRaw, templateMap);
      updates.push({
        ...src,
        rawConfig: nextRaw,
        resolvedConfig: nextResolved,
        updatedAt: now,
      });
    }
  }

  if (updates.length > 0) {
    await db.sources.bulkPut(updates);
    await syncAllSourceRulesToBackground();
  }
  return updates.length;
}

async function fetchInBatches<T, R>(
  items: T[],
  batchSize: number,
  worker: (item: T) => Promise<R>,
  onProgress?: (done: number, total: number) => void,
): Promise<R[]> {
  const results: R[] = [];
  let done = 0;
  const total = items.length;
  onProgress?.(0, total);
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      slice.map(async (item) => {
        const res = await worker(item);
        done += 1;
        onProgress?.(done, total);
        return res;
      }),
    );
    results.push(...batchResults);
  }
  return results;
}

/**
 * Fetches and validates a KumoYomi JSON repository manifest, its templates, and all listed
 * source definitions WITHOUT installing them yet, so the user can selectively pick which
 * sources to install from the catalog UI.
 */
export async function scanJsonRepositoryCatalog(
  rawInputUrl: string,
  onProgress?: (done: number, total: number) => void,
): Promise<JsonRepoCatalogScanResult> {
  const manifestUrl = normalizeRepositoryInputUrl(rawInputUrl);
  const rawManifest = await fetchJsonResource<unknown>(manifestUrl);
  const manifest = validateRepositoryManifest(rawManifest);
  const repoId = `repo_${hashStableId(manifestUrl)}`;
  const now = Date.now();

  const templateMap = await buildBaseTemplateMap();
  const templateEntries = manifest.templates ?? [];

  const repoTemplates = await fetchInBatches(templateEntries, 6, async (entry) => {
    const rawTpl =
      typeof entry === 'string'
        ? await fetchJsonResource<unknown>(new URL(entry, manifestUrl).toString())
        : entry;
    const tpl = validateTemplateConfig(rawTpl);
    templateMap.set(tpl.id, tpl);
    return {
      id: tpl.id,
      repoId,
      config: tpl,
      updatedAt: now,
    } satisfies TemplateRecord;
  });

  const rawSources = await fetchInBatches(
    manifest.sources,
    8,
    async (entry) => {
      const rawSrc =
        typeof entry === 'string'
          ? await fetchJsonResource<unknown>(new URL(entry, manifestUrl).toString())
          : entry;
      return validateRawSourceConfig(rawSrc);
    },
    onProgress,
  );

  const entries: JsonRepoCatalogEntry[] = rawSources.map((rawSrc) => {
    const resolved = resolveSourceWithTemplates(rawSrc, templateMap);
    return {
      id: resolved.id,
      name: resolved.name,
      lang: resolved.lang,
      baseUrl: resolved.baseUrl,
      iconUrl: resolved.iconUrl,
      nsfw: Boolean(resolved.nsfw ?? rawSrc.nsfw),
      extendsId: resolved.extends,
      rawConfig: rawSrc,
      resolvedConfig: resolved,
    };
  });

  return {
    repoId,
    manifestUrl,
    name: manifest.name,
    description: manifest.description,
    version: manifest.version,
    templates: repoTemplates,
    entries,
  };
}

/**
 * Installs ONLY the selected source IDs from a scanned KumoYomi JSON repository catalog,
 * keeping any previously installed sources from the same repository intact.
 */
export async function installSelectedJsonRepoSources(
  scan: JsonRepoCatalogScanResult,
  selectedIds: string[],
  options?: { skipAlreadyInstalled?: boolean },
): Promise<{
  repo: RepositoryRecord;
  installedCount: number;
  templatesCount: number;
}> {
  const selectedSet = new Set(selectedIds);
  const chosenEntries = scan.entries.filter((entry) => selectedSet.has(entry.id));
  const now = Date.now();

  const existingSources = await db.sources.toArray();
  const existingById = new Map(existingSources.map((s) => [s.id, s]));

  const recordsToPut: InstalledSourceRecord[] = [];
  for (const entry of chosenEntries) {
    const existing = existingById.get(entry.id);
    if (options?.skipAlreadyInstalled && existing) {
      continue;
    }
    recordsToPut.push({
      id: entry.id,
      repoId: scan.repoId,
      name: entry.name,
      lang: entry.lang,
      baseUrl: entry.baseUrl,
      enabled: existing?.enabled ?? true,
      favorite: existing?.favorite ?? false,
      extendsId: entry.extendsId,
      rawConfig: entry.rawConfig,
      resolvedConfig: entry.resolvedConfig,
      updatedAt: now,
    });
  }

  const repoRecord: RepositoryRecord = {
    id: scan.repoId,
    name: scan.name,
    url: scan.manifestUrl,
    description: scan.description,
    version: scan.version,
    lastFetchedAt: now,
  };

  await db.transaction('rw', [db.repositories, db.templates, db.sources], async () => {
    await db.repositories.put(repoRecord);
    if (scan.templates.length > 0) {
      await db.templates.bulkPut(
        scan.templates.map((t) => ({ ...t, repoId: scan.repoId, updatedAt: now })),
      );
    }
    if (recordsToPut.length > 0) {
      await db.sources.bulkPut(recordsToPut);
    }
  });

  await syncAllSourceRulesToBackground();
  scheduleDebouncedCloudSync();

  return {
    repo: repoRecord,
    installedCount: recordsToPut.length,
    templatesCount: scan.templates.length,
  };
}

/**
 * Refreshes ONLY the sources already installed from a given KumoYomi JSON repository,
 * updating their configs/templates without installing unselected catalog entries.
 */
export async function refreshInstalledJsonRepoSources(
  repoId: string,
  rawInputUrl: string,
): Promise<{
  repo: RepositoryRecord;
  sourcesCount: number;
  templatesCount: number;
}> {
  const scan = await scanJsonRepositoryCatalog(rawInputUrl);
  const installedForRepo = await db.sources.where('repoId').equals(repoId).toArray();
  const installedIds = new Set(installedForRepo.map((s) => s.id));
  const idsToUpdate = scan.entries.filter((e) => installedIds.has(e.id)).map((e) => e.id);

  const res = await installSelectedJsonRepoSources(
    { ...scan, repoId },
    idsToUpdate,
    { skipAlreadyInstalled: false },
  );
  return {
    repo: res.repo,
    sourcesCount: res.installedCount,
    templatesCount: res.templatesCount,
  };
}

export async function addOrRefreshRepositoryByUrl(rawInputUrl: string): Promise<{
  repo: RepositoryRecord;
  sourcesCount: number;
  templatesCount: number;
}> {
  const scan = await scanJsonRepositoryCatalog(rawInputUrl);
  const now = Date.now();
  const existingSources = await db.sources.toArray();
  const existingEnabledById = new Map(existingSources.map((s) => [s.id, s.enabled]));
  const existingFavoriteById = new Map(existingSources.map((s) => [s.id, Boolean(s.favorite)]));

  const resolvedRecords: InstalledSourceRecord[] = scan.entries.map((entry) => ({
    id: entry.id,
    repoId: scan.repoId,
    name: entry.name,
    lang: entry.lang,
    baseUrl: entry.baseUrl,
    enabled: existingEnabledById.get(entry.id) ?? true,
    favorite: existingFavoriteById.get(entry.id) ?? false,
    extendsId: entry.extendsId,
    rawConfig: entry.rawConfig,
    resolvedConfig: entry.resolvedConfig,
    updatedAt: now,
  }));

  const repoRecord: RepositoryRecord = {
    id: scan.repoId,
    name: scan.name,
    url: scan.manifestUrl,
    description: scan.description,
    version: scan.version,
    lastFetchedAt: now,
  };

  await db.transaction('rw', [db.repositories, db.templates, db.sources], async () => {
    await db.repositories.put(repoRecord);
    if (scan.templates.length > 0) {
      await db.templates.bulkPut(scan.templates);
    }
    const oldRepoSources = await db.sources.where('repoId').equals(scan.repoId).primaryKeys();
    if (oldRepoSources.length > 0) {
      await db.sources.bulkDelete(oldRepoSources);
    }
    if (resolvedRecords.length > 0) {
      await db.sources.bulkPut(resolvedRecords);
    }
  });

  await syncAllSourceRulesToBackground();

  return {
    repo: repoRecord,
    sourcesCount: resolvedRecords.length,
    templatesCount: scan.templates.length,
  };
}

/**
 * Permet d'importer un fichier JSON local : soit un manifeste complet (index.json),
 * soit un modèle (_templates/*.json), soit une source seule.
 */
export async function importLocalJsonConfig(
  rawJsonText: string,
  label = 'Import local',
): Promise<{ message: string }> {
  const parsed: unknown = JSON.parse(rawJsonText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('The JSON file must contain a valid object.');
  }

  const obj = parsed as Record<string, unknown>;
  const now = Date.now();
  const localRepoId = LOCAL_IMPORTS_REPO_ID;

  const templateMap = await buildBaseTemplateMap();

  // Cas 1 : Manifeste complet (contient un tableau "sources")
  if (Array.isArray(obj.sources)) {
    const manifest = validateRepositoryManifest(obj);
    const repoId = `repo_local_${hashStableId(manifest.name)}`;
    const templatesAdded: TemplateRecord[] = [];

    for (const entry of manifest.templates ?? []) {
      if (typeof entry === 'string') {
        throw new Error(
          `Local import: template "${entry}" is an external relative path; use a self-contained index.json or import the template file separately.`,
        );
      }
      const tpl = validateTemplateConfig(entry);
      templateMap.set(tpl.id, tpl);
      templatesAdded.push({ id: tpl.id, repoId, config: tpl, updatedAt: now });
    }

    const sourcesAdded: InstalledSourceRecord[] = [];
    for (const entry of manifest.sources) {
      if (typeof entry === 'string') {
        throw new Error(
          `Local import: source "${entry}" is an external relative path; add the repository by URL or import the source files directly.`,
        );
      }
      const rawSrc = validateRawSourceConfig(entry);
      const resolved = resolveSourceWithTemplates(rawSrc, templateMap);
      sourcesAdded.push({
        id: resolved.id,
        repoId,
        name: resolved.name,
        lang: resolved.lang,
        baseUrl: resolved.baseUrl,
        enabled: true,
        extendsId: resolved.extends,
        rawConfig: rawSrc,
        resolvedConfig: resolved,
        updatedAt: now,
      });
    }

    await db.transaction('rw', [db.repositories, db.templates, db.sources], async () => {
      await db.repositories.put({
        id: repoId,
        name: manifest.name,
        url: `local://${label}`,
        description: manifest.description,
        version: manifest.version,
        lastFetchedAt: now,
      });
      if (templatesAdded.length) await db.templates.bulkPut(templatesAdded);
      if (sourcesAdded.length) await db.sources.bulkPut(sourcesAdded);
    });

    await syncAllSourceRulesToBackground();
    return {
      message: `${sourcesAdded.length} source(s) and ${templatesAdded.length} template(s) imported from "${manifest.name}".`,
    };
  }

  // Cas 2 : Source individuelle (contient "baseUrl")
  if (typeof obj.baseUrl === 'string') {
    const rawSrc = validateRawSourceConfig(obj);
    const resolved = resolveSourceWithTemplates(rawSrc, templateMap);

    await db.transaction('rw', [db.repositories, db.sources], async () => {
      const localRepo = await db.repositories.get(localRepoId);
      if (!localRepo) {
        await db.repositories.put({
          id: localRepoId,
          name: 'Manually imported sources',
          url: 'local://manual',
          lastFetchedAt: now,
        });
      }
      await db.sources.put({
        id: resolved.id,
        repoId: localRepoId,
        name: resolved.name,
        lang: resolved.lang,
        baseUrl: resolved.baseUrl,
        enabled: true,
        extendsId: resolved.extends,
        rawConfig: rawSrc,
        resolvedConfig: resolved,
        updatedAt: now,
      });
    });

    await syncAllSourceRulesToBackground();
    return { message: `Source "${resolved.name}" imported successfully.` };
  }

  // Cas 3 : Modèle seul (_templates/*.json)
  const tpl = validateTemplateConfig(obj);
  await db.templates.put({
    id: tpl.id,
    repoId: localRepoId,
    config: tpl,
    updatedAt: now,
  });
  return { message: `Template "${tpl.id}" imported successfully.` };
}

async function deleteOfflineForSources(sourceIds: string[]): Promise<void> {
  for (const sourceId of sourceIds) {
    const cachedChapters = await db.offlineChapters
      .where('sourceId')
      .equals(sourceId)
      .primaryKeys();
    for (const chapterId of cachedChapters) {
      await db.chapterPageBlobs.where('chapterId').equals(chapterId).delete();
      await db.offlineChapters.delete(chapterId);
    }
  }
}

export async function removeRepository(repoId: string): Promise<void> {
  const deletedSourceIds: string[] = [];
  await db.transaction(
    'rw',
    [db.repositories, db.templates, db.sources, db.offlineChapters, db.chapterPageBlobs],
    async () => {
      await db.repositories.delete(repoId);
      const tIds = await db.templates.where('repoId').equals(repoId).primaryKeys();
      if (tIds.length) await db.templates.bulkDelete(tIds);
      const sIds = await db.sources.where('repoId').equals(repoId).primaryKeys();
      if (sIds.length) {
        deletedSourceIds.push(...sIds);
        await db.sources.bulkDelete(sIds);
        await deleteOfflineForSources(sIds);
      }
    },
  );
  await recordSyncTombstone('repositories', repoId);
  if (deletedSourceIds.length > 0) {
    await recordSyncTombstone('sources', deletedSourceIds);
  }
  await syncAllSourceRulesToBackground();
  void syncUnreadNewBadge().catch(() => {});
  scheduleDebouncedCloudSync();
}

export async function removeSource(sourceId: string): Promise<void> {
  let deletedRepoId: string | null = null;
  await db.transaction(
    'rw',
    [db.repositories, db.templates, db.sources, db.offlineChapters, db.chapterPageBlobs],
    async () => {
      const existing = await db.sources.get(sourceId);
      await db.sources.delete(sourceId);
      await deleteOfflineForSources([sourceId]);
      if (existing?.repoId && isManualLocalRepoId(existing.repoId)) {
        const repoId = existing.repoId;
        const [remSources, remTemplates] = await Promise.all([
          db.sources.where('repoId').equals(repoId).count(),
          db.templates.where('repoId').equals(repoId).count(),
        ]);
        if (remSources === 0 && remTemplates === 0) {
          await db.repositories.delete(repoId);
          deletedRepoId = repoId;
        }
      }
    },
  );
  await recordSyncTombstone('sources', sourceId);
  if (deletedRepoId) {
    await recordSyncTombstone('repositories', deletedRepoId);
  }
  await syncAllSourceRulesToBackground();
  void syncUnreadNewBadge().catch(() => {});
  scheduleDebouncedCloudSync();
}

export async function setSourceEnabled(sourceId: string, enabled: boolean): Promise<void> {
  await db.sources.update(sourceId, { enabled, updatedAt: Date.now() });
  await syncAllSourceRulesToBackground();
  scheduleDebouncedCloudSync();
}

export async function setSourceFavorite(sourceId: string, favorite: boolean): Promise<void> {
  await db.sources.update(sourceId, { favorite, updatedAt: Date.now() });
  scheduleDebouncedCloudSync();
}
