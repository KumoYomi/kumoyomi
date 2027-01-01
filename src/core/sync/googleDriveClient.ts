import { GoogleDriveAuthError } from '@/src/core/sync/googleAuth';

export const GOOGLE_DRIVE_SYNC_FILENAME = 'kumoyomi-sync-v1.json';
export const GOOGLE_DRIVE_PORTABLE_ANDROID_FILENAME = 'kumoyomi-portable-android-v1.json';
export const GOOGLE_DRIVE_PORTABLE_BROWSER_FILENAME = 'kumoyomi-portable-browser-v1.json';
export const GOOGLE_DRIVE_PORTABLE_MAX_BYTES = 8 * 1024 * 1024;

const MAX_METADATA_RESPONSE_BYTES = 1024 * 1024;
const MAX_ERROR_RESPONSE_BYTES = 64 * 1024;

type AppDataFilename =
  | typeof GOOGLE_DRIVE_SYNC_FILENAME
  | typeof GOOGLE_DRIVE_PORTABLE_ANDROID_FILENAME
  | typeof GOOGLE_DRIVE_PORTABLE_BROWSER_FILENAME;

export interface GoogleDriveFileMeta {
  id: string;
  name: string;
  modifiedTime?: string;
  sizeBytes?: number;
}

interface GoogleApiErrorPayload {
  error?: {
    code?: number;
    message?: string;
    status?: string;
    errors?: Array<{ reason?: string; message?: string; domain?: string }>;
    details?: Array<{ reason?: string; '@type'?: string }>;
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidDriveFileId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value !== '.' &&
    value !== '..' &&
    /^[A-Za-z0-9._-]+$/.test(value)
  );
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function toUint8Array(chunk: unknown): Uint8Array {
  if (chunk instanceof Uint8Array) {
    return chunk;
  }
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (chunk instanceof ArrayBuffer) {
    return new Uint8Array(chunk);
  }
  throw new Error('Malformed binary chunk in Google Drive response stream.');
}

function parseContentLength(res: Response): number | null {
  const raw = res.headers?.get?.('content-length');
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return parsed >= 0 ? parsed : null;
}

async function cancelResponseBody(res: Response): Promise<void> {
  try {
    if (res.body && typeof res.body.cancel === 'function' && !res.body.locked) {
      await res.body.cancel();
    }
  } catch {
    // Ignore cancellation failures on already-closed or synthetic streams.
  }
}

async function readBoundedUtf8Text(
  res: Response,
  maxBytes: number,
  action: string,
  options: { fatalUtf8: boolean },
): Promise<string> {
  const contentLength = parseContentLength(res);
  if (contentLength !== null && contentLength > maxBytes) {
    await cancelResponseBody(res);
    throw new Error(
      `Google Drive response exceeded maximum allowed size of ${maxBytes} bytes while ${action}.`,
    );
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8', {
      fatal: options.fatalUtf8,
      ignoreBOM: true,
    });
    const parts: string[] = [];
    let totalBytes = 0;
    let done = false;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) {
          done = true;
          break;
        }
        const chunk = toUint8Array(result.value);
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          throw new Error(
            `Google Drive response exceeded maximum allowed size of ${maxBytes} bytes while ${action}.`,
          );
        }
        if (chunk.byteLength > 0) {
          parts.push(decoder.decode(chunk, { stream: true }));
        }
      }
      parts.push(decoder.decode());
      return parts.join('');
    } catch (err) {
      if (!done) {
        await reader.cancel().catch(() => {});
      }
      throw err;
    } finally {
      reader.releaseLock();
    }
  }

  if (typeof res.arrayBuffer === 'function') {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      throw new Error(
        `Google Drive response exceeded maximum allowed size of ${maxBytes} bytes while ${action}.`,
      );
    }
    const decoder = new TextDecoder('utf-8', {
      fatal: options.fatalUtf8,
      ignoreBOM: true,
    });
    return decoder.decode(new Uint8Array(buf));
  }

  if (typeof res.text === 'function') {
    const text = await res.text();
    if (text.length > maxBytes || utf8ByteLength(text) > maxBytes) {
      throw new Error(
        `Google Drive response exceeded maximum allowed size of ${maxBytes} bytes while ${action}.`,
      );
    }
    return text;
  }

  throw new Error(`Malformed Google Drive response while ${action}.`);
}

async function readBoundedJson(
  res: Response,
  maxBytes: number,
  action: string,
): Promise<unknown> {
  if (
    (res.body && typeof res.body.getReader === 'function') ||
    typeof res.arrayBuffer === 'function' ||
    typeof res.text === 'function'
  ) {
    const text = await readBoundedUtf8Text(res, maxBytes, action, { fatalUtf8: true });
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(`Malformed Google Drive JSON response while ${action}.`);
    }
  }

  if (typeof res.json === 'function') {
    try {
      return (await res.json()) as unknown;
    } catch {
      throw new Error(`Malformed Google Drive JSON response while ${action}.`);
    }
  }

  throw new Error(`Malformed Google Drive response while ${action}.`);
}

async function parseGoogleErrorDetails(res: Response): Promise<{
  message?: string;
  reasons: string[];
  status?: string;
}> {
  try {
    const text = await readBoundedUtf8Text(
      res,
      MAX_ERROR_RESPONSE_BYTES,
      'reading error response',
      { fatalUtf8: false },
    );
    if (!text) return { reasons: [] };
    const parsed = JSON.parse(text) as GoogleApiErrorPayload;
    const err = parsed?.error;
    if (!err || typeof err !== 'object') return { reasons: [] };
    const reasons: string[] = [];
    if (Array.isArray(err.errors)) {
      for (const item of err.errors) {
        if (typeof item?.reason === 'string' && item.reason) reasons.push(item.reason);
      }
    }
    if (Array.isArray(err.details)) {
      for (const item of err.details) {
        if (typeof item?.reason === 'string' && item.reason) reasons.push(item.reason);
      }
    }
    return {
      message: typeof err.message === 'string' ? err.message.trim() : undefined,
      status: typeof err.status === 'string' ? err.status.trim() : undefined,
      reasons,
    };
  } catch {
    return { reasons: [] };
  }
}

async function assertDriveResponseOk(res: Response, action: string): Promise<void> {
  if (res.status === 401) {
    await cancelResponseBody(res);
    throw new GoogleDriveAuthError(
      'needs_reauth',
      `Google Drive authorization expired while ${action}.`,
    );
  }
  if (!res.ok) {
    const details = await parseGoogleErrorDetails(res);
    const isMissingScope =
      res.status === 403 &&
      (details.reasons.some((r) =>
        /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(r),
      ) ||
        /insufficient authentication scopes|insufficient permission/i.test(details.message ?? ''));

    if (isMissingScope) {
      throw new GoogleDriveAuthError(
        'missing_scope',
        'Google Drive permission was not granted on the Google sign-in screen — please reconnect and check the Google Drive permission box.',
      );
    }

    const suffix = details.message
      ? `: ${details.message.slice(0, 220)}`
      : '';
    throw new Error(`Google Drive error (HTTP ${res.status}) while ${action}${suffix}.`);
  }
}

function parseFileSize(rawSize: unknown): number | undefined {
  if (typeof rawSize === 'number') {
    return Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : undefined;
  }
  if (typeof rawSize === 'string') {
    const trimmed = rawSize.trim();
    if (!/^\d+$/.test(trimmed)) return undefined;
    const parsed = Number(trimmed);
    return parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

function parseFileMeta(
  raw: Record<string, unknown>,
  fallbackName: AppDataFilename = GOOGLE_DRIVE_SYNC_FILENAME,
): GoogleDriveFileMeta {
  return {
    id: String(raw.id ?? ''),
    name: typeof raw.name === 'string' && raw.name ? raw.name : fallbackName,
    modifiedTime: typeof raw.modifiedTime === 'string' ? raw.modifiedTime : undefined,
    sizeBytes: parseFileSize(raw.size),
  };
}

function fetchDriveMedia(accessToken: string, fileId: string): Promise<Response> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  return fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
}

async function findAppDataFile(
  accessToken: string,
  filename: AppDataFilename,
  options: { requireExactName: boolean },
): Promise<GoogleDriveFileMeta | null> {
  const url = new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('spaces', 'appDataFolder');
  url.searchParams.set('q', `name = '${filename}' and trashed = false`);
  url.searchParams.set('orderBy', 'modifiedTime desc');
  url.searchParams.set('fields', 'files(id,name,modifiedTime,size)');
  url.searchParams.set('pageSize', '5');

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  await assertDriveResponseOk(res, 'searching appDataFolder');

  const data = await readBoundedJson(res, MAX_METADATA_RESPONSE_BYTES, 'searching appDataFolder');
  if (!isPlainRecord(data)) {
    throw new Error('Malformed Google Drive response while searching appDataFolder.');
  }
  if (data.files === undefined) {
    return null;
  }
  if (!Array.isArray(data.files)) {
    throw new Error('Malformed Google Drive response while searching appDataFolder.');
  }

  for (const item of data.files) {
    if (!isPlainRecord(item)) {
      if (options.requireExactName) {
        throw new Error('Malformed Google Drive file entry while searching appDataFolder.');
      }
      continue;
    }
    if (item.trashed === true) {
      continue;
    }
    if (options.requireExactName) {
      if (item.name !== filename) {
        continue;
      }
      if (!isValidDriveFileId(item.id)) {
        throw new Error('Malformed Google Drive file metadata: invalid file id.');
      }
      return parseFileMeta(item, filename);
    }

    if (item.name !== undefined && item.name !== filename) {
      continue;
    }
    if (typeof item.id !== 'string' || !item.id) {
      return null;
    }
    return parseFileMeta(item, filename);
  }

  return null;
}

function buildMultipartBody(
  filename: AppDataFilename,
  jsonText: string,
): { boundary: string; body: string } {
  let boundary = '';
  do {
    boundary = `kumoyomi_sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  } while (jsonText.includes(boundary));

  const metadata = JSON.stringify({
    name: filename,
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  });
  const body =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${jsonText}\r\n` +
    `--${boundary}--`;

  return { boundary, body };
}

function parseUploadResponseMeta(
  raw: unknown,
  filename: AppDataFilename,
  validateResponseMeta: boolean,
  action: string,
): GoogleDriveFileMeta {
  if (!isPlainRecord(raw)) {
    throw new Error(`Malformed Google Drive response while ${action}.`);
  }
  if (validateResponseMeta) {
    if (!isValidDriveFileId(raw.id)) {
      throw new Error(`Malformed Google Drive file metadata while ${action}: invalid file id.`);
    }
    if (raw.name !== undefined && raw.name !== filename) {
      throw new Error(`Unexpected Google Drive filename while ${action}.`);
    }
  }
  return parseFileMeta(raw, filename);
}

async function uploadAppDataFile(
  accessToken: string,
  filename: AppDataFilename,
  jsonText: string,
  existingFileId: string | undefined,
  options: {
    validateResponseMeta: boolean;
    updateAction: string;
    createAction: string;
  },
): Promise<GoogleDriveFileMeta> {
  if (existingFileId) {
    const patchUrl = `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existingFileId)}?uploadType=media&fields=id,name,modifiedTime,size`;
    const patchRes = await fetch(patchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
      },
      body: jsonText,
    });
    if (patchRes.status !== 404) {
      await assertDriveResponseOk(patchRes, options.updateAction);
      const updated = await readBoundedJson(
        patchRes,
        MAX_METADATA_RESPONSE_BYTES,
        options.updateAction,
      );
      return parseUploadResponseMeta(
        updated,
        filename,
        options.validateResponseMeta,
        options.updateAction,
      );
    }
    await cancelResponseBody(patchRes);
    // File was deleted remotely: fall through to create a fresh one
  }

  const { boundary, body: multipartBody } = buildMultipartBody(filename, jsonText);
  const createRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    },
  );
  await assertDriveResponseOk(createRes, options.createAction);
  const created = await readBoundedJson(
    createRes,
    MAX_METADATA_RESPONSE_BYTES,
    options.createAction,
  );
  return parseUploadResponseMeta(
    created,
    filename,
    options.validateResponseMeta,
    options.createAction,
  );
}

/**
 * Searches Google Drive's private hidden `appDataFolder` for KumoYomi's sync file.
 */
export async function findDriveSyncFile(accessToken: string): Promise<GoogleDriveFileMeta | null> {
  return findAppDataFile(accessToken, GOOGLE_DRIVE_SYNC_FILENAME, {
    requireExactName: false,
  });
}

/**
 * Downloads the JSON content of KumoYomi's sync file from Google Drive `appDataFolder`.
 */
export async function downloadDriveSyncFile(
  accessToken: string,
  fileId: string,
): Promise<string> {
  const res = await fetchDriveMedia(accessToken, fileId);
  await assertDriveResponseOk(res, 'downloading sync file');
  return res.text();
}

/**
 * Creates or updates `kumoyomi-sync-v1.json` inside Google Drive's private `appDataFolder`.
 */
export async function uploadDriveSyncFile(
  accessToken: string,
  jsonText: string,
  existingFileId?: string,
): Promise<GoogleDriveFileMeta> {
  return uploadAppDataFile(accessToken, GOOGLE_DRIVE_SYNC_FILENAME, jsonText, existingFileId, {
    validateResponseMeta: false,
    updateAction: 'updating sync file',
    createAction: 'creating sync file',
  });
}

/**
 * Reads `kumoyomi-portable-android-v1.json` from Google Drive `appDataFolder`.
 * Returns `null` when absent, enforces a strict 8 MiB streaming cap and fatal UTF-8 decoding.
 */
export async function readAndroidLibrary(accessToken: string): Promise<string | null> {
  const existing = await findAppDataFile(
    accessToken,
    GOOGLE_DRIVE_PORTABLE_ANDROID_FILENAME,
    { requireExactName: true },
  );
  if (!existing) {
    return null;
  }
  if (
    existing.sizeBytes !== undefined &&
    existing.sizeBytes > GOOGLE_DRIVE_PORTABLE_MAX_BYTES
  ) {
    throw new Error(
      `Portable Android library exceeds maximum allowed size of ${GOOGLE_DRIVE_PORTABLE_MAX_BYTES} bytes.`,
    );
  }

  const res = await fetchDriveMedia(accessToken, existing.id);
  if (res.status === 404) {
    await cancelResponseBody(res);
    return null;
  }
  await assertDriveResponseOk(res, 'downloading portable android library');

  return readBoundedUtf8Text(
    res,
    GOOGLE_DRIVE_PORTABLE_MAX_BYTES,
    'downloading portable android library',
    { fatalUtf8: true },
  );
}

/**
 * Creates or updates `kumoyomi-portable-browser-v1.json` in Google Drive `appDataFolder`.
 */
export async function sendBrowserLibrary(accessToken: string, jsonText: string): Promise<void> {
  if (typeof jsonText !== 'string') {
    throw new TypeError('Portable browser library payload must be a string.');
  }
  if (
    jsonText.length > GOOGLE_DRIVE_PORTABLE_MAX_BYTES ||
    utf8ByteLength(jsonText) > GOOGLE_DRIVE_PORTABLE_MAX_BYTES
  ) {
    throw new Error(
      `Portable browser library exceeds maximum allowed size of ${GOOGLE_DRIVE_PORTABLE_MAX_BYTES} bytes.`,
    );
  }

  const existing = await findAppDataFile(
    accessToken,
    GOOGLE_DRIVE_PORTABLE_BROWSER_FILENAME,
    { requireExactName: true },
  );

  await uploadAppDataFile(
    accessToken,
    GOOGLE_DRIVE_PORTABLE_BROWSER_FILENAME,
    jsonText,
    existing?.id,
    {
      validateResponseMeta: true,
      updateAction: 'updating portable browser library',
      createAction: 'creating portable browser library',
    },
  );
}
