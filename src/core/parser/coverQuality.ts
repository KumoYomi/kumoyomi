const THUMB_PATH_RE = /\/(?:wp-content\/uploads|uploads|covers|manga|series)\//i;
const CROPPED_SUFFIX_RE = /^(.+)-(\d{2,4})x(\d{2,4})(\.(?:jpe?g|png|webp|avif))$/i;
const SMALL_SUFFIX_RE = /-small(\.(?:jpe?g|png|webp|avif))$/i;
const MANGADEX_COVER_PATH_RE = /^\/covers\//i;
const MANGADEX_SIZE_SUFFIX_RE = /\.(256|512)\.(jpe?g|webp)$/i;
const JETPACK_HOST_RE = /^i[0-3]\.wp\.com$/i;
const CF_IMAGE_SEG_RE = /(\/cdn-cgi\/image\/)([^/]+)(\/.*)$/i;
const LAZY_PLACEHOLDER_RE = /^data:image\/(?:svg\+xml|gif)/i;

export function isLazyPlaceholderDataUrl(url: string): boolean {
  return LAZY_PLACEHOLDER_RE.test(url.trim());
}

/**
 * Selects the highest-resolution candidate URL from an HTML `srcset` attribute,
 * preserving commas inside URLs such as Jetpack `?resize=175,238` or Cloudflare `/cdn-cgi/image/width=300,quality=80/`.
 */
export function pickLargestSrcsetUrl(srcset: string): string {
  const trimmed = srcset.trim();
  if (!trimmed) return '';

  // Split safely on comma followed by whitespace and the start of a new URL candidate
  const rawEntries = trimmed.split(/,\s+(?=(?:https?:\/\/|\/\/|\/|\.{1,2}\/|data:))/i);
  const candidates: Array<{ url: string; score: number; hasW: boolean; order: number }> = [];

  for (let i = 0; i < rawEntries.length; i += 1) {
    const entry = rawEntries[i]!.trim().replace(/,+$/, '').trim();
    if (!entry) continue;
    const match = /^(\S+)(?:\s+(\d+(?:\.\d+)?)(w|x))?/i.exec(entry);
    const url = match?.[1]?.trim() ?? '';
    if (!url || isLazyPlaceholderDataUrl(url)) continue;

    const num = match?.[2] ? Number.parseFloat(match[2]) : Number.NaN;
    const unit = match?.[3]?.toLowerCase() ?? '';
    const hasW = unit === 'w' && Number.isFinite(num);
    const score = Number.isFinite(num)
      ? unit === 'w'
        ? num
        : unit === 'x'
          ? num * 100
          : 0
      : 0;
    candidates.push({ url, score, hasW, order: i });
  }

  if (candidates.length === 0) return '';

  const withWidth = candidates.filter((c) => c.hasW);
  const pool = withWidth.length > 0 ? withWidth : candidates;
  const anyPositive = pool.some((c) => c.score > 0);
  if (!anyPositive) {
    return pool[pool.length - 1]!.url;
  }

  let best = pool[0]!;
  for (let i = 1; i < pool.length; i += 1) {
    const cur = pool[i]!;
    if (cur.score > best.score || (cur.score === best.score && cur.order > best.order)) {
      best = cur;
    }
  }
  return best.url;
}

function parseFirstInt(value: string | null): number | null {
  if (!value) return null;
  const m = /^(\d+)/.exec(value.trim());
  if (!m?.[1]) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) ? n : null;
}

function getMangaDexQualityRank(url: string | undefined): number | null {
  if (!url) return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.hostname.toLowerCase() !== 'uploads.mangadex.org') return null;
    if (!MANGADEX_COVER_PATH_RE.test(parsed.pathname)) return null;
    const m = MANGADEX_SIZE_SUFFIX_RE.exec(parsed.pathname);
    if (!m?.[1]) return 3; // original full-resolution file
    if (m[1] === '512') return 2;
    if (m[1] === '256') return 1;
    return 0;
  } catch {
    return null;
  }
}

export function isLowResCoverUrl(url: string | undefined): boolean {
  const trimmed = url?.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return false;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;

    if (host === 'uploads.mangadex.org' && MANGADEX_COVER_PATH_RE.test(pathname)) {
      if (/\.256\.(?:jpe?g|webp)$/i.test(pathname)) return true;
    }

    const croppedMatch = CROPPED_SUFFIX_RE.exec(pathname);
    if (croppedMatch?.[2]) {
      const w = Number.parseInt(croppedMatch[2], 10);
      if (Number.isFinite(w) && w < 450) return true;
    }

    if (JETPACK_HOST_RE.test(host)) {
      for (const param of ['resize', 'fit', 'w']) {
        const w = parseFirstInt(parsed.searchParams.get(param));
        if (w !== null && w < 450) return true;
      }
    }

    if (pathname === '/_next/image') {
      const w = parseFirstInt(parsed.searchParams.get('w'));
      if (w !== null && w < 450) return true;
    }

    if (SMALL_SUFFIX_RE.test(pathname)) {
      return true;
    }

    const cfMatch = CF_IMAGE_SEG_RE.exec(pathname);
    if (cfMatch?.[2]) {
      const widthToken = /(?:^|,)(?:width|w)=(\d+)/i.exec(cfMatch[2]);
      if (widthToken?.[1]) {
        const w = Number.parseInt(widthToken[1], 10);
        if (Number.isFinite(w) && w < 450) return true;
      }
    }
  } catch {
    return false;
  }

  return false;
}

/**
 * Rewrites known low-resolution thumbnail URLs (MangaDex `.256.jpg`, WordPress `-193x278`,
 * Jetpack Photon `?resize=`, Next.js `/_next/image`, PizzaReader `-small`, Cloudflare Image Resizing)
 * to higher-resolution cover URLs.
 */
export function upgradeCoverImageUrl(
  rawUrl: string | undefined,
  opts?: { mode?: 'catalogue' | 'detail' },
): string | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('blob:') || trimmed.startsWith('data:')) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) return trimmed;

  const mode = opts?.mode ?? 'detail';

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    let changed = false;

    // 1) MangaDex covers: `.256.jpg` -> `.512.jpg` (catalogue) or original full-res (detail)
    if (host === 'uploads.mangadex.org' && MANGADEX_COVER_PATH_RE.test(parsed.pathname)) {
      if (mode === 'catalogue') {
        if (/\.256\.(?:jpe?g|webp)$/i.test(parsed.pathname)) {
          parsed.pathname = parsed.pathname.replace(/\.256\.(?:jpe?g|webp)$/i, '.512.jpg');
          changed = true;
        }
      } else if (MANGADEX_SIZE_SUFFIX_RE.test(parsed.pathname)) {
        parsed.pathname = parsed.pathname.replace(MANGADEX_SIZE_SUFFIX_RE, '');
        changed = true;
      }
    }

    // 2) WordPress Jetpack / Photon (`i0.wp.com` .. `i3.wp.com`)
    if (JETPACK_HOST_RE.test(host)) {
      const resizeW = parseFirstInt(parsed.searchParams.get('resize'));
      const fitW = parseFirstInt(parsed.searchParams.get('fit'));
      const paramW = parseFirstInt(parsed.searchParams.get('w'));
      if (
        (resizeW !== null && resizeW < 450) ||
        (fitW !== null && fitW < 450) ||
        (paramW !== null && paramW < 450)
      ) {
        parsed.searchParams.delete('resize');
        parsed.searchParams.delete('fit');
        parsed.searchParams.delete('w');
        parsed.searchParams.delete('h');
        parsed.searchParams.delete('crop');
        changed = true;
      }
      const jpCrop = CROPPED_SUFFIX_RE.exec(parsed.pathname);
      if (jpCrop?.[1] && jpCrop[2] && jpCrop[4]) {
        const w = Number.parseInt(jpCrop[2], 10);
        if (Number.isFinite(w) && w < 450) {
          parsed.pathname = `${jpCrop[1]}${jpCrop[4]}`;
          changed = true;
        }
      }
    }

    // 3) WordPress / generic cropped thumbnails (e.g. `-175x238.jpg`, `-193x278.webp`)
    if (THUMB_PATH_RE.test(parsed.pathname)) {
      const cropMatch = CROPPED_SUFFIX_RE.exec(parsed.pathname);
      if (cropMatch?.[1] && cropMatch[2] && cropMatch[3] && cropMatch[4]) {
        const w = Number.parseInt(cropMatch[2], 10);
        const h = Number.parseInt(cropMatch[3], 10);
        if (Number.isFinite(w) && Number.isFinite(h) && w < 450 && h < 650) {
          parsed.pathname = `${cropMatch[1]}${cropMatch[4]}`;
          changed = true;
        }
      }
    }

    // 4) Next.js `/_next/image` optimizer
    if (parsed.pathname === '/_next/image') {
      const w = parseFirstInt(parsed.searchParams.get('w'));
      if (w !== null && w < 640) {
        parsed.searchParams.set('w', '640');
        const q = parseFirstInt(parsed.searchParams.get('q'));
        if (q === null || q < 90) {
          parsed.searchParams.set('q', '90');
        }
        changed = true;
      }
    }

    // 5) PizzaReader / `-small` thumbnails
    if (SMALL_SUFFIX_RE.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(SMALL_SUFFIX_RE, '$1');
      changed = true;
    }

    // 6) Cloudflare Image Resizing (`/cdn-cgi/image/width=300,quality=80/...`)
    const cfMatch = CF_IMAGE_SEG_RE.exec(parsed.pathname);
    if (cfMatch?.[1] && cfMatch[2] && cfMatch[3]) {
      const optsRaw = cfMatch[2];
      let nextOpts = optsRaw;
      let bumped = false;

      const nextOptsWidth = nextOpts.replace(/(^|,)(width|w)=(\d+)/gi, (full, sep, key, val) => {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n) && n < 450) {
          bumped = true;
          return `${sep}${key}=640`;
        }
        return full;
      });
      if (bumped) {
        nextOpts = nextOptsWidth.replace(/(^|,)(quality|q)=(\d+)/gi, (full, sep, key, val) => {
          const n = Number.parseInt(val, 10);
          if (Number.isFinite(n) && n < 85) {
            return `${sep}${key}=90`;
          }
          return full;
        });
        parsed.pathname = `${cfMatch[1]}${nextOpts}${cfMatch[3]}`;
        changed = true;
      }
    }

    return changed ? parsed.toString() : trimmed;
  } catch {
    return trimmed;
  }
}

export function shouldReplaceCoverUrl(
  currentUrl: string | undefined,
  candidateUrl: string | undefined,
): boolean {
  const next = candidateUrl?.trim();
  if (!next) return false;
  const cur = currentUrl?.trim();
  if (!cur) return true;
  if (cur === next) return false;

  if (isLowResCoverUrl(cur) && !isLowResCoverUrl(next)) {
    return true;
  }

  const curRank = getMangaDexQualityRank(cur);
  const nextRank = getMangaDexQualityRank(next);
  if (curRank !== null && nextRank !== null && nextRank > curRank) {
    return true;
  }

  return false;
}
