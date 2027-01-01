import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/src/core/sync/googleAuth', () => {
  class GoogleDriveAuthError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = 'GoogleDriveAuthError';
      this.code = code;
    }
  }
  return { GoogleDriveAuthError };
});

import { GoogleDriveAuthError } from '@/src/core/sync/googleAuth';
import {
  GOOGLE_DRIVE_PORTABLE_ANDROID_FILENAME,
  GOOGLE_DRIVE_PORTABLE_BROWSER_FILENAME,
  GOOGLE_DRIVE_PORTABLE_MAX_BYTES,
  GOOGLE_DRIVE_SYNC_FILENAME,
  downloadDriveSyncFile,
  findDriveSyncFile,
  readAndroidLibrary,
  sendBrowserLibrary,
  uploadDriveSyncFile,
} from '@/src/core/sync/googleDriveClient';

const ACCESS_TOKEN = 'test-oauth-access-token-do-not-leak';
const EIGHT_MIB = 8 * 1024 * 1024;

const SAMPLE_PORTABLE_JSON = JSON.stringify({
  format: 'kumoyomi.library',
  version: 1,
  platform: 'browser',
  exportedAt: 1735689600000,
  items: [
    {
      url: 'https://example.org/series/alpha',
      title: 'Alpha Series',
      favorite: true,
      categories: ['Reading'],
      updatedAt: 1735689600000,
      progress: {
        url: 'https://example.org/series/alpha/ch-1',
        number: 1,
        pageIndex: 0,
        totalPages: 20,
        readAt: 1735689600000,
      },
    },
  ],
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
  });
}

function streamFromChunks(
  chunks: Uint8Array[],
  options?: { status?: number; headers?: Record<string, string>; onPull?: (index: number) => void; onCancel?: () => void },
): Response {
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      options?.onPull?.(index);
      controller.enqueue(chunks[index]);
      index += 1;
    },
    cancel() {
      options?.onCancel?.();
    },
  });
  return new Response(stream, {
    status: options?.status ?? 200,
    headers: options?.headers,
  });
}

function getAuthHeader(init?: RequestInit): string | null {
  if (!init?.headers) return null;
  return new Headers(init.headers).get('Authorization');
}

function assertNoOAuthLeak(calls: unknown[][]): void {
  for (const call of calls) {
    const input = call[0] as string | URL | Request;
    const init = call[1] as RequestInit | undefined;
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    expect(getAuthHeader(init)).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(url).not.toContain(ACCESS_TOKEN);
    if (typeof init?.body === 'string') {
      expect(init.body).not.toContain(ACCESS_TOKEN);
    }
  }
}

async function expectAuthError(
  promise: Promise<unknown>,
  expectedCode: string,
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(GoogleDriveAuthError);
  expect((caught as GoogleDriveAuthError).code).toBe(expectedCode);
}

describe('Google Drive portable exchange & full sync isolation', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('existing full PC sync behavior unchanged', () => {
    it('retains kumoyomi-sync-v1.json filename and full sync API behavior', async () => {
      expect(GOOGLE_DRIVE_SYNC_FILENAME).toBe('kumoyomi-sync-v1.json');
      expect(GOOGLE_DRIVE_PORTABLE_ANDROID_FILENAME).toBe('kumoyomi-portable-android-v1.json');
      expect(GOOGLE_DRIVE_PORTABLE_BROWSER_FILENAME).toBe('kumoyomi-portable-browser-v1.json');
      expect(GOOGLE_DRIVE_PORTABLE_MAX_BYTES).toBe(EIGHT_MIB);

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [
              {
                id: 'sync-file-1',
                name: 'kumoyomi-sync-v1.json',
                modifiedTime: '2026-01-01T00:00:00.000Z',
                size: '42',
              },
            ],
          }),
        )
        .mockResolvedValueOnce(new Response('{"full":true}', { status: 200 }))
        .mockResolvedValueOnce(new Response('', { status: 404 }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'sync-file-2',
            name: 'kumoyomi-sync-v1.json',
            size: '13',
          }),
        );

      const found = await findDriveSyncFile(ACCESS_TOKEN);
      expect(found).toEqual({
        id: 'sync-file-1',
        name: 'kumoyomi-sync-v1.json',
        modifiedTime: '2026-01-01T00:00:00.000Z',
        sizeBytes: 42,
      });

      const searchUrl = new URL(String(fetchMock.mock.calls[0]![0]));
      expect(searchUrl.searchParams.get('spaces')).toBe('appDataFolder');
      expect(searchUrl.searchParams.get('q')).toBe(
        "name = 'kumoyomi-sync-v1.json' and trashed = false",
      );

      const content = await downloadDriveSyncFile(ACCESS_TOKEN, 'sync-file-1');
      expect(content).toBe('{"full":true}');

      const uploaded = await uploadDriveSyncFile(ACCESS_TOKEN, '{"full":true}', 'sync-file-1');
      expect(uploaded.id).toBe('sync-file-2');
      expect(uploaded.name).toBe('kumoyomi-sync-v1.json');

      const createInit = fetchMock.mock.calls[3]![1];
      expect(createInit?.method).toBe('POST');
      expect(String(createInit?.body)).toContain('"name":"kumoyomi-sync-v1.json"');

      assertNoOAuthLeak(fetchMock.mock.calls);
    });

    it('findDriveSyncFile ignores portable files if returned in Drive list', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          files: [
            { id: 'android-1', name: 'kumoyomi-portable-android-v1.json' },
            { id: 'browser-1', name: 'kumoyomi-portable-browser-v1.json' },
          ],
        }),
      );

      const found = await findDriveSyncFile(ACCESS_TOKEN);
      expect(found).toBeNull();
    });
  });

  describe('readAndroidLibrary', () => {
    it('looks up exact kumoyomi-portable-android-v1.json and returns null when absent', async () => {
      fetchMock.mockResolvedValueOnce(jsonResponse({ files: [] }));

      const result = await readAndroidLibrary(ACCESS_TOKEN);
      expect(result).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const searchUrl = new URL(String(fetchMock.mock.calls[0]![0]));
      expect(searchUrl.origin + searchUrl.pathname).toBe('https://www.googleapis.com/drive/v3/files');
      expect(searchUrl.searchParams.get('spaces')).toBe('appDataFolder');
      expect(searchUrl.searchParams.get('q')).toBe(
        "name = 'kumoyomi-portable-android-v1.json' and trashed = false",
      );
      assertNoOAuthLeak(fetchMock.mock.calls);
    });

    it('downloads and decodes valid UTF-8 split across stream chunks', async () => {
      const payload = JSON.stringify({
        format: 'kumoyomi.library',
        version: 1,
        platform: 'android',
        exportedAt: 1735689600000,
        items: [
          {
            url: 'https://example.org/manga/utf8',
            title: '日本語タイトル📚',
            favorite: true,
            categories: [],
            updatedAt: 1735689600000,
          },
        ],
      });
      const bytes = new TextEncoder().encode(payload);
      // Split right inside multi-byte UTF-8 sequences.
      const splitA = bytes.indexOf(0xe6) + 1;
      const splitB = bytes.indexOf(0xf0) + 2;
      const chunks = [
        bytes.slice(0, splitA),
        bytes.slice(splitA, splitB),
        bytes.slice(splitB),
      ];

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'android-file-1', name: 'kumoyomi-portable-android-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(streamFromChunks(chunks));

      const result = await readAndroidLibrary(ACCESS_TOKEN);
      expect(result).toBe(payload);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[1]![0])).toBe(
        'https://www.googleapis.com/drive/v3/files/android-file-1?alt=media',
      );
      assertNoOAuthLeak(fetchMock.mock.calls);
    });

    it('accepts an exact 8 MiB streamed response without Content-Length', async () => {
      const oneMiB = new Uint8Array(1024 * 1024).fill(0x61); // 'a'
      const chunks = Array.from({ length: 8 }, () => oneMiB);

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'android-exact-8m', name: 'kumoyomi-portable-android-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(streamFromChunks(chunks));

      const result = await readAndroidLibrary(ACCESS_TOKEN);
      expect(result).not.toBeNull();
      expect(result?.length).toBe(EIGHT_MIB);
    });

    it('rejects oversized streamed bodies > 8 MiB even when metadata size and Content-Length are missing and cancels stream early', async () => {
      const oneMiB = new Uint8Array(1024 * 1024).fill(0x61);
      const oneByte = new Uint8Array([0x61]);
      const chunks = [
        ...Array.from({ length: 8 }, () => oneMiB),
        oneByte,
        oneMiB,
        oneMiB,
        oneMiB,
        oneMiB,
      ];
      let pulledCount = 0;
      let cancelled = false;

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'android-huge-stream', name: 'kumoyomi-portable-android-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(
          streamFromChunks(chunks, {
            onPull: () => {
              pulledCount += 1;
            },
            onCancel: () => {
              cancelled = true;
            },
          }),
        );

      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/maximum allowed size/i);
      expect(cancelled).toBe(true);
      expect(pulledCount).toBeLessThan(chunks.length);
    });

    it('rejects when Content-Length header exceeds 8 MiB', async () => {
      let cancelled = false;
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'android-cl-huge', name: 'kumoyomi-portable-android-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(
          streamFromChunks([new Uint8Array([0x7b, 0x7d])], {
            headers: { 'Content-Length': String(EIGHT_MIB + 1) },
            onCancel: () => {
              cancelled = true;
            },
          }),
        );

      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/maximum allowed size/i);
      expect(cancelled).toBe(true);
    });

    it('rejects when Drive metadata size exceeds 8 MiB before downloading', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          files: [
            {
              id: 'android-meta-huge',
              name: 'kumoyomi-portable-android-v1.json',
              size: String(EIGHT_MIB + 1),
            },
          ],
        }),
      );

      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/maximum allowed size/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('rejects when Content-Length lies (smaller) but streamed body exceeds 8 MiB', async () => {
      const chunks = [
        new Uint8Array(4 * 1024 * 1024).fill(0x78),
        new Uint8Array(4 * 1024 * 1024 + 1).fill(0x78),
      ];

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [
              {
                id: 'android-lying-len',
                name: 'kumoyomi-portable-android-v1.json',
                size: '100',
              },
            ],
          }),
        )
        .mockResolvedValueOnce(
          streamFromChunks(chunks, {
            headers: { 'Content-Length': '100' },
          }),
        );

      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/maximum allowed size/i);
    });

    it('rejects invalid UTF-8 bytes and truncated multi-byte UTF-8 sequences fatally', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'android-bad-utf8', name: 'kumoyomi-portable-android-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(streamFromChunks([new Uint8Array([0x7b, 0xff, 0x7d])]));

      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow();

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'android-trunc-utf8', name: 'kumoyomi-portable-android-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(streamFromChunks([new Uint8Array([0x7b, 0xe2, 0x82])]));

      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow();
    });

    it('returns null when download returns 404 after lookup', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'android-vanished', name: 'kumoyomi-portable-android-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(new Response('', { status: 404 }));

      await expect(readAndroidLibrary(ACCESS_TOKEN)).resolves.toBeNull();
    });

    it('never crosses app file IDs when list contains sync or browser files', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          files: [
            { id: 'sync-file-id', name: 'kumoyomi-sync-v1.json' },
            { id: 'browser-file-id', name: 'kumoyomi-portable-browser-v1.json' },
            { id: 'unnamed-file-id' },
          ],
        }),
      );

      const result = await readAndroidLibrary(ACCESS_TOKEN);
      expect(result).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('selects only the exact android file ID when unrelated files precede it in Drive list', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [
              { id: 'sync-file-id', name: 'kumoyomi-sync-v1.json' },
              { id: 'android-real-id', name: 'kumoyomi-portable-android-v1.json' },
            ],
          }),
        )
        .mockResolvedValueOnce(new Response('{"format":"kumoyomi.library","version":1}', { status: 200 }));

      const result = await readAndroidLibrary(ACCESS_TOKEN);
      expect(result).toBe('{"format":"kumoyomi.library","version":1}');
      expect(String(fetchMock.mock.calls[1]![0])).toBe(
        'https://www.googleapis.com/drive/v3/files/android-real-id?alt=media',
      );
    });
  });

  describe('sendBrowserLibrary', () => {
    it('creates exact kumoyomi-portable-browser-v1.json via multipart POST when none exists', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ files: [] }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'browser-new-1',
            name: 'kumoyomi-portable-browser-v1.json',
          }),
        );

      await sendBrowserLibrary(ACCESS_TOKEN, SAMPLE_PORTABLE_JSON);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const searchUrl = new URL(String(fetchMock.mock.calls[0]![0]));
      expect(searchUrl.searchParams.get('spaces')).toBe('appDataFolder');
      expect(searchUrl.searchParams.get('q')).toBe(
        "name = 'kumoyomi-portable-browser-v1.json' and trashed = false",
      );

      const [createUrl, createInit] = fetchMock.mock.calls[1]!;
      expect(String(createUrl)).toBe(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size',
      );
      expect(createInit?.method).toBe('POST');
      const bodyStr = String(createInit?.body);
      expect(bodyStr).toContain('"name":"kumoyomi-portable-browser-v1.json"');
      expect(bodyStr).toContain('"parents":["appDataFolder"]');
      expect(bodyStr).not.toContain('kumoyomi-sync-v1.json');
      expect(bodyStr).toContain(SAMPLE_PORTABLE_JSON);
      assertNoOAuthLeak(fetchMock.mock.calls);
    });

    it('updates existing kumoyomi-portable-browser-v1.json via PATCH', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'browser-existing-1', name: 'kumoyomi-portable-browser-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'browser-existing-1',
            name: 'kumoyomi-portable-browser-v1.json',
          }),
        );

      await sendBrowserLibrary(ACCESS_TOKEN, SAMPLE_PORTABLE_JSON);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [patchUrl, patchInit] = fetchMock.mock.calls[1]!;
      expect(String(patchUrl)).toBe(
        'https://www.googleapis.com/upload/drive/v3/files/browser-existing-1?uploadType=media&fields=id,name,modifiedTime,size',
      );
      expect(patchInit?.method).toBe('PATCH');
      expect(patchInit?.body).toBe(SAMPLE_PORTABLE_JSON);
      assertNoOAuthLeak(fetchMock.mock.calls);
    });

    it('recreates kumoyomi-portable-browser-v1.json via POST when PATCH returns 404', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'browser-stale-1', name: 'kumoyomi-portable-browser-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(new Response('', { status: 404 }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'browser-recreated-2',
            name: 'kumoyomi-portable-browser-v1.json',
          }),
        );

      await sendBrowserLibrary(ACCESS_TOKEN, SAMPLE_PORTABLE_JSON);

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[1]![1]?.method).toBe('PATCH');
      expect(fetchMock.mock.calls[2]![1]?.method).toBe('POST');
      expect(String(fetchMock.mock.calls[2]![1]?.body)).toContain(
        '"name":"kumoyomi-portable-browser-v1.json"',
      );
      assertNoOAuthLeak(fetchMock.mock.calls);
    });

    it('never patches sync or android file IDs even if Drive search returns them', async () => {
      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [
              { id: 'sync-file-id', name: 'kumoyomi-sync-v1.json' },
              { id: 'android-file-id', name: 'kumoyomi-portable-android-v1.json' },
              { id: 'mystery-id' },
            ],
          }),
        )
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'browser-fresh-id',
            name: 'kumoyomi-portable-browser-v1.json',
          }),
        );

      await sendBrowserLibrary(ACCESS_TOKEN, SAMPLE_PORTABLE_JSON);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [uploadUrl, uploadInit] = fetchMock.mock.calls[1]!;
      expect(uploadInit?.method).toBe('POST');
      expect(String(uploadUrl)).not.toContain('sync-file-id');
      expect(String(uploadUrl)).not.toContain('android-file-id');
      expect(String(uploadUrl)).not.toContain('mystery-id');
      expect(String(uploadInit?.body)).toContain('"name":"kumoyomi-portable-browser-v1.json"');
      assertNoOAuthLeak(fetchMock.mock.calls);
    });

    it('rejects if upload response reports an unexpected filename', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ files: [] }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'sync-file-id',
            name: 'kumoyomi-sync-v1.json',
          }),
        );

      await expect(sendBrowserLibrary(ACCESS_TOKEN, SAMPLE_PORTABLE_JSON)).rejects.toThrow(
        /unexpected google drive filename/i,
      );
    });

    it('rejects payloads > 8 MiB (ASCII and multi-byte UTF-8) before any fetch call', async () => {
      const oversizedAscii = 'a'.repeat(EIGHT_MIB + 1);
      await expect(sendBrowserLibrary(ACCESS_TOKEN, oversizedAscii)).rejects.toThrow(
        /maximum allowed size/i,
      );
      expect(fetchMock).not.toHaveBeenCalled();

      // 3,000,000 3-byte UTF-8 chars: string.length < 8 MiB, UTF-8 bytes = 9,000,000 > 8 MiB.
      const oversizedUtf8 = 'あ'.repeat(3_000_000);
      await expect(sendBrowserLibrary(ACCESS_TOKEN, oversizedUtf8)).rejects.toThrow(
        /maximum allowed size/i,
      );
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('accepts an exact 8 MiB payload', async () => {
      const exact8MiB = 'a'.repeat(EIGHT_MIB);
      fetchMock
        .mockResolvedValueOnce(jsonResponse({ files: [] }))
        .mockResolvedValueOnce(
          jsonResponse({
            id: 'browser-exact-8m',
            name: 'kumoyomi-portable-browser-v1.json',
          }),
        );

      await expect(sendBrowserLibrary(ACCESS_TOKEN, exact8MiB)).resolves.toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe('GoogleDriveAuthError & malformed/huge metadata responses', () => {
    it('throws GoogleDriveAuthError needs_reauth on 401', async () => {
      fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
      await expectAuthError(readAndroidLibrary(ACCESS_TOKEN), 'needs_reauth');

      fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
      await expectAuthError(sendBrowserLibrary(ACCESS_TOKEN, SAMPLE_PORTABLE_JSON), 'needs_reauth');
    });

    it('throws GoogleDriveAuthError missing_scope on 403 insufficientPermissions or ACCESS_TOKEN_SCOPE_INSUFFICIENT', async () => {
      const scopeError = {
        error: {
          code: 403,
          message: 'Request had insufficient authentication scopes.',
          errors: [{ reason: 'insufficientPermissions' }],
        },
      };
      const detailsScopeError = {
        error: {
          code: 403,
          details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
        },
      };

      fetchMock.mockResolvedValueOnce(jsonResponse(scopeError, 403));
      await expectAuthError(readAndroidLibrary(ACCESS_TOKEN), 'missing_scope');

      fetchMock
        .mockResolvedValueOnce(
          jsonResponse({
            files: [{ id: 'browser-1', name: 'kumoyomi-portable-browser-v1.json' }],
          }),
        )
        .mockResolvedValueOnce(jsonResponse(detailsScopeError, 403));
      await expectAuthError(sendBrowserLibrary(ACCESS_TOKEN, SAMPLE_PORTABLE_JSON), 'missing_scope');
    });

    it('rejects malformed search JSON, invalid shapes, invalid file IDs, and huge metadata/error bodies', async () => {
      // Invalid JSON on search
      fetchMock.mockResolvedValueOnce(new Response('{not-json', { status: 200 }));
      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/malformed/i);

      // Wrong shape (files is not an array)
      fetchMock.mockResolvedValueOnce(jsonResponse({ files: 'invalid' }));
      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/malformed/i);

      // Malformed/traversal file ID on matched filename
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          files: [{ id: '../sync-file', name: 'kumoyomi-portable-android-v1.json' }],
        }),
      );
      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/invalid file id/i);

      // Huge metadata response > 1 MiB
      const hugeMetaChunks = [
        new Uint8Array(600 * 1024).fill(0x20),
        new Uint8Array(600 * 1024).fill(0x20),
      ];
      fetchMock.mockResolvedValueOnce(streamFromChunks(hugeMetaChunks));
      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/maximum allowed size/i);

      // Huge error response > 64 KiB still throws HTTP 500 error cleanly without OOM
      const hugeErrorChunks = [
        new Uint8Array(40 * 1024).fill(0x65),
        new Uint8Array(40 * 1024).fill(0x65),
      ];
      fetchMock.mockResolvedValueOnce(streamFromChunks(hugeErrorChunks, { status: 500 }));
      await expect(readAndroidLibrary(ACCESS_TOKEN)).rejects.toThrow(/HTTP 500/);
    });
  });
});
