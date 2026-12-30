import { ExternalLink, ImageOff, Loader2, RefreshCw, ShieldAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  onCloudflareDomainUnlocked,
  openExternalTab,
  requestCloudflareVerificationPopup,
} from '@/src/core/extension/browserBridge';
import { useTranslation } from '@/src/core/i18n';
import {
  clearHostCooldown,
  fetchImageAsBlobUrl,
  getCachedScopeBlobUrl,
  ImageCloudflareError,
  type ImageFetchPriority,
  ImageRateLimitError,
} from '@/src/core/image-loader/blobImageLoader';

interface AntiHotlinkImageProps {
  src?: string;
  referer?: string;
  scopeId?: string;
  offlineChapterId?: string;
  chapterId?: string;
  pageIndex?: number;
  alt: string;
  className?: string;
  placeholderClassName?: string;
  loadingLabel?: string;
  priority?: ImageFetchPriority;
  eager?: boolean;
  showRetry?: boolean;
  onImageLoad?: (dims?: { width: number; height: number }) => void;
}

export function AntiHotlinkImage({
  src,
  referer,
  scopeId = 'covers',
  offlineChapterId,
  chapterId,
  pageIndex,
  alt,
  className = '',
  placeholderClassName,
  loadingLabel,
  priority = 'high',
  eager = false,
  showRetry = false,
  onImageLoad,
}: AntiHotlinkImageProps) {
  const { t } = useTranslation();
  const [blobSrc, setBlobSrc] = useState<string | null>(() =>
    src ? getCachedScopeBlobUrl(scopeId, src) : null,
  );
  const [directFallback, setDirectFallback] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(() =>
    Boolean(src && !getCachedScopeBlobUrl(scopeId, src)),
  );
  const [error, setError] = useState<boolean>(false);
  const [errorKind, setErrorKind] = useState<'cloudflare' | 'rate_limit' | 'generic' | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<number>(0);
  const [unlockingCf, setUnlockingCf] = useState<boolean>(false);
  const [waitingTabUnlock, setWaitingTabUnlock] = useState<boolean>(false);

  const unlockTargetUrl = referer || src;

  useEffect(() => {
    if (errorKind !== 'cloudflare' || !unlockTargetUrl) return;
    return onCloudflareDomainUnlocked(unlockTargetUrl, () => {
      if (src) clearHostCooldown(src);
      setWaitingTabUnlock(false);
      setAttempt((n) => n + 1);
    });
  }, [errorKind, unlockTargetUrl, src]);

  useEffect(() => {
    if (!waitingTabUnlock || !src) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fired = false;

    const scheduleRetry = () => {
      if (fired || document.visibilityState !== 'visible') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (fired) return;
        fired = true;
        setWaitingTabUnlock(false);
        clearHostCooldown(src);
        setAttempt((n) => n + 1);
      }, 300);
    };

    window.addEventListener('focus', scheduleRetry);
    document.addEventListener('visibilitychange', scheduleRetry);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', scheduleRetry);
      document.removeEventListener('visibilitychange', scheduleRetry);
    };
  }, [waitingTabUnlock, src]);

  useEffect(() => {
    let active = true;
    if (!src) {
      setBlobSrc(null);
      setDirectFallback(false);
      setLoading(false);
      setError(false);
      setErrorKind(null);
      setErrorMessage(null);
      return;
    }

    const syncCached = attempt === 0 ? getCachedScopeBlobUrl(scopeId, src) : null;
    if (syncCached) {
      setBlobSrc(syncCached);
      setDirectFallback(false);
      setLoading(false);
      setError(false);
      setErrorKind(null);
      setErrorMessage(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setDirectFallback(false);
    setError(false);
    setErrorKind(null);
    setErrorMessage(null);

    fetchImageAsBlobUrl(src, referer, scopeId, {
      priority,
      offlineChapterId,
      pageIndex,
      chapterId,
      signal: controller.signal,
    })
      .then((objectUrl) => {
        if (!active) return;
        setBlobSrc(objectUrl);
        setLoading(false);
      })
      .catch((err) => {
        if (!active || controller.signal.aborted) return;
        if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') return;
        setErrorMessage(err instanceof Error ? err.message : null);
        // Ne pas contourner le limiteur anti-bot / Cloudflare avec un repli <img> brut
        if (err instanceof ImageCloudflareError || err instanceof ImageRateLimitError) {
          setBlobSrc(null);
          setDirectFallback(false);
          setErrorKind(err instanceof ImageCloudflareError ? 'cloudflare' : 'rate_limit');
          setError(true);
          setLoading(false);
          return;
        }
        setErrorKind('generic');
        // Dernier repli : balise <img> native (Sec-Fetch-Dest: image, mode no-cors + règle DNR Referer)
        setBlobSrc(null);
        setDirectFallback(true);
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [src, referer, scopeId, priority, offlineChapterId, chapterId, pageIndex, attempt]);

  const boxClass = placeholderClassName ?? className;

  if (!src) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-zinc-900/90 text-zinc-600 ${boxClass}`}
      >
        <ImageOff className="h-6 w-6 opacity-60" />
      </div>
    );
  }

  if (loading) {
    return (
      <div
        className={`relative flex flex-col items-center justify-center gap-3 overflow-hidden border border-[var(--ky-border)] bg-[var(--ky-surface-2)] text-[var(--ky-text-secondary)] ${boxClass}`}
      >
        <div className="pointer-events-none absolute inset-0 animate-pulse bg-gradient-to-br from-slate-800/35 via-transparent to-[var(--ky-accent-soft)]" />
        <Loader2 className="relative h-7 w-7 animate-spin text-[var(--ky-accent)]" />
        {loadingLabel && (
          <span className="relative px-3 text-center text-xs font-medium text-[var(--ky-text-secondary)]">
            {loadingLabel}
          </span>
        )}
      </div>
    );
  }

  const resolvedSrc = blobSrc ?? (directFallback ? src : null);

  if (error || !resolvedSrc) {
    const isCf = errorKind === 'cloudflare';
    return (
      <div
        className={`flex flex-col items-center justify-center gap-2 bg-[var(--ky-surface-2)] p-4 text-center text-xs ${
          isCf ? 'text-[var(--ky-warning-text)]' : 'text-[var(--ky-text-muted)]'
        } ${boxClass}`}
      >
        {isCf ? (
          <ShieldAlert className="h-6 w-6 text-amber-400" />
        ) : (
          <ImageOff className="h-6 w-6 text-[var(--ky-text-soft)]" />
        )}
        <span>{isCf ? t('image.cloudflareBlocked') : t('image.unavailable')}</span>
        {errorMessage && !isCf && (
          <span className="max-w-xs truncate text-[11px] opacity-70">{errorMessage}</span>
        )}
        {showRetry && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {isCf && unlockTargetUrl && (
              <>
                <button
                  type="button"
                  disabled={unlockingCf}
                  onClick={(e) => {
                    e.stopPropagation();
                    setUnlockingCf(true);
                    const probeUrl = src || unlockTargetUrl;
                    const strictProbe = Boolean(src && referer && src !== referer);
                    void requestCloudflareVerificationPopup(unlockTargetUrl, {
                      probeUrl,
                      strictProbe,
                    })
                      .then((res) => {
                        if (res.unlocked) setAttempt((n) => n + 1);
                      })
                      .finally(() => setUnlockingCf(false));
                  }}
                  className="ky-btn-primary inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium disabled:opacity-60"
                >
                  {unlockingCf ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ShieldAlert className="h-3.5 w-3.5" />
                  )}
                  {unlockingCf ? t('cf.verifying') : t('cf.openPopup')}
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setWaitingTabUnlock(true);
                    void openExternalTab(unlockTargetUrl);
                  }}
                  title={t('cf.openTabTitle')}
                  className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  {t('cf.openTab')}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (src) clearHostCooldown(src);
                setWaitingTabUnlock(false);
                setAttempt((n) => n + 1);
              }}
              className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('common.retry')}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <img
      src={resolvedSrc}
      alt={alt}
      draggable={false}
      onDragStart={(e) => e.preventDefault()}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      onLoad={(e) =>
        onImageLoad?.({
          width: e.currentTarget.naturalWidth,
          height: e.currentTarget.naturalHeight,
        })
      }
      onError={() => setError(true)}
      className={className}
    />
  );
}
