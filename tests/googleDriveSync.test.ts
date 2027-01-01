import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportBackupPayload } from '@/src/core/db/backup';
import { DEFAULT_APP_SETTINGS, db } from '@/src/core/db/db';
import {
  buildGoogleOAuthUrl,
  DEFAULT_GOOGLE_DRIVE_CLIENT_ID,
  GOOGLE_DRIVE_SCOPES,
  GoogleDriveAuthError,
  parseGoogleOAuthRedirectUrl,
  resolveEffectiveGoogleClientId,
} from '@/src/core/sync/googleAuth';
import {
  downloadDriveSyncFile,
  findDriveSyncFile,
  GOOGLE_DRIVE_SYNC_FILENAME,
  uploadDriveSyncFile,
} from '@/src/core/sync/googleDriveClient';
import {
  createEmptyTombstones,
  extractSyncableSettings,
  mergeSyncPayloads,
  parseSyncPayload,
} from '@/src/core/sync/syncMerge';
import type {
  ChapterEntity,
  InstalledSourceRecord,
  KumoYomiSyncPayload,
  MangaEntity,
  MangaSourceLink,
  ReadingHistoryEntry,
  RepositoryRecord,
  TemplateRecord,
} from '@/src/core/types/manga';

function makeRepo(id: string, lastFetchedAt = 1000): RepositoryRecord {
  return {
    id,
    name: `Repo ${id}`,
    url: `https://example.com/${id}/index.json`,
    lastFetchedAt,
  };
}

function makeTemplate(id: string, repoId: string, updatedAt = 1000): TemplateRecord {
  return {
    id,
    repoId,
    config: { id } as TemplateRecord['config'],
    updatedAt,
  };
}

function makeSource(id: string, repoId: string, updatedAt = 1000): InstalledSourceRecord {
  return {
    id,
    repoId,
    name: `Source ${id}`,
    lang: 'fr',
    baseUrl: `https://${id}.example.com`,
    enabled: true,
    rawConfig: {
      id,
      name: `Source ${id}`,
      lang: 'fr',
      baseUrl: `https://${id}.example.com`,
    } as InstalledSourceRecord['rawConfig'],
    resolvedConfig: {
      id,
      name: `Source ${id}`,
      lang: 'fr',
      baseUrl: `https://${id}.example.com`,
    } as InstalledSourceRecord['resolvedConfig'],
    updatedAt,
  };
}

function makeManga(overrides: Partial<MangaEntity> & { id: string }): MangaEntity {
  return {
    normalizedKey: overrides.id,
    title: `Title ${overrides.id}`,
    altTitles: [],
    publicationStatus: 'ongoing',
    genres: [],
    favorite: true,
    libraryStatus: 'reading',
    categories: [],
    preferredSourceId: 's1',
    unreadCount: 0,
    addedAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeLink(mangaId: string, sourceId: string, lastSyncedAt = 1000): MangaSourceLink {
  return {
    id: `ms_${mangaId}_${sourceId}`,
    mangaId,
    sourceId,
    sourceMangaUrl: `https://${sourceId}.example.com/manga/${mangaId}`,
    sourceTitle: `Title ${mangaId}`,
    lastSyncedAt,
  };
}

function makeChapter(overrides: Partial<ChapterEntity> & { id: string }): ChapterEntity {
  return {
    mangaId: 'm1',
    sourceId: 's1',
    sourceChapterUrl: `https://s1.example.com/ch/${overrides.id}`,
    title: `Chapter ${overrides.id}`,
    chapterNumber: 1,
    orderIndex: 0,
    read: false,
    lastPageRead: 0,
    totalPages: 20,
    isNew: false,
    fetchedAt: 1000,
    ...overrides,
  };
}

function makeHistory(overrides: Partial<ReadingHistoryEntry> & { id: string }): ReadingHistoryEntry {
  return {
    mangaId: 'm1',
    chapterId: 'c1',
    sourceId: 's1',
    mangaTitle: 'Title m1',
    chapterTitle: 'Chapter c1',
    pageIndex: 0,
    totalPages: 20,
    readAt: 1000,
    ...overrides,
  };
}

function makePayload(overrides: Partial<KumoYomiSyncPayload> = {}): KumoYomiSyncPayload {
  return {
    schemaVersion: 2,
    syncedAt: 5000,
    deviceId: 'dev_local',
    appVersion: '0.6.0',
    repositories: [],
    templates: [],
    sources: [],
    mangas: [],
    mangaSources: [],
    chapters: [],
    history: [],
    settings: extractSyncableSettings(DEFAULT_APP_SETTINGS),
    tombstones: createEmptyTombstones(),
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Google OAuth helpers (googleAuth)', () => {
  it('ships a built-in public Google OAuth Client ID and supports optional override', () => {
    expect(DEFAULT_GOOGLE_DRIVE_CLIENT_ID.endsWith('.apps.googleusercontent.com')).toBe(true);
    expect(resolveEffectiveGoogleClientId('')).toBe(DEFAULT_GOOGLE_DRIVE_CLIENT_ID);
    expect(resolveEffectiveGoogleClientId('   ')).toBe(DEFAULT_GOOGLE_DRIVE_CLIENT_ID);
    expect(resolveEffectiveGoogleClientId('custom-id.apps.googleusercontent.com')).toBe(
      'custom-id.apps.googleusercontent.com',
    );
  });

  it('builds interactive OAuth URL with select_account consent prompt and required scopes', () => {
    const urlStr = buildGoogleOAuthUrl({
      clientId: '12345.apps.googleusercontent.com',
      redirectUri: 'https://abcdef.chromiumapp.org/',
      state: 'state_xyz',
      interactive: true,
      loginHint: 'ignored@example.com',
    });

    const parsed = new URL(urlStr);
    expect(parsed.origin + parsed.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(parsed.searchParams.get('client_id')).toBe('12345.apps.googleusercontent.com');
    expect(parsed.searchParams.get('redirect_uri')).toBe('https://abcdef.chromiumapp.org/');
    expect(parsed.searchParams.get('response_type')).toBe('token');
    expect(parsed.searchParams.get('scope')).toBe(GOOGLE_DRIVE_SCOPES.join(' '));
    expect(parsed.searchParams.get('state')).toBe('state_xyz');
    expect(parsed.searchParams.get('include_granted_scopes')).toBe('true');
    expect(parsed.searchParams.get('prompt')).toBe('select_account consent');
    expect(parsed.searchParams.get('login_hint')).toBeNull();
  });

  it('builds silent OAuth URL with prompt=none and optional login_hint', () => {
    const withHint = new URL(
      buildGoogleOAuthUrl({
        clientId: '12345.apps.googleusercontent.com',
        redirectUri: 'https://abcdef.extensions.allizom.org/',
        state: 'state_silent',
        interactive: false,
        loginHint: 'reader@example.com',
      }),
    );
    expect(withHint.searchParams.get('prompt')).toBe('none');
    expect(withHint.searchParams.get('login_hint')).toBe('reader@example.com');

    const withoutHint = new URL(
      buildGoogleOAuthUrl({
        clientId: '12345.apps.googleusercontent.com',
        redirectUri: 'https://abcdef.extensions.allizom.org/',
        state: 'state_silent_2',
        interactive: false,
      }),
    );
    expect(withoutHint.searchParams.get('prompt')).toBe('none');
    expect(withoutHint.searchParams.get('login_hint')).toBeNull();
  });

  it('parses valid OAuth redirect URL fragment and handles errors', () => {
    const ok = parseGoogleOAuthRedirectUrl(
      'https://abcdef.chromiumapp.org/#access_token=ya29.test_token&token_type=Bearer&expires_in=3599&state=abc123',
      'abc123',
    );
    expect(ok).toEqual({ accessToken: 'ya29.test_token', expiresInSec: 3599 });

    // State mismatch
    try {
      parseGoogleOAuthRedirectUrl(
        'https://abcdef.chromiumapp.org/#access_token=ya29.test_token&state=wrong',
        'expected',
      );
      expect.unreachable('Expected state mismatch error');
    } catch (err) {
      expect(err).toBeInstanceOf(GoogleDriveAuthError);
      expect((err as GoogleDriveAuthError).code).toBe('oauth_error');
    }

    // User cancelled (access_denied)
    try {
      parseGoogleOAuthRedirectUrl(
        'https://abcdef.chromiumapp.org/#error=access_denied&state=abc123',
        'abc123',
      );
      expect.unreachable('Expected cancelled error');
    } catch (err) {
      expect(err).toBeInstanceOf(GoogleDriveAuthError);
      expect((err as GoogleDriveAuthError).code).toBe('cancelled');
    }

    // Missing drive.appdata scope (user unchecked granular Google Drive checkbox)
    try {
      parseGoogleOAuthRedirectUrl(
        'https://abcdef.chromiumapp.org/#access_token=ya29.email_only&scope=https://www.googleapis.com/auth/userinfo.email&state=abc123',
        'abc123',
      );
      expect.unreachable('Expected missing_scope error');
    } catch (err) {
      expect(err).toBeInstanceOf(GoogleDriveAuthError);
      expect((err as GoogleDriveAuthError).code).toBe('missing_scope');
    }

    // Valid token with drive.appdata scope included
    const withScopes = parseGoogleOAuthRedirectUrl(
      'https://abcdef.chromiumapp.org/#access_token=ya29.ok&scope=https://www.googleapis.com/auth/userinfo.email%20https://www.googleapis.com/auth/drive.appdata&expires_in=3600&state=abc123',
      'abc123',
    );
    expect(withScopes).toEqual({ accessToken: 'ya29.ok', expiresInSec: 3600 });

    // Silent refresh requires interaction
    for (const errCode of ['interaction_required', 'login_required', 'consent_required']) {
      try {
        parseGoogleOAuthRedirectUrl(
          `https://abcdef.chromiumapp.org/#error=${errCode}&state=abc123`,
          'abc123',
        );
        expect.unreachable(`Expected needs_reauth error for ${errCode}`);
      } catch (err) {
        expect(err).toBeInstanceOf(GoogleDriveAuthError);
        expect((err as GoogleDriveAuthError).code).toBe('needs_reauth');
      }
    }
  });
});

describe('2-way sync merge engine (syncMerge)', () => {
  it('preserves read=true and maximum lastPageRead across two devices and recalculates unreadCount', () => {
    const mangaA = makeManga({ id: 'm1', unreadCount: 2, updatedAt: 2000 });
    const mangaB = makeManga({ id: 'm1', unreadCount: 2, updatedAt: 2500 });
    const link = makeLink('m1', 's1', 2000);

    const local = makePayload({
      syncedAt: 3000,
      mangas: [mangaA],
      mangaSources: [link],
      chapters: [
        makeChapter({
          id: 'c1',
          chapterNumber: 1,
          read: true,
          isNew: false,
          lastPageRead: 19,
          totalPages: 20,
          fetchedAt: 2000,
        }),
        makeChapter({
          id: 'c2',
          chapterNumber: 2,
          read: false,
          isNew: true,
          lastPageRead: 4,
          totalPages: 24,
          fetchedAt: 2000,
        }),
        makeChapter({
          id: 'c3',
          chapterNumber: 3,
          read: false,
          isNew: true,
          lastPageRead: 0,
          totalPages: 22,
          fetchedAt: 2000,
        }),
      ],
    });

    const remote = makePayload({
      deviceId: 'dev_remote',
      syncedAt: 3500,
      mangas: [mangaB],
      mangaSources: [link],
      chapters: [
        makeChapter({
          id: 'c1',
          chapterNumber: 1,
          read: false,
          isNew: true,
          lastPageRead: 5,
          totalPages: 20,
          fetchedAt: 2500,
        }),
        makeChapter({
          id: 'c2',
          chapterNumber: 2,
          read: true,
          isNew: false,
          lastPageRead: 24,
          totalPages: 24,
          fetchedAt: 2500,
        }),
        makeChapter({
          id: 'c3',
          chapterNumber: 3,
          read: false,
          isNew: true,
          lastPageRead: 11,
          totalPages: 25,
          fetchedAt: 2500,
        }),
      ],
    });

    const { merged, changedLocal, changedRemote } = mergeSyncPayloads(local, remote, 4000);
    expect(changedLocal).toBe(true);
    expect(changedRemote).toBe(true);

    const byId = new Map(merged.chapters.map((c) => [c.id, c]));
    expect(byId.get('c1')?.read).toBe(true);
    expect(byId.get('c1')?.isNew).toBe(false);
    expect(byId.get('c1')?.lastPageRead).toBe(19);

    expect(byId.get('c2')?.read).toBe(true);
    expect(byId.get('c2')?.isNew).toBe(false);
    expect(byId.get('c2')?.lastPageRead).toBe(24);

    expect(byId.get('c3')?.read).toBe(false);
    expect(byId.get('c3')?.lastPageRead).toBe(11);
    expect(byId.get('c3')?.totalPages).toBe(25);

    // Only c3 remains unread
    expect(merged.mangas[0]?.unreadCount).toBe(1);
  });

  it('propagates deletion tombstones across devices and resurrects items re-added with newer timestamps', () => {
    const now = 10_000;
    const local = makePayload({
      syncedAt: now,
      repositories: [makeRepo('r_resurrected', 9500)],
      sources: [makeSource('s_resurrected', 'r_resurrected', 9500)],
      mangas: [makeManga({ id: 'm_resurrected', updatedAt: 9500 })],
      history: [makeHistory({ id: 'h_resurrected', readAt: 9500 })],
      tombstones: {
        repositories: { r_deleted: 8000 },
        sources: { s_deleted: 8000 },
        mangas: { m_deleted: 8000 },
        history: { h_deleted: 8000 },
      },
    });

    const remote = makePayload({
      deviceId: 'dev_remote',
      syncedAt: 9000,
      repositories: [makeRepo('r_deleted', 5000), makeRepo('r_resurrected', 5000)],
      templates: [makeTemplate('t_of_deleted', 'r_deleted', 5000)],
      sources: [
        makeSource('s_deleted', 'r_deleted', 5000),
        makeSource('s_resurrected', 'r_resurrected', 5000),
      ],
      mangas: [
        makeManga({ id: 'm_deleted', updatedAt: 5000 }),
        makeManga({ id: 'm_resurrected', updatedAt: 5000 }),
      ],
      mangaSources: [makeLink('m_deleted', 's_deleted', 5000)],
      chapters: [makeChapter({ id: 'c_of_deleted', mangaId: 'm_deleted', fetchedAt: 5000 })],
      history: [
        makeHistory({ id: 'h_deleted', readAt: 5000 }),
        makeHistory({ id: 'h_resurrected', readAt: 5000 }),
      ],
      tombstones: {
        repositories: { r_resurrected: 7000 },
        sources: { s_resurrected: 7000 },
        mangas: { m_resurrected: 7000 },
        history: { h_resurrected: 7000 },
      },
    });

    const { merged } = mergeSyncPayloads(local, remote, now);

    // Deleted items stay deleted (including cascading templates/links/chapters)
    expect(merged.repositories.map((r) => r.id)).toEqual(['r_resurrected']);
    expect(merged.templates).toEqual([]);
    expect(merged.sources.map((s) => s.id)).toEqual(['s_resurrected']);
    expect(merged.mangas.map((m) => m.id)).toEqual(['m_resurrected']);
    expect(merged.mangaSources).toEqual([]);
    expect(merged.chapters).toEqual([]);
    expect(merged.history.map((h) => h.id)).toEqual(['h_resurrected']);
  });

  it('is idempotent: changedLocal and changedRemote are both false when already in sync', () => {
    const repo = makeRepo('r1', 1000);
    const src = makeSource('s1', 'r1', 1000);
    const manga = makeManga({ id: 'm1', unreadCount: 1, genres: ['Action'], categories: ['Shonen'] });
    const link = makeLink('m1', 's1', 1000);
    const ch = makeChapter({ id: 'c1', read: false });

    const local = makePayload({
      syncedAt: 5000,
      deviceId: 'dev_a',
      repositories: [repo],
      sources: [src],
      mangas: [manga],
      mangaSources: [link],
      chapters: [ch],
    });

    const remote = makePayload({
      syncedAt: 6000,
      deviceId: 'dev_b',
      repositories: [{ ...repo }],
      sources: [{ ...src }],
      mangas: [{ ...manga }],
      mangaSources: [{ ...link }],
      chapters: [{ ...ch }],
    });

    const first = mergeSyncPayloads(local, remote, 7000);
    expect(first.changedLocal).toBe(false);
    expect(first.changedRemote).toBe(false);

    // Second pass after merging also reports zero diffs
    const second = mergeSyncPayloads(first.merged, { ...first.merged, deviceId: 'dev_b' }, 8000);
    expect(second.changedLocal).toBe(false);
    expect(second.changedRemote).toBe(false);
  });

  it('unions categories and genres, lets newer syncedAt settings win, and excludes device-local fields', () => {
    const syncable = extractSyncableSettings({
      ...DEFAULT_APP_SETTINGS,
      themeMode: 'paper',
      lastGlobalUpdateCheck: 999999,
      lastBackgroundUpdateEvent: {
        timestamp: 999,
        newChaptersCount: 3,
        checkedMangas: 10,
        cfBlockedSourceIds: [],
        failedCount: 0,
      },
      googleDriveSync: {
        connected: true,
        accountEmail: 'secret@example.com',
        autoSync: true,
        syncIntervalMinutes: 30,
        remoteFileId: 'drive_123',
      },
      syncTombstones: {
        repositories: { r1: 123 },
        sources: {},
        mangas: {},
        history: {},
      },
    });

    expect(syncable.themeMode).toBe('paper');
    expect('googleDriveSync' in syncable).toBe(false);
    expect('syncTombstones' in syncable).toBe(false);
    expect('lastGlobalUpdateCheck' in syncable).toBe(false);
    expect('lastBackgroundUpdateEvent' in syncable).toBe(false);

    const local = makePayload({
      syncedAt: 2000,
      mangas: [
        makeManga({
          id: 'm1',
          genres: ['Action', 'Adventure'],
          categories: ['Favorites'],
          altTitles: ['OP'],
          updatedAt: 2000,
        }),
      ],
      settings: extractSyncableSettings({
        ...DEFAULT_APP_SETTINGS,
        themeMode: 'midnight',
        webtoonWidth: 800,
        customCategories: ['Favorites', 'Weekly'],
      }),
    });

    const remote = makePayload({
      deviceId: 'dev_remote',
      syncedAt: 5000,
      mangas: [
        makeManga({
          id: 'm1',
          genres: ['Adventure', 'Comedy'],
          categories: ['Reading Now'],
          altTitles: ['One Piece'],
          updatedAt: 3000,
        }),
      ],
      settings: extractSyncableSettings({
        ...DEFAULT_APP_SETTINGS,
        themeMode: 'paper',
        webtoonWidth: 1040,
        customCategories: ['Weekly', 'Completed'],
      }),
    });

    const { merged } = mergeSyncPayloads(local, remote, 6000);
    expect(merged.mangas[0]?.genres).toEqual(['Action', 'Adventure', 'Comedy']);
    expect(merged.mangas[0]?.categories).toEqual(['Favorites', 'Reading Now']);
    expect(merged.mangas[0]?.altTitles).toEqual(['OP', 'One Piece']);
    expect(merged.settings.themeMode).toBe('paper');
    expect(merged.settings.webtoonWidth).toBe(1040);
    expect(merged.settings.customCategories).toEqual(['Favorites', 'Weekly', 'Completed']);
  });

  it('sanitizes unsafe URLs when parsing remote sync payloads', () => {
    const payload = parseSyncPayload(
      JSON.stringify({
        schemaVersion: 2,
        syncedAt: 1234,
        repositories: [
          makeRepo('r_ok', 100),
          { id: 'r_bad', name: 'Bad', url: 'javascript:alert(1)', lastFetchedAt: 100 },
        ],
        sources: [
          makeSource('s_ok', 'r_ok', 100),
          { ...makeSource('s_bad', 'r_ok', 100), baseUrl: 'data:text/html,xss' },
        ],
      }),
    );

    expect(payload.repositories.map((r) => r.id)).toEqual(['r_ok']);
    expect(payload.sources.map((s) => s.id)).toEqual(['s_ok']);
  });
});

describe('Google Drive REST v3 appDataFolder client (googleDriveClient)', () => {
  it('finds existing sync file or returns null when absent', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          files: [
            {
              id: 'file_abc',
              name: GOOGLE_DRIVE_SYNC_FILENAME,
              modifiedTime: '2026-12-31T10:00:00.000Z',
              size: '4096',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const found = await findDriveSyncFile('tok_1');
    expect(found).toEqual({
      id: 'file_abc',
      name: GOOGLE_DRIVE_SYNC_FILENAME,
      modifiedTime: '2026-12-31T10:00:00.000Z',
      sizeBytes: 4096,
    });
    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    expect(String(calledUrl)).toContain('spaces=appDataFolder');
    expect((calledInit?.headers as Record<string, string>).Authorization).toBe('Bearer tok_1');

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ files: [] }), { status: 200 }),
    );
    expect(await findDriveSyncFile('tok_1')).toBeNull();
  });

  it('downloads sync file JSON content via alt=media', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('{"schemaVersion":2}', { status: 200 }),
    );

    const text = await downloadDriveSyncFile('tok_2', 'file_xyz');
    expect(text).toBe('{"schemaVersion":2}');
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      'https://www.googleapis.com/drive/v3/files/file_xyz?alt=media',
    );
  });

  it('uploads via multipart POST when new, PATCH when existing, and falls back to POST on 404', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    // 1. Create new file via multipart POST
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'created_1',
          name: GOOGLE_DRIVE_SYNC_FILENAME,
          size: '123',
        }),
        { status: 200 },
      ),
    );
    const created = await uploadDriveSyncFile('tok_3', '{"hello":"world"}');
    expect(created.id).toBe('created_1');
    expect(created.sizeBytes).toBe(123);
    const [postUrl, postInit] = fetchMock.mock.calls[0]!;
    expect(String(postUrl)).toContain('uploadType=multipart');
    expect(postInit?.method).toBe('POST');
    expect(String((postInit?.headers as Record<string, string>)['Content-Type'])).toContain(
      'multipart/related; boundary=',
    );
    expect(String(postInit?.body)).toContain('"parents":["appDataFolder"]');
    expect(String(postInit?.body)).toContain('{"hello":"world"}');

    // 2. Update existing file via media PATCH
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'created_1',
          name: GOOGLE_DRIVE_SYNC_FILENAME,
          size: '456',
        }),
        { status: 200 },
      ),
    );
    const updated = await uploadDriveSyncFile('tok_3', '{"updated":true}', 'created_1');
    expect(updated.id).toBe('created_1');
    expect(updated.sizeBytes).toBe(456);
    const [patchUrl, patchInit] = fetchMock.mock.calls[1]!;
    expect(String(patchUrl)).toContain('/files/created_1?uploadType=media');
    expect(patchInit?.method).toBe('PATCH');
    expect(patchInit?.body).toBe('{"updated":true}');

    // 3. Existing file returns 404 -> falls back to multipart POST
    fetchMock.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: 'recreated_2',
          name: GOOGLE_DRIVE_SYNC_FILENAME,
          size: '789',
        }),
        { status: 200 },
      ),
    );
    const recreated = await uploadDriveSyncFile('tok_3', '{"recreated":true}', 'deleted_id');
    expect(recreated.id).toBe('recreated_2');
    expect(fetchMock.mock.calls[2]![1]?.method).toBe('PATCH');
    expect(fetchMock.mock.calls[3]![1]?.method).toBe('POST');
  });

  it('throws GoogleDriveAuthError(needs_reauth) on HTTP 401 across Drive calls', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('Unauthorized', { status: 401 }));

    await expect(findDriveSyncFile('expired')).rejects.toMatchObject({
      name: 'GoogleDriveAuthError',
      code: 'needs_reauth',
    });

    await expect(downloadDriveSyncFile('expired', 'f1')).rejects.toMatchObject({
      name: 'GoogleDriveAuthError',
      code: 'needs_reauth',
    });

    await expect(uploadDriveSyncFile('expired', '{}', 'f1')).rejects.toMatchObject({
      name: 'GoogleDriveAuthError',
      code: 'needs_reauth',
    });
  });

  it('detects HTTP 403 insufficient scope as missing_scope and surfaces Google error details', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              message: 'Request had insufficient authentication scopes.',
              status: 'PERMISSION_DENIED',
              details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
            },
          }),
          { status: 403 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 403,
              message: 'Google Drive API has not been used in project before.',
              errors: [{ reason: 'accessNotConfigured' }],
            },
          }),
          { status: 403 },
        ),
      );

    await expect(findDriveSyncFile('email_only_tok')).rejects.toMatchObject({
      name: 'GoogleDriveAuthError',
      code: 'missing_scope',
    });

    await expect(findDriveSyncFile('other_tok')).rejects.toThrow(
      /Google Drive API has not been used in project before/,
    );
  });
});

describe('manual backup export safety', () => {
  it('omits googleDriveSync runtime state when exporting a manual backup', async () => {
    vi.spyOn(db.repositories, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.templates, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.sources, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.mangas, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.mangaSources, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.chapters, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.history, 'toArray').mockResolvedValue([]);
    vi.spyOn(db.settings, 'get').mockResolvedValue({
      ...DEFAULT_APP_SETTINGS,
      googleDriveSync: {
        connected: true,
        accountEmail: 'user@example.com',
        autoSync: true,
        syncIntervalMinutes: 30,
        remoteFileId: 'drive_file_1',
        lastSyncStatus: 'ok',
      },
    });

    const exported = await exportBackupPayload();
    expect(exported.schemaVersion).toBe(1);
    expect(exported.settings.id).toBe('default');
    expect(exported.settings.googleDriveSync).toBeUndefined();
  });
});
