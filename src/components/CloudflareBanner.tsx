import { ExternalLink, Loader2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  getLastCloudflareUnlockTime,
  onCloudflareDomainUnlocked,
  openExternalTab,
  requestCloudflareVerificationPopup,
} from '@/src/core/extension/browserBridge';
import { useTranslation } from '@/src/core/i18n';

interface CloudflareBannerProps {
  sourceName: string;
  url: string;
  probeUrl?: string;
  onRetry?: () => void;
  onDismiss?: () => void;
  compact?: boolean;
}

export function CloudflareBanner({
  sourceName,
  url,
  probeUrl,
  onRetry,
  onDismiss,
  compact = false,
}: CloudflareBannerProps) {
  const { t } = useTranslation();
  const [waitingUnlock, setWaitingUnlock] = useState(false);
  const [verifyingPopup, setVerifyingPopup] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const onRetryRef = useRef(onRetry);
  onRetryRef.current = onRetry;
  const mountedAtRef = useRef(Date.now());
  const autoRetriedRef = useRef(false);

  useEffect(() => {
    mountedAtRef.current = Date.now();
    autoRetriedRef.current = false;
    setDismissed(false);
    setWaitingUnlock(false);
    setVerifyingPopup(false);

    if (getLastCloudflareUnlockTime(url) >= mountedAtRef.current - 2500) {
      setDismissed(true);
      if (onRetryRef.current) {
        autoRetriedRef.current = true;
        onRetryRef.current();
      }
      return;
    }

    return onCloudflareDomainUnlocked(url, () => {
      setDismissed(true);
      setWaitingUnlock(false);
      if (!autoRetriedRef.current && onRetryRef.current) {
        autoRetriedRef.current = true;
        onRetryRef.current();
      }
    });
  }, [url, sourceName]);

  useEffect(() => {
    if (!waitingUnlock || !onRetryRef.current) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let fired = false;

    const scheduleAutoRetry = () => {
      if (fired || document.visibilityState !== 'visible') return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (fired) return;
        fired = true;
        setWaitingUnlock(false);
        onRetryRef.current?.();
      }, 300);
    };

    window.addEventListener('focus', scheduleAutoRetry);
    document.addEventListener('visibilitychange', scheduleAutoRetry);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', scheduleAutoRetry);
      document.removeEventListener('visibilitychange', scheduleAutoRetry);
    };
  }, [waitingUnlock]);

  async function handleOpenPopup() {
    setVerifyingPopup(true);
    setWaitingUnlock(false);
    try {
      const res = await requestCloudflareVerificationPopup(url, { probeUrl: probeUrl ?? url });
      if (res.unlocked) {
        onRetryRef.current?.();
      }
    } finally {
      setVerifyingPopup(false);
    }
  }

  if (dismissed) return null;

  return (
    <div
      className={`ky-status-warning rounded-xl border ${compact ? 'p-3' : 'p-4'}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 rounded-lg border border-current/20 bg-current/10 p-2">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div className="space-y-1">
            <p className="text-sm font-semibold">{t('cf.title', { source: sourceName })}</p>
            <p className="text-xs leading-relaxed opacity-85">
              {verifyingPopup ? t('cf.descPopup') : waitingUnlock ? t('cf.descTab') : t('cf.descIdle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={verifyingPopup}
            onClick={() => void handleOpenPopup()}
            className="ky-btn-primary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-60"
          >
            {verifyingPopup ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5" />
            )}
            {verifyingPopup ? t('cf.verifying') : t('cf.openPopup')}
          </button>
          <button
            type="button"
            onClick={() => {
              if (onRetry) setWaitingUnlock(true);
              void openExternalTab(url);
            }}
            className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            title={t('cf.openTabTitle')}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {t('cf.openTab')}
          </button>
          {onRetry && (
            <button
              type="button"
              onClick={() => {
                setWaitingUnlock(false);
                onRetry();
              }}
              className="ky-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('common.retry')}
            </button>
          )}
          <button
            type="button"
            title={t('cf.dismissAlert')}
            aria-label={t('cf.dismissAlert')}
            onClick={() => {
              setWaitingUnlock(false);
              setDismissed(true);
              onDismiss?.();
            }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-current/20 opacity-80 transition-opacity hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
