/** The small, opt-in library exchange. Never serialize a native DB row or a sync payload here. */
export const PORTABLE_BYTES = 8 * 1024 * 1024;
export const PORTABLE_FORMAT = 'kumoyomi.library' as const;

export interface PortableLibrary {
  format: typeof PORTABLE_FORMAT;
  version: 1;
  platform: 'android' | 'browser';
  exportedAt: number;
  items: PortableItem[];
}
export interface PortableItem {
  url: string;
  title: string;
  favorite: boolean;
  categories: string[];
  updatedAt: number;
  progress?: PortableProgress | null;
}
export interface PortableProgress {
  url?: string | null;
  number?: number | null;
  pageIndex: number;
  totalPages: number;
  readAt: number;
}

const allowedKeys = new Set(['title_no', 'episode_no', 'id', 'manga_id', 'chapter_id']);
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const privateSuffix = /\.(?:local|localhost|internal|lan|home|test|onion|i2p|corp|intranet)$/;
const invalidSegments = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

/** No signed query, fragment, credentials or origin supplied by an extension goes into the file. */
export function cleanUrl(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > 2048 || /[^\x21-\x7e]|[\\<>"^{}|\x60]|%(?![\da-f]{2})/i.test(raw)) return null;
  const parts = /^(https?):\/\/([a-z0-9.-]+)(\/[^?#]*)(?:\?([^#]*))?(?:#.*)?$/i.exec(raw);
  if (!parts) return null;
  const host = parts[2]!.toLowerCase();
  const path = parts[3]!.replace(/\/+$/, '');
  if (!path || invalidSegments.test(path) || path.includes('//') || /[\[\]]|%(?:[01][a-f0-9]|7f|5c)/i.test(path)
    || host.length > 253 || !/\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(host)
    || /(?:^|\.)home\.arpa$/.test(host)
    || privateSuffix.test(host) || !host.split('.').every(value => label.test(value))) return null;
  const params = new Map<string, string>();
  for (const pair of (parts[4] ?? '').split('&')) {
    const key = pair.split('=', 1)[0]!;
    if (!allowedKeys.has(key)) continue;
    const value = pair.slice(key.length + 1);
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(value) || params.has(key)) return null;
    params.set(key, value);
  }
  const query = Array.from(params.keys()).sort().map(key => key + '=' + params.get(key)).join('&');
  return parts[1]!.toLowerCase() + '://' + host + path + (query ? '?' + query : '');
}

export function urlKey(raw: string): string | null {
  const clean = cleanUrl(raw);
  if (!clean) return null;
  const key = clean.replace(/^https?:\/\/(?:www\.(?=[^/]+\.))?/, '');
  const webtoon = /^(?:m\.)?webtoons\.com\/([a-z]{2,3}(?:-[a-z]{2,8})?)(\/[^?]*)?\?(.+)$/i.exec(key);
  if (webtoon) {
    const section = /^\/(?:canvas|challenge)(?:\/|$)/i.test(webtoon[2] ?? '') ? '/canvas' : '';
    const params = new URLSearchParams(webtoon[3]);
    const title = params.get('title_no');
    const episode = params.get('episode_no');
    if (title && /^\d+$/.test(title)) {
      return 'webtoons.com/' + webtoon[1]!.toLowerCase() + section + '?' + (episode ? 'episode_no=' + episode + '&' : '') + 'title_no=' + title;
    }
  }
  return key;
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid KumoYomi portable library');
}

function checkedText(value: unknown, limit: number): string {
  check(typeof value === 'string' && value.trim() && value.trim().length <= limit && !/[\u0000-\u001f\u007f-\u009f]/.test(value));
  return value.trim();
}

function validate(data: PortableLibrary, now: number): PortableLibrary {
  function timestamp(value: number): number {
    check(Number.isSafeInteger(value) && value > 0 && value <= now + 86_400_000);
    return value;
  }
  function position(progress: PortableProgress): PortableProgress {
    const { number, pageIndex, totalPages, readAt } = progress;
    const url = progress.url == null ? null : cleanUrl(progress.url);
    check(progress.url == null || url);
    check(number == null || (Number.isFinite(number) && number >= 0 && number <= 1_000_000));
    check(url || number != null);
    check(Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < 100_000);
    check(Number.isInteger(totalPages) && (totalPages === 0 || (totalPages > pageIndex && totalPages <= 100_000)));
    return { url, number: number ?? null, pageIndex, totalPages, readAt: timestamp(readAt) };
  }
  check(data && data.format === PORTABLE_FORMAT && data.version === 1);
  check(data.platform === 'browser' || data.platform === 'android');
  check(Array.isArray(data.items) && data.items.length <= 10_000);
  const seen = new Set<string>();
  const items = data.items.map(item => {
    check(item && typeof item.favorite === 'boolean' && (item.favorite || item.progress != null));
    const url = cleanUrl(item.url);
    const key = url && urlKey(url);
    check(url && key && !seen.has(key));
    seen.add(key);
    check(Array.isArray(item.categories) && item.categories.length <= 50);
    check(item.favorite || item.categories.length === 0);
    return {
      url,
      title: checkedText(item.title, 512),
      favorite: item.favorite,
      categories: [...new Set(item.categories.map(name => checkedText(name, 100)))],
      updatedAt: timestamp(item.updatedAt),
      progress: item.progress == null ? null : position(item.progress),
    };
  });
  return { format: PORTABLE_FORMAT, version: 1, platform: data.platform, exportedAt: timestamp(data.exportedAt), items };
}

function bounded(text: string): string {
  check(text.length <= PORTABLE_BYTES && new TextEncoder().encode(text).length <= PORTABLE_BYTES);
  return text;
}

export function parseLibrary(text: string, now = Date.now()): PortableLibrary {
  return validate(JSON.parse(bounded(text)), now);
}

export function serializeLibrary(data: PortableLibrary, now = Date.now()): string {
  return bounded(JSON.stringify(validate(data, now)));
}
