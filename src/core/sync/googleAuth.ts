const GOOGLE_AUTH_STORAGE_KEY = 'kumoyomi_gdrive_auth';

const BUILTIN_GOOGLE_DRIVE_CLIENT_ID =
  '977071571283-oaertdglnlve4n3d6j3b46p8845mge3i.apps.googleusercontent.com';

export const DEFAULT_GOOGLE_DRIVE_CLIENT_ID = (
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_GOOGLE_DRIVE_CLIENT_ID || BUILTIN_GOOGLE_DRIVE_CLIENT_ID
).trim();

export const GOOGLE_DRIVE_REQUIRED_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';

export const GOOGLE_DRIVE_SCOPES = [
  GOOGLE_DRIVE_REQUIRED_SCOPE,
  'https://www.googleapis.com/auth/userinfo.email',
] as const;

export type GoogleDriveAuthErrorCode =
  | 'no_client_id'
  | 'identity_unavailable'
  | 'cancelled'
  | 'missing_scope'
  | 'needs_reauth'
  | 'oauth_error';

export class GoogleDriveAuthError extends Error {
  readonly code: GoogleDriveAuthErrorCode;

  constructor(code: GoogleDriveAuthErrorCode, message: string) {
    super(message);
    this.name = 'GoogleDriveAuthError';
    this.code = code;
  }
}

export interface StoredGoogleAuth {
  accessToken?: string;
  expiresAt?: number;
  email?: string;
  clientId: string;
}

interface IdentityApiLike {
  getRedirectURL?: (path?: string) => string;
  launchWebAuthFlow?: (
    details: { url: string; interactive?: boolean },
    callback?: (responseUrl?: string) => void,
  ) => Promise<string> | void;
}

interface StorageLocalLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

function getBrowserGlobals(): {
  identity?: IdentityApiLike;
  storageLocal?: StorageLocalLike;
  runtimeLastError?: () => { message?: string } | undefined;
} {
  const g = globalThis as unknown as {
    browser?: {
      identity?: IdentityApiLike;
      storage?: { local?: StorageLocalLike };
      runtime?: { lastError?: { message?: string } };
    };
    chrome?: {
      identity?: IdentityApiLike;
      storage?: { local?: StorageLocalLike };
      runtime?: { lastError?: { message?: string } };
    };
  };
  if (g.browser?.identity) {
    return {
      identity: g.browser.identity,
      storageLocal: g.browser.storage?.local ?? g.chrome?.storage?.local,
      runtimeLastError: () => g.browser?.runtime?.lastError,
    };
  }
  if (g.chrome?.identity) {
    return {
      identity: g.chrome.identity,
      storageLocal: g.chrome.storage?.local,
      runtimeLastError: () => g.chrome?.runtime?.lastError,
    };
  }
  return {
    storageLocal: g.browser?.storage?.local ?? g.chrome?.storage?.local,
  };
}

export function isGoogleIdentityAvailable(): boolean {
  const { identity } = getBrowserGlobals();
  return Boolean(identity?.launchWebAuthFlow && identity?.getRedirectURL);
}

export function getGoogleOAuthRedirectUri(): string {
  try {
    const { identity } = getBrowserGlobals();
    return identity?.getRedirectURL?.() ?? '';
  } catch {
    return '';
  }
}

export function normalizeGoogleClientId(raw?: string | null): string {
  return (raw ?? '').trim();
}

export function resolveEffectiveGoogleClientId(savedClientId?: string | null): string {
  return normalizeGoogleClientId(savedClientId) || DEFAULT_GOOGLE_DRIVE_CLIENT_ID;
}

export async function readStoredGoogleAuth(): Promise<StoredGoogleAuth | null> {
  const { storageLocal } = getBrowserGlobals();
  if (storageLocal) {
    try {
      const res = await storageLocal.get(GOOGLE_AUTH_STORAGE_KEY);
      const val = res[GOOGLE_AUTH_STORAGE_KEY] as StoredGoogleAuth | undefined;
      if (val && typeof val === 'object' && typeof val.clientId === 'string') {
        return val;
      }
      return null;
    } catch {
      return null;
    }
  }
  try {
    const raw = localStorage.getItem(GOOGLE_AUTH_STORAGE_KEY);
    if (!raw) return null;
    const val = JSON.parse(raw) as StoredGoogleAuth;
    return val && typeof val.clientId === 'string' ? val : null;
  } catch {
    return null;
  }
}

export async function writeStoredGoogleAuth(auth: StoredGoogleAuth): Promise<void> {
  const { storageLocal } = getBrowserGlobals();
  if (storageLocal) {
    await storageLocal.set({ [GOOGLE_AUTH_STORAGE_KEY]: auth });
    return;
  }
  try {
    localStorage.setItem(GOOGLE_AUTH_STORAGE_KEY, JSON.stringify(auth));
  } catch {
    // Ignore storage error outside extension
  }
}

export async function clearStoredGoogleAuth(): Promise<void> {
  const { storageLocal } = getBrowserGlobals();
  if (storageLocal) {
    await storageLocal.remove(GOOGLE_AUTH_STORAGE_KEY);
    return;
  }
  try {
    localStorage.removeItem(GOOGLE_AUTH_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export async function invalidateStoredGoogleAccessToken(): Promise<void> {
  const current = await readStoredGoogleAuth();
  if (!current) return;
  await writeStoredGoogleAuth({
    clientId: current.clientId,
    email: current.email,
  });
}

function generateOAuthState(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildGoogleOAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  interactive: boolean;
  loginHint?: string;
}): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'token');
  url.searchParams.set('scope', GOOGLE_DRIVE_SCOPES.join(' '));
  url.searchParams.set('state', params.state);
  url.searchParams.set('include_granted_scopes', 'true');
  if (params.interactive) {
    url.searchParams.set('prompt', 'select_account consent');
  } else {
    url.searchParams.set('prompt', 'none');
    if (params.loginHint) {
      url.searchParams.set('login_hint', params.loginHint);
    }
  }
  return url.toString();
}

export function parseGoogleOAuthRedirectUrl(
  redirectResponseUrl: string,
  expectedState: string,
): { accessToken: string; expiresInSec: number } {
  const parsed = new URL(redirectResponseUrl);
  const hashRaw = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash;
  const params = new URLSearchParams(hashRaw || parsed.search);

  const err = params.get('error');
  if (err) {
    if (err === 'access_denied') {
      throw new GoogleDriveAuthError('cancelled', 'Google Drive authorization was cancelled.');
    }
    if (err === 'interaction_required' || err === 'login_required' || err === 'consent_required') {
      throw new GoogleDriveAuthError(
        'needs_reauth',
        'Google Drive session expired — please reconnect.',
      );
    }
    throw new GoogleDriveAuthError(
      'oauth_error',
      `Google OAuth error: ${params.get('error_description') || err}`,
    );
  }

  const state = params.get('state');
  if (!state || state !== expectedState) {
    throw new GoogleDriveAuthError('oauth_error', 'OAuth state mismatch.');
  }

  const accessToken = params.get('access_token')?.trim();
  if (!accessToken) {
    throw new GoogleDriveAuthError('oauth_error', 'Google OAuth did not return an access token.');
  }

  const rawScope = params.get('scope')?.trim();
  if (rawScope) {
    const grantedScopes = rawScope.split(/\s+/).filter(Boolean);
    if (!grantedScopes.includes(GOOGLE_DRIVE_REQUIRED_SCOPE)) {
      throw new GoogleDriveAuthError(
        'missing_scope',
        'Google Drive permission (drive.appdata) was not checked on the Google consent screen.',
      );
    }
  }

  const rawExpires = Number.parseInt(params.get('expires_in') ?? '3600', 10);
  const expiresInSec = Number.isFinite(rawExpires) && rawExpires > 60 ? rawExpires : 3600;
  return { accessToken, expiresInSec };
}

async function runLaunchWebAuthFlow(url: string, interactive: boolean): Promise<string> {
  const { identity, runtimeLastError } = getBrowserGlobals();
  if (!identity?.launchWebAuthFlow) {
    throw new GoogleDriveAuthError(
      'identity_unavailable',
      'Browser identity API is not available in this context.',
    );
  }

  return new Promise<string>((resolve, reject) => {
    try {
      const maybePromise = identity.launchWebAuthFlow!({ url, interactive }, (responseUrl) => {
        const lastErr = runtimeLastError?.();
        if (lastErr?.message) {
          reject(new Error(lastErr.message));
          return;
        }
        if (!responseUrl) {
          reject(new Error('No redirect URL returned by browser identity flow.'));
          return;
        }
        resolve(responseUrl);
      });
      if (maybePromise && typeof (maybePromise as Promise<string>).then === 'function') {
        (maybePromise as Promise<string>).then(
          (responseUrl) => {
            if (!responseUrl) {
              reject(new Error('No redirect URL returned by browser identity flow.'));
            } else {
              resolve(responseUrl);
            }
          },
          (err) => reject(err),
        );
      }
    } catch (err) {
      reject(err);
    }
  });
}

async function fetchGoogleUserEmail(accessToken: string): Promise<string | undefined> {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { email?: string };
    return typeof data.email === 'string' && data.email.includes('@') ? data.email : undefined;
  } catch {
    return undefined;
  }
}

export async function signInGoogleDrive(
  rawClientId: string,
  options: { interactive: boolean; loginHint?: string },
): Promise<{ accessToken: string; expiresAt: number; email?: string }> {
  const clientId = normalizeGoogleClientId(rawClientId);
  if (!clientId) {
    throw new GoogleDriveAuthError(
      'no_client_id',
      'Please enter a Google OAuth Client ID before connecting.',
    );
  }

  const redirectUri = getGoogleOAuthRedirectUri();
  if (!redirectUri) {
    throw new GoogleDriveAuthError(
      'identity_unavailable',
      'Google Drive sign-in is only available inside the installed browser extension.',
    );
  }

  const state = generateOAuthState();
  const authUrl = buildGoogleOAuthUrl({
    clientId,
    redirectUri,
    state,
    interactive: options.interactive,
    loginHint: options.loginHint,
  });

  let redirectResponse: string;
  try {
    redirectResponse = await runLaunchWebAuthFlow(authUrl, options.interactive);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (!options.interactive) {
      throw new GoogleDriveAuthError(
        'needs_reauth',
        'Google Drive session expired — please reconnect.',
      );
    }
    if (/cancel|closed|user did not approve/i.test(msg)) {
      throw new GoogleDriveAuthError('cancelled', 'Google Drive sign-in cancelled.');
    }
    throw new GoogleDriveAuthError('oauth_error', msg || 'Google Drive sign-in failed.');
  }

  const { accessToken, expiresInSec } = parseGoogleOAuthRedirectUrl(redirectResponse, state);
  const expiresAt = Date.now() + Math.max(60, expiresInSec - 60) * 1000;

  const prev = await readStoredGoogleAuth();
  const email =
    (options.interactive ? await fetchGoogleUserEmail(accessToken) : undefined) ??
    prev?.email ??
    (await fetchGoogleUserEmail(accessToken));

  await writeStoredGoogleAuth({
    accessToken,
    expiresAt,
    email,
    clientId,
  });

  return { accessToken, expiresAt, email };
}

export async function getValidGoogleAccessToken(
  rawClientId: string,
  options?: { allowInteractive?: boolean; loginHint?: string },
): Promise<{ accessToken: string; email?: string }> {
  const clientId = normalizeGoogleClientId(rawClientId);
  if (!clientId) {
    throw new GoogleDriveAuthError(
      'no_client_id',
      'Google OAuth Client ID is missing.',
    );
  }

  const stored = await readStoredGoogleAuth();
  if (
    stored?.accessToken &&
    stored.clientId === clientId &&
    typeof stored.expiresAt === 'number' &&
    stored.expiresAt > Date.now() + 30_000
  ) {
    return { accessToken: stored.accessToken, email: stored.email };
  }

  const hint = options?.loginHint ?? stored?.email;
  try {
    const silent = await signInGoogleDrive(clientId, { interactive: false, loginHint: hint });
    return { accessToken: silent.accessToken, email: silent.email };
  } catch (err) {
    if (options?.allowInteractive) {
      const interactive = await signInGoogleDrive(clientId, {
        interactive: true,
        loginHint: hint,
      });
      return { accessToken: interactive.accessToken, email: interactive.email };
    }
    if (err instanceof GoogleDriveAuthError) throw err;
    throw new GoogleDriveAuthError(
      'needs_reauth',
      'Google Drive session expired — please reconnect.',
    );
  }
}

export async function revokeAndClearGoogleAuth(): Promise<void> {
  const stored = await readStoredGoogleAuth();
  if (stored?.accessToken) {
    try {
      await fetch(
        `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(stored.accessToken)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        },
      );
    } catch {
      // Best-effort revoke
    }
  }
  await clearStoredGoogleAuth();
}
