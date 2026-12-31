import { GoogleDriveAuthError } from '@/src/core/sync/googleAuth';

export const GOOGLE_DRIVE_SYNC_FILENAME = 'kumoyomi-sync-v1.json';

export interface GoogleDriveFileMeta {
  id: string;
  name: string;
  modifiedTime?: string;
  sizeBytes?: number;
}

function assertDriveResponseOk(res: Response, action: string): void {
  if (res.status === 401) {
    throw new GoogleDriveAuthError(
      'needs_reauth',
      `Google Drive authorization expired while ${action}.`,
    );
  }
  if (!res.ok) {
    throw new Error(`Google Drive error (HTTP ${res.status}) while ${action}.`);
  }
}

function parseFileMeta(raw: Record<string, unknown>): GoogleDriveFileMeta {
  const sizeNum = raw.size !== undefined ? Number(raw.size) : undefined;
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? GOOGLE_DRIVE_SYNC_FILENAME),
    modifiedTime: typeof raw.modifiedTime === 'string' ? raw.modifiedTime : undefined,
    sizeBytes: sizeNum !== undefined && Number.isFinite(sizeNum) ? sizeNum : undefined,
  };
}

/**
 * Searches Google Drive's private hidden `appDataFolder` for KumoYomi's sync file.
 */
export async function findDriveSyncFile(accessToken: string): Promise<GoogleDriveFileMeta | null> {
  const url = new URL('https://www.googleapis.com/drive/v3/files');
  url.searchParams.set('spaces', 'appDataFolder');
  url.searchParams.set('q', `name = '${GOOGLE_DRIVE_SYNC_FILENAME}' and trashed = false`);
  url.searchParams.set('orderBy', 'modifiedTime desc');
  url.searchParams.set('fields', 'files(id,name,modifiedTime,size)');
  url.searchParams.set('pageSize', '5');

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  assertDriveResponseOk(res, 'searching appDataFolder');

  const data = (await res.json()) as { files?: Array<Record<string, unknown>> };
  const first = Array.isArray(data.files) ? data.files[0] : undefined;
  if (!first || typeof first.id !== 'string' || !first.id) {
    return null;
  }
  return parseFileMeta(first);
}

/**
 * Downloads the JSON content of KumoYomi's sync file from Google Drive `appDataFolder`.
 */
export async function downloadDriveSyncFile(
  accessToken: string,
  fileId: string,
): Promise<string> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  assertDriveResponseOk(res, 'downloading sync file');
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
      assertDriveResponseOk(patchRes, 'updating sync file');
      const updated = (await patchRes.json()) as Record<string, unknown>;
      return parseFileMeta(updated);
    }
    // File was deleted remotely: fall through to create a fresh one
  }

  const boundary = `kumoyomi_sync_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const metadata = JSON.stringify({
    name: GOOGLE_DRIVE_SYNC_FILENAME,
    parents: ['appDataFolder'],
    mimeType: 'application/json',
  });
  const multipartBody =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${jsonText}\r\n` +
    `--${boundary}--`;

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
  assertDriveResponseOk(createRes, 'creating sync file');
  const created = (await createRes.json()) as Record<string, unknown>;
  return parseFileMeta(created);
}
