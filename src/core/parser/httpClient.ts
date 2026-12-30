import {
  clearAllSiteTabProxyHints,
  clearSiteTabProxied,
  isSiteTabProxied,
  markSiteTabProxied,
  notifyCloudflareDomainUnlocked,
  requestTabProxyFetch,
} from '@/src/core/extension/browserBridge';
import { isCloudflareChallengeResponse } from '@/src/core/parser/cloudflareDetect';
import { parseHtmlDocument } from '@/src/core/parser/domParser';
import type {
  RequestConfig,
  ResponseType,
  ScriptJsonExtractionConfig,
  SourceConfig,
} from '@/src/core/types/source';

export class CloudflareChallengeError extends Error {
  readonly sourceId: string;
  readonly sourceName: string;
  readonly url: string;
  readonly requestUrl?: string;
  readonly status: number;
  readonly reason?: 'no_tab' | 'tab_blocked';

  constructor(params: {
    sourceId: string;
    sourceName: string;
    url: string;
    requestUrl?: string;
    status: number;
    reason?: 'no_tab' | 'tab_blocked';
  }) {
    const suffix =
      params.reason === 'tab_blocked'
        ? ' (the open tab is also returning a Cloudflare challenge — reload it with F5)'
        : params.reason === 'no_tab'
          ? ' (no open tab found for this domain)'
          : '';
    super(
      `Cloudflare / anti-bot protection detected on ${params.sourceName} (HTTP ${params.status})${suffix}.`,
    );
    this.name = 'CloudflareChallengeError';
    this.sourceId = params.sourceId;
    this.sourceName = params.sourceName;
    this.url = params.url;
    this.requestUrl = params.requestUrl;
    this.status = params.status;
    this.reason = params.reason;
  }
}

export class SourceHttpError extends Error {
  readonly sourceId: string;
  readonly url: string;
  readonly status: number;
  readonly statusText: string;

  constructor(params: {
    sourceId: string;
    url: string;
    status: number;
    statusText: string;
    message?: string;
  }) {
    super(params.message ?? `HTTP error ${params.status} (${params.statusText}) at ${params.url}`);
    this.name = 'SourceHttpError';
    this.sourceId = params.sourceId;
    this.url = params.url;
    this.status = params.status;
    this.statusText = params.statusText;
  }
}

export interface TemplateVariables {
  baseUrl: string;
  page?: number;
  query?: string;
  mangaUrl?: string;
  chapterUrl?: string;
  vars?: Record<string, string>;
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

function extractLastSlug(urlOrPath: string): string {
  if (!urlOrPath) return '';
  try {
    const parsed = new URL(urlOrPath, 'https://placeholder.invalid');
    const parts = parsed.pathname.split('/').filter(Boolean);
    return parts.at(-1) ?? '';
  } catch {
    const clean = urlOrPath.split(/[?#]/)[0] ?? '';
    const parts = clean.split('/').filter(Boolean);
    return parts.at(-1) ?? '';
  }
}

function extractParentSlug(urlOrPath: string): string {
  if (!urlOrPath) return '';
  try {
    const parsed = new URL(urlOrPath, 'https://placeholder.invalid');
    const parts = parsed.pathname.split('/').filter(Boolean);
    return parts.length >= 2 ? (parts.at(-2) ?? '') : (parts[0] ?? '');
  } catch {
    const clean = urlOrPath.split(/[?#]/)[0] ?? '';
    const parts = clean.split('/').filter(Boolean);
    return parts.length >= 2 ? (parts.at(-2) ?? '') : (parts[0] ?? '');
  }
}

function extractQueryId(urlOrPath: string): string {
  if (!urlOrPath) return '';
  try {
    const parsed = new URL(urlOrPath, 'https://placeholder.invalid');
    return parsed.searchParams.get('id') ?? extractLastSlug(urlOrPath);
  } catch {
    const match = /[?&]id=([^&#]+)/.exec(urlOrPath);
    return match?.[1] ?? extractLastSlug(urlOrPath);
  }
}

function extractPath(urlOrPath: string): string {
  if (!urlOrPath) return '';
  try {
    return new URL(urlOrPath, 'https://placeholder.invalid').pathname;
  } catch {
    return (urlOrPath.split(/[?#]/)[0] ?? '').replace(/^https?:\/\/[^/]+/, '');
  }
}

export function interpolateTemplate(template: string, variables: TemplateVariables): string {
  const cleanBase = variables.baseUrl.replace(/\/+$/, '');
  const page = variables.page ?? 1;
  const query = variables.query ?? '';
  const mangaUrl = variables.mangaUrl ?? '';
  const chapterUrl = variables.chapterUrl ?? '';

  const replacements: Record<string, string> = {
    baseUrl: cleanBase,
    page: String(page),
    pageZero: String(Math.max(0, page - 1)),
    query,
    encodedQuery: encodeURIComponent(query),
    mangaUrl,
    mangaUrlSlash: mangaUrl ? ensureTrailingSlash(mangaUrl) : '',
    mangaPath: extractPath(mangaUrl),
    mangaSlug: extractLastSlug(mangaUrl),
    mangaParentSlug: extractParentSlug(mangaUrl),
    mangaQueryId: extractQueryId(mangaUrl),
    chapterUrl,
    chapterUrlSlash: chapterUrl ? ensureTrailingSlash(chapterUrl) : '',
    chapterPath: extractPath(chapterUrl),
    chapterSlug: extractLastSlug(chapterUrl),
    chapterParentSlug: extractParentSlug(chapterUrl),
    chapterQueryId: extractQueryId(chapterUrl),
  };

  const extractSegments = (rawUrl: string) =>
    extractPath(rawUrl)
      .split('/')
      .filter(Boolean);
  const mangaSegs = extractSegments(mangaUrl);
  const chapterSegs = extractSegments(chapterUrl);

  return template.replace(/\{\{([^}]+)\}\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    if (key.startsWith('vars.')) {
      const varName = key.slice(5);
      return variables.vars?.[varName] ?? '';
    }
    const segMatch = /^(manga|chapter)Path\[(\d+)\]$/.exec(key);
    if (segMatch) {
      const idx = Number.parseInt(segMatch[2] ?? '0', 10);
      return (segMatch[1] === 'manga' ? mangaSegs[idx] : chapterSegs[idx]) ?? '';
    }
    const offsetMatch = /^offset:(\d+)$/.exec(key);
    if (offsetMatch) {
      const pageSize = Number.parseInt(offsetMatch[1] ?? '20', 10);
      return String(Math.max(0, page - 1) * pageSize);
    }
    return replacements[key] ?? '';
  });
}

function interpolateUnknown(value: unknown, variables: TemplateVariables): unknown {
  if (typeof value === 'string') {
    return interpolateTemplate(value, variables);
  }
  if (Array.isArray(value)) {
    return value.map((v) => interpolateUnknown(v, variables));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = interpolateUnknown(v, variables);
    }
    return out;
  }
  return value;
}

export function clearTabProxyCache(): void {
  clearAllSiteTabProxyHints();
}

export function isCloudflareResponse(status: number, headers: Headers, bodyText: string): boolean {
  return isCloudflareChallengeResponse(status, headers, bodyText);
}

export interface FetchedResponse {
  text: string;
  json: unknown;
  finalUrl: string;
  status: number;
}

interface TransportResponse {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  headers: Headers;
}

function serializeHeadersInit(headers?: HeadersInit): Record<string, string> {
  if (!headers) return {};
  const result: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    result[key] = value;
  });
  return result;
}

function safeOrigin(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).origin;
  } catch {
    return undefined;
  }
}

async function tryFetchViaOpenTab(
  url: string,
  init: RequestInit,
  source: SourceConfig,
  timeoutMs: number,
): Promise<{ response: TransportResponse; text: string } | null> {
  const res = await requestTabProxyFetch({
    url,
    method: init.method ?? 'GET',
    headers: serializeHeadersInit(init.headers),
    body: typeof init.body === 'string' ? init.body : undefined,
    responseMode: 'text',
    timeoutMs,
    fallbackTabOrigin: safeOrigin(source.baseUrl),
  });

  if (!res?.foundTab) {
    return null;
  }

  if (res.error) {
    throw new SourceHttpError({
      sourceId: source.id,
      url,
      status: 0,
      statusText: 'Tab Proxy Error',
      message: `Unable to reach ${source.name} via the open tab (${res.error}).`,
    });
  }

  const headers = new Headers(res.headers ?? {});
  const status = res.status ?? 0;
  return {
    response: {
      ok: Boolean(res.ok),
      status,
      statusText: res.statusText ?? '',
      url: res.finalUrl || url,
      headers,
    },
    text: res.bodyText ?? '',
  };
}

function throwCloudflareError(
  source: SourceConfig,
  status: number,
  reason?: 'no_tab' | 'tab_blocked',
  requestUrl?: string,
): never {
  throw new CloudflareChallengeError({
    sourceId: source.id,
    sourceName: source.name,
    url: source.baseUrl,
    requestUrl,
    status,
    reason,
  });
}

async function fetchViaOpenTabWithRetry(
  url: string,
  init: RequestInit,
  source: SourceConfig,
  timeoutMs: number,
): Promise<{ response: TransportResponse; text: string } | null> {
  const first = await tryFetchViaOpenTab(url, init, source, timeoutMs);
  if (!first) return null;
  if (!isCloudflareResponse(first.response.status, first.response.headers, first.text)) {
    return first;
  }
  await new Promise((resolve) => setTimeout(resolve, 400));
  return tryFetchViaOpenTab(url, init, source, timeoutMs);
}

async function executeTimedFetch(
  url: string,
  init: RequestInit,
  source: SourceConfig,
  timeoutMs: number,
): Promise<{ response: TransportResponse; text: string }> {
  if (isSiteTabProxied(url)) {
    const proxied = await fetchViaOpenTabWithRetry(url, init, source, timeoutMs);
    if (proxied) {
      if (isCloudflareResponse(proxied.response.status, proxied.response.headers, proxied.text)) {
        throwCloudflareError(source, proxied.response.status, 'tab_blocked', url);
      }
      markSiteTabProxied(url);
      notifyCloudflareDomainUnlocked(url);
      return proxied;
    }
    clearSiteTabProxied(url);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: 'include',
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new SourceHttpError({
        sourceId: source.id,
        url,
        status: 408,
        statusText: 'Timeout',
        message: `Request timed out (${timeoutMs / 1000}s) while connecting to ${source.name}.`,
      });
    }
    throw new SourceHttpError({
      sourceId: source.id,
      url,
      status: 0,
      statusText: 'Network Error',
      message: `Unable to reach ${source.name} (${err instanceof Error ? err.message : 'Network error'}).`,
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (isCloudflareResponse(response.status, response.headers, text)) {
    // Repli automatique sur un onglet déjà ouvert et débloqué du même site (cookies partitionnés / Sec-Fetch-Site)
    const proxied = await fetchViaOpenTabWithRetry(url, init, source, timeoutMs);
    if (proxied && !isCloudflareResponse(proxied.response.status, proxied.response.headers, proxied.text)) {
      markSiteTabProxied(url);
      notifyCloudflareDomainUnlocked(url);
      return proxied;
    }
    throwCloudflareError(
      source,
      proxied?.response.status ?? response.status,
      proxied ? 'tab_blocked' : 'no_tab',
      url,
    );
  }

  return {
    response: {
      ok: response.ok,
      status: response.status,
      statusText: response.statusText,
      url: response.url || url,
      headers: response.headers,
    },
    text,
  };
}

interface PreparedSourceRequest {
  url: string;
  init: RequestInit;
  responseType: ResponseType;
  cacheKey: string;
}

function prepareSourceRequest(
  source: SourceConfig,
  reqConfig: RequestConfig,
  vars: Partial<TemplateVariables> = {},
): PreparedSourceRequest {
  const fullVars: TemplateVariables = {
    baseUrl: source.baseUrl,
    vars: source.vars,
    ...vars,
  };

  const rawUrl = interpolateTemplate(reqConfig.url, fullVars);
  const urlObj = new URL(rawUrl, ensureTrailingSlash(source.baseUrl));

  if (reqConfig.queryParams) {
    for (const [key, tplVal] of Object.entries(reqConfig.queryParams)) {
      const val = interpolateTemplate(tplVal, fullVars);
      if (val !== '') {
        urlObj.searchParams.set(key, val);
      }
    }
  }

  const method = (reqConfig.method ?? 'GET').toUpperCase();
  const headers = new Headers();

  for (const [k, v] of Object.entries(source.headers ?? {})) {
    headers.set(k, interpolateTemplate(v, fullVars));
  }
  for (const [k, v] of Object.entries(reqConfig.headers ?? {})) {
    headers.set(k, interpolateTemplate(v, fullVars));
  }

  let body: string | undefined;
  if (method === 'POST' && reqConfig.formBody) {
    const params = new URLSearchParams();
    for (const [k, tplVal] of Object.entries(reqConfig.formBody)) {
      params.append(k, interpolateTemplate(tplVal, fullVars));
    }
    body = params.toString();
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8');
    }
  } else if (method === 'POST' && reqConfig.jsonBody) {
    body = JSON.stringify(interpolateUnknown(reqConfig.jsonBody, fullVars));
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
  }

  const serializedHeaders = Object.entries(serializeHeadersInit(headers))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v}`)
    .join('\n');
  const url = urlObj.toString();
  const responseType = reqConfig.responseType ?? 'html';
  const scriptKey = JSON.stringify(reqConfig.scriptJson ?? null);
  const flightKey = JSON.stringify(reqConfig.flightMatchKeys ?? null);
  const cacheKey = `${method} ${url}\n${responseType}\n${serializedHeaders}\n${body ?? ''}\n${scriptKey}\n${flightKey}`;

  return {
    url,
    init: { method, headers, body },
    responseType,
    cacheKey,
  };
}

export function isSameSourceRequest(
  source: SourceConfig,
  reqA: RequestConfig,
  reqB: RequestConfig,
  vars: Partial<TemplateVariables> = {},
): boolean {
  try {
    return (
      prepareSourceRequest(source, reqA, vars).cacheKey ===
      prepareSourceRequest(source, reqB, vars).cacheKey
    );
  } catch {
    return false;
  }
}

export function extractJsonFromHtmlScript(
  html: string,
  cfg: ScriptJsonExtractionConfig,
  sourceName: string,
): unknown {
  const doc = parseHtmlDocument(html);
  const scripts = cfg.selector
    ? Array.from(doc.querySelectorAll(cfg.selector))
    : Array.from(doc.querySelectorAll('script'));
  const re = cfg.regex ? new RegExp(cfg.regex) : null;

  for (const scriptEl of scripts) {
    const rawScript = (scriptEl.textContent ?? '').trim();
    if (!rawScript) continue;

    if (re) {
      const match = re.exec(rawScript);
      if (!match) continue;
      const candidate = (match[1] ?? match[0] ?? '').trim();
      if (!candidate) continue;
      try {
        return JSON.parse(candidate);
      } catch {
        continue;
      }
    }

    try {
      return JSON.parse(rawScript);
    } catch {
      continue;
    }
  }

  throw new Error(`Unable to extract embedded script JSON from ${sourceName}.`);
}

function collectMatchingObjects(
  node: unknown,
  requiredKeys: string[],
  out: unknown[],
  seen = new WeakSet<object>(),
): void {
  if (!node || typeof node !== 'object') return;
  if (seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const item of node) collectMatchingObjects(item, requiredKeys, out, seen);
    return;
  }
  const rec = node as Record<string, unknown>;
  if (
    requiredKeys.length > 0 &&
    requiredKeys.every((k) => Object.prototype.hasOwnProperty.call(rec, k))
  ) {
    out.push(rec);
  }
  for (const val of Object.values(rec)) {
    collectMatchingObjects(val, requiredKeys, out, seen);
  }
}

function unescapeNextJsChunk(rawEscaped: string): string {
  try {
    return JSON.parse(`"${rawEscaped}"`) as string;
  } catch {
    return rawEscaped
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '\t');
  }
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function scanJsonValuesInText(text: string): unknown[] {
  const results: unknown[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== '{' && ch !== '[') {
      i += 1;
      continue;
    }
    const open = ch;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let end = -1;
    for (let j = i; j < text.length; j += 1) {
      const c = text[j];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (c === '\\') {
          escaped = true;
        } else if (c === '"') {
          inStr = false;
        }
        continue;
      }
      if (c === '"') {
        inStr = true;
      } else if (c === open) {
        depth += 1;
      } else if (c === close) {
        depth -= 1;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }
    if (end > i) {
      const slice = text.slice(i, end);
      try {
        results.push(JSON.parse(slice));
        i = end;
        continue;
      } catch {
        // Not valid standalone JSON, advance past opening brace
      }
    }
    i += 1;
  }
  return results;
}

const FLIGHT_UNRESOLVED = Symbol('flight_unresolved');

function parseFlightJsonAt(
  body: string,
  start: number,
): { value: unknown; end: number; ok: boolean } {
  if (start >= body.length) return { value: undefined, end: start, ok: false };
  const first = body[start];

  if (first === '{' || first === '[') {
    const open = first;
    const close = open === '{' ? '}' : ']';
    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (let i = start; i < body.length; i += 1) {
      const c = body[i];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (c === '\\') {
          escaped = true;
        } else if (c === '"') {
          inStr = false;
        }
        continue;
      }
      if (c === '"') {
        inStr = true;
      } else if (c === open) {
        depth += 1;
      } else if (c === close) {
        depth -= 1;
        if (depth === 0) {
          const end = i + 1;
          try {
            return { value: JSON.parse(body.slice(start, end)), end, ok: true };
          } catch {
            return { value: undefined, end, ok: false };
          }
        }
      }
    }
    return { value: undefined, end: body.length, ok: false };
  }

  if (first === '"') {
    let escaped = false;
    for (let i = start + 1; i < body.length; i += 1) {
      const c = body[i];
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === '"') {
        const end = i + 1;
        try {
          return { value: JSON.parse(body.slice(start, end)), end, ok: true };
        } catch {
          return { value: undefined, end, ok: false };
        }
      }
    }
    return { value: undefined, end: body.length, ok: false };
  }

  if (
    first === '-' ||
    first === 't' ||
    first === 'f' ||
    first === 'n' ||
    (first !== undefined && first >= '0' && first <= '9')
  ) {
    const nl = body.indexOf('\n', start);
    const end = nl === -1 ? body.length : nl;
    const slice = body.slice(start, end).trim();
    try {
      return { value: JSON.parse(slice), end, ok: true };
    } catch {
      return { value: undefined, end, ok: false };
    }
  }

  return { value: undefined, end: start, ok: false };
}

function walkFlightRefSegment(value: unknown, segment: string): unknown {
  if (!value || typeof value !== 'object') return FLIGHT_UNRESOLVED;
  if (Array.isArray(value)) {
    if (value.length >= 4 && value[0] === '$') {
      if (segment === 'type') return value[1];
      if (segment === 'key') return value[2];
      if (segment === 'props') return value[3];
    }
    if (/^\d+$/.test(segment)) {
      const idx = Number.parseInt(segment, 10);
      return idx < value.length ? value[idx] : FLIGHT_UNRESOLVED;
    }
    return FLIGHT_UNRESOLVED;
  }
  const rec = value as Record<string, unknown>;
  return Object.prototype.hasOwnProperty.call(rec, segment) ? rec[segment] : FLIGHT_UNRESOLVED;
}

interface FlightResolverContext {
  chunkCache: Map<string, string>;
  modelCache: Map<string, unknown>;
  modelMemo: Map<string, unknown>;
  nodeMemo: WeakMap<object, unknown>;
  activeNodes: WeakSet<object>;
}

function resolveFlightModelRef(
  reference: string,
  ctx: FlightResolverContext,
  resolving: Set<string>,
): unknown {
  const segments = reference.split(':');
  const id = segments[0] ?? '';
  if (!id) return FLIGHT_UNRESOLVED;

  if (segments.length === 1 && ctx.chunkCache.has(id)) {
    return ctx.chunkCache.get(id);
  }

  if (ctx.modelMemo.has(reference)) {
    return ctx.modelMemo.get(reference);
  }

  if (resolving.has(reference)) {
    return FLIGHT_UNRESOLVED;
  }

  if (!ctx.modelCache.has(id)) {
    return FLIGHT_UNRESOLVED;
  }

  const nextResolving = new Set(resolving);
  nextResolving.add(reference);

  let value: unknown = ctx.modelCache.get(id);
  for (let i = 1; i < segments.length; i += 1) {
    if (typeof value === 'string' && value.startsWith('$') && value.length >= 2) {
      value = resolveFlightValue(value, ctx, nextResolving);
    }
    value = walkFlightRefSegment(value, segments[i]!);
    if (value === FLIGHT_UNRESOLVED) return FLIGHT_UNRESOLVED;
  }

  if (value && typeof value === 'object' && ctx.activeNodes.has(value)) {
    return FLIGHT_UNRESOLVED;
  }

  const resolved = resolveFlightValue(value, ctx, nextResolving);
  if (resolved !== FLIGHT_UNRESOLVED) {
    ctx.modelMemo.set(reference, resolved);
  }
  return resolved;
}

function resolveFlightMapRef(
  id: string,
  ctx: FlightResolverContext,
  resolving: Set<string>,
): unknown {
  const memoKey = `$Q:${id}`;
  if (ctx.modelMemo.has(memoKey)) return ctx.modelMemo.get(memoKey);
  if (resolving.has(memoKey)) return FLIGHT_UNRESOLVED;

  const rawEntries = ctx.modelCache.get(id);
  if (!Array.isArray(rawEntries)) return FLIGHT_UNRESOLVED;

  const nextResolving = new Set(resolving);
  nextResolving.add(memoKey);
  const resolvedEntries = resolveFlightValue(rawEntries, ctx, nextResolving);
  if (!Array.isArray(resolvedEntries)) return FLIGHT_UNRESOLVED;

  const out: Record<string, unknown> = {};
  for (const pair of resolvedEntries) {
    if (Array.isArray(pair) && pair.length >= 2) {
      out[String(pair[0])] = pair[1];
    }
  }
  ctx.modelMemo.set(memoKey, out);
  return out;
}

function resolveFlightSetRef(
  id: string,
  ctx: FlightResolverContext,
  resolving: Set<string>,
): unknown {
  const memoKey = `$W:${id}`;
  if (ctx.modelMemo.has(memoKey)) return ctx.modelMemo.get(memoKey);
  if (resolving.has(memoKey)) return FLIGHT_UNRESOLVED;

  const rawValues = ctx.modelCache.get(id);
  if (!Array.isArray(rawValues)) return FLIGHT_UNRESOLVED;

  const nextResolving = new Set(resolving);
  nextResolving.add(memoKey);
  const resolved = resolveFlightValue(rawValues, ctx, nextResolving);
  if (!Array.isArray(resolved)) return FLIGHT_UNRESOLVED;

  ctx.modelMemo.set(memoKey, resolved);
  return resolved;
}

function resolveFlightValue(
  node: unknown,
  ctx: FlightResolverContext,
  resolving: Set<string>,
): unknown {
  if (typeof node === 'string') {
    if (!node.startsWith('$') || node.length < 2) return node;
    if (node === '$undefined') return null;
    if (node === '$Infinity' || node === '$-Infinity' || node === '$NaN' || node === '$-0') {
      return node.slice(1);
    }
    const tag = node[1];
    if (tag === '$') return node.slice(1);
    if (tag === 'D' || tag === 'n') return node.slice(2);
    if (tag === 'Q') {
      const resolved = resolveFlightMapRef(node.slice(2), ctx, resolving);
      return resolved === FLIGHT_UNRESOLVED ? node : resolved;
    }
    if (tag === 'W') {
      const resolved = resolveFlightSetRef(node.slice(2), ctx, resolving);
      return resolved === FLIGHT_UNRESOLVED ? node : resolved;
    }
    if (tag === 'L' || tag === '@') {
      const resolved = resolveFlightModelRef(node.slice(2), ctx, resolving);
      return resolved === FLIGHT_UNRESOLVED ? node : resolved;
    }
    const resolved = resolveFlightModelRef(node.slice(1), ctx, resolving);
    return resolved === FLIGHT_UNRESOLVED ? node : resolved;
  }

  if (!node || typeof node !== 'object') return node;

  if (ctx.nodeMemo.has(node)) {
    return ctx.nodeMemo.get(node);
  }
  if (ctx.activeNodes.has(node)) {
    return node;
  }

  ctx.activeNodes.add(node);
  try {
    if (Array.isArray(node)) {
      const resolvedArr = node.map((item) => resolveFlightValue(item, ctx, resolving));
      ctx.nodeMemo.set(node, resolvedArr);
      return resolvedArr;
    }
    const rec = node as Record<string, unknown>;
    const resolvedObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      resolvedObj[k] = resolveFlightValue(v, ctx, resolving);
    }
    ctx.nodeMemo.set(node, resolvedObj);
    return resolvedObj;
  } finally {
    ctx.activeNodes.delete(node);
  }
}

function parseFlightStream(body: string): {
  chunkCache: Map<string, string>;
  modelCache: Map<string, unknown>;
  roots: unknown[];
} {
  const chunkCache = new Map<string, string>();
  const modelCache = new Map<string, unknown>();
  const roots: unknown[] = [];

  let pos = 0;
  while (pos < body.length) {
    while (
      pos < body.length &&
      (body[pos] === '\n' || body[pos] === '\r' || body[pos] === ' ' || body[pos] === '\t')
    ) {
      pos += 1;
    }
    if (pos >= body.length) break;

    let idEnd = pos;
    while (idEnd < body.length) {
      const code = body.charCodeAt(idEnd);
      const isHex =
        (code >= 48 && code <= 57) ||
        (code >= 65 && code <= 70) ||
        (code >= 97 && code <= 102);
      if (!isHex) break;
      idEnd += 1;
    }

    if (idEnd === pos || idEnd >= body.length || body[idEnd] !== ':') {
      const nl = body.indexOf('\n', pos);
      if (nl === -1) break;
      pos = nl + 1;
      continue;
    }

    const id = body.slice(pos, idEnd);
    pos = idEnd + 1;
    if (pos >= body.length) break;

    // Binary UTF-8 text chunk: `T<hexByteLen>,<utf8Text>`
    if (body[pos] === 'T') {
      const commaIdx = body.indexOf(',', pos + 1);
      const lenHex = commaIdx !== -1 ? body.slice(pos + 1, commaIdx) : '';
      if (commaIdx !== -1 && /^[0-9a-fA-F]+$/.test(lenHex)) {
        const byteLen = Number.parseInt(lenHex, 16);
        pos = commaIdx + 1;
        const start = pos;
        let bytes = 0;
        while (pos < body.length && bytes < byteLen) {
          const code = body.charCodeAt(pos);
          if (code < 0x80) {
            bytes += 1;
          } else if (code < 0x800) {
            bytes += 2;
          } else if (code >= 0xd800 && code <= 0xdbff && pos + 1 < body.length) {
            bytes += 4;
            pos += 1;
          } else {
            bytes += 3;
          }
          pos += 1;
        }
        const chunkContent = body.slice(start, pos);
        chunkCache.set(id, chunkContent);
        const trimmed = chunkContent.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            const parsed = JSON.parse(trimmed);
            roots.push(parsed);
            if (!modelCache.has(id)) {
              modelCache.set(id, parsed);
            }
          } catch {
            // Plain text T chunk
          }
        }
        continue;
      }
    }

    // Standard JSON model chunk (skipping non-JSON Flight opcodes like I[...], HL[...], E{...}, N...)
    const parsed = parseFlightJsonAt(body, pos);
    if (parsed.ok) {
      modelCache.set(id, parsed.value);
      roots.push(parsed.value);
      pos = parsed.end;
    } else {
      const nl = body.indexOf('\n', pos);
      if (nl === -1) break;
      pos = nl + 1;
    }
  }

  return { chunkCache, modelCache, roots };
}

/**
 * Extrait et résout les objets JSON embarqués dans les chunks Next.js App Router
 * (`self.__next_f.push([1|3,"..."])` ou flux RSC brut `RSC: 1`).
 */
export function extractNextJsFlightObjects(
  html: string,
  requiredKeys: string[] = [],
): unknown[] {
  const pushRe = /self\.__next_f\.push\(\[\s*([13])\s*,\s*"((?:[^"\\]|\\.)*)"\s*\]\)/g;
  const decodedParts: string[] = [];
  for (const match of html.matchAll(pushRe)) {
    const kind = match[1];
    const raw = match[2];
    if (!raw) continue;
    const unescaped = unescapeNextJsChunk(raw);
    if (kind === '1') {
      decodedParts.push(unescaped);
    } else if (kind === '3') {
      try {
        decodedParts.push(decodeBase64Utf8(unescaped));
      } catch {
        // Ignore malformed base64 chunk
      }
    }
  }

  const combined = decodedParts.length > 0 ? decodedParts.join('') : html;
  const { chunkCache, modelCache, roots } = parseFlightStream(combined);

  let resolvedRoots: unknown[];
  if (roots.length > 0) {
    const ctx: FlightResolverContext = {
      chunkCache,
      modelCache,
      modelMemo: new Map<string, unknown>(),
      nodeMemo: new WeakMap<object, unknown>(),
      activeNodes: new WeakSet<object>(),
    };
    resolvedRoots = roots.map((root) => resolveFlightValue(root, ctx, new Set<string>()));
  } else {
    resolvedRoots = scanJsonValuesInText(combined);
  }

  if (requiredKeys.length === 0) {
    return resolvedRoots;
  }

  const matched: unknown[] = [];
  const seen = new WeakSet<object>();
  for (const root of resolvedRoots) {
    collectMatchingObjects(root, requiredKeys, matched, seen);
  }
  return matched;
}

export async function fetchSourceResponse(
  source: SourceConfig,
  reqConfig: RequestConfig,
  vars: Partial<TemplateVariables> = {},
  timeoutMs = 15_000,
): Promise<FetchedResponse> {
  const fullVars: TemplateVariables = {
    baseUrl: source.baseUrl,
    vars: source.vars,
    ...vars,
  };
  const { url, init, responseType } = prepareSourceRequest(source, reqConfig, vars);

  let { response, text } = await executeTimedFetch(url, init, source, timeoutMs);

  // Certains sites retournent HTTP 403 tant qu'un cookie de session initial n'a pas été déposé via warmupUrl.
  if (response.status === 403 && source.warmupUrl) {
    const resolvedWarmup = new URL(
      interpolateTemplate(source.warmupUrl, fullVars),
      ensureTrailingSlash(source.baseUrl),
    ).toString();
    if (resolvedWarmup !== url) {
      const warmupHeaders = new Headers();
      for (const [k, v] of Object.entries(source.headers ?? {})) {
        warmupHeaders.set(k, interpolateTemplate(v, fullVars));
      }
      await executeTimedFetch(
        resolvedWarmup,
        { method: 'GET', headers: warmupHeaders },
        source,
        timeoutMs,
      );
      ({ response, text } = await executeTimedFetch(url, init, source, timeoutMs));
    }
  }

  if (!response.ok) {
    throw new SourceHttpError({
      sourceId: source.id,
      url,
      status: response.status,
      statusText: response.statusText,
    });
  }

  let json: unknown = undefined;
  if (responseType === 'nextjs-flight') {
    json = extractNextJsFlightObjects(text, reqConfig.flightMatchKeys ?? []);
  } else if (responseType === 'json' || responseType === 'json-html') {
    if (reqConfig.scriptJson) {
      json = extractJsonFromHtmlScript(text, reqConfig.scriptJson, source.name);
    } else if (responseType === 'json' && !text.trim()) {
      json = [];
    } else {
      try {
        json = JSON.parse(text);
      } catch {
        // Detect Cloudflare / HTML challenge pages served with HTTP 200 or 403 before throwing generic JSON error
        if (responseType === 'json') {
          const looksHtmlOrCf =
            isCloudflareResponse(response.status, response.headers, text) ||
            /<html|<!doctype|attention required|just a moment|cloudflare/i.test(text.slice(0, 1500));
          if (looksHtmlOrCf) {
            throwCloudflareError(source, response.status, 'no_tab', url);
          }
          throw new Error(`Invalid JSON response received from ${source.name}.`);
        }
      }
    }
  }

  return {
    text,
    json,
    finalUrl: response.url || url,
    status: response.status,
  };
}
