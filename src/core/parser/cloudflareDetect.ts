const STRICT_CHALLENGE_TITLE_RE =
  /^(?:just a moment|un instant|attention required!?|checking your browser|ddos-guard|one more step|please wait)\b/i;

/**
 * Strict title check for Cloudflare / DDoS-Guard interstitials.
 * Avoids false positives on regular manga titles containing words like "Instant" or "Vérification".
 */
export function looksLikeCloudflareChallengeTitle(title?: string): boolean {
  if (!title) return false;
  const trimmed = title.trim();
  if (!trimmed || trimmed.length > 72) return false;
  return STRICT_CHALLENGE_TITLE_RE.test(trimmed);
}

/**
 * Detects whether an HTTP response is a Cloudflare / anti-bot interstitial challenge
 * (distinguishing interactive challenges from ordinary HTTP 429 rate-limits or normal pages
 * that merely embed a Turnstile widget in a login/comment form).
 */
export function isCloudflareChallengeResponse(
  status: number,
  headers: Headers | Record<string, string | undefined>,
  bodyText: string,
): boolean {
  const getHeader = (name: string): string | undefined => {
    if (headers instanceof Headers) return headers.get(name) ?? undefined;
    const lowerName = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lowerName) return v;
    }
    return undefined;
  };

  const cfMitigated = getHeader('cf-mitigated');
  if (cfMitigated?.toLowerCase() === 'challenge') {
    return true;
  }

  if (status === 403 || status === 503 || status === 429) {
    const lower = bodyText.toLowerCase();
    // Explicit interstitial markers
    if (
      lower.includes('<title>just a moment...</title>') ||
      lower.includes('<title>un instant...</title>') ||
      lower.includes('/cdn-cgi/challenge-platform/') ||
      lower.includes('cf-browser-verification') ||
      lower.includes('enable javascript and cookies to continue') ||
      lower.includes('_cf_chl_opt') ||
      lower.includes('id="challenge-running"') ||
      lower.includes('id="challenge-stage"') ||
      lower.includes('id="cf-challenge-running"')
    ) {
      return true;
    }
    // For 403/503 only (not plain 429 rate-limits), also detect Cloudflare WAF/block interstitials
    if (status !== 429) {
      const serverHeader = (getHeader('server') ?? '').toLowerCase();
      const hasCfRay = Boolean(getHeader('cf-ray'));
      const isCfServer = hasCfRay || serverHeader.includes('cloudflare');
      if (
        lower.includes('challenges.cloudflare.com') ||
        lower.includes('attention required! | cloudflare') ||
        lower.includes('/cdn-cgi/styles/cf.errors.css') ||
        (isCfServer && lower.includes('cloudflare ray id'))
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Distinguishes a pure HTTP 429 rate-limit (no CF challenge) from an interactive CF challenge.
 */
export function isPureRateLimitResponse(
  status: number,
  headers: Headers | Record<string, string | undefined>,
  bodyText: string,
): boolean {
  return status === 429 && !isCloudflareChallengeResponse(status, headers, bodyText);
}
