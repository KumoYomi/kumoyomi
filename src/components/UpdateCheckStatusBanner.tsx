import { CloudflareBanner } from '@/src/components/CloudflareBanner';
import type { UpdateCheckSummary } from '@/src/core/extension/browserBridge';
import { useTranslation } from '@/src/core/i18n';
import type { InstalledSourceRecord } from '@/src/core/types/manga';

interface UpdateCheckStatusBannerProps {
  progress: { current: number; total: number; title: string } | null;
  summary: UpdateCheckSummary | null;
  sourceById: Map<string, InstalledSourceRecord>;
  onRetry: () => void;
}

export function UpdateCheckStatusBanner({
  progress,
  summary,
  sourceById,
  onRetry,
}: UpdateCheckStatusBannerProps) {
  const { t } = useTranslation();

  // Deduplicate Cloudflare alerts by sourceId while keeping first probeUrl
  const uniqueCfErrors = summary
    ? Array.from(
        summary.errors
          .filter((e) => e.isCloudflare)
          .reduce((map, err) => {
            if (!map.has(err.sourceId)) map.set(err.sourceId, err);
            return map;
          }, new Map<string, UpdateCheckSummary['errors'][number]>())
          .values(),
      )
    : [];

  const nonCfErrors = summary ? summary.errors.filter((e) => !e.isCloudflare) : [];
  const allFailed = Boolean(
    summary &&
      summary.checkedMangas > 0 &&
      summary.errors.length >= summary.checkedMangas &&
      summary.newChaptersCount === 0,
  );

  return (
    <>
      {progress && (
        <div className="ky-surface ky-muted rounded-xl border px-4 py-3 text-xs tabular-nums">
          {t('updateBanner.checking', { current: progress.current, total: progress.total })}
          <strong className="ky-heading">{progress.title}</strong>
        </div>
      )}

      {summary && (
        <div className="space-y-3">
          <div
            className={`rounded-xl border px-4 py-3 text-xs tabular-nums ${
              allFailed ? 'ky-status-warning' : 'ky-status-success'
            }`}
          >
            {t('updateBanner.done', { checked: summary.checkedMangas })}
            <strong>{t('updateBanner.newCount', { count: summary.newChaptersCount })}</strong>{' '}
            {t('updateBanner.detected')}
          </div>
          {uniqueCfErrors.map((err) => {
            const src = sourceById.get(err.sourceId);
            if (!src) return null;
            return (
              <CloudflareBanner
                key={err.sourceId}
                sourceName={src.name}
                url={src.baseUrl}
                probeUrl={err.probeUrl}
                compact
                onRetry={onRetry}
              />
            );
          })}
          {nonCfErrors.length > 0 && (
            <div className="ky-status-warning space-y-1 rounded-xl border px-4 py-3 text-xs">
              <p className="font-semibold">
                {t('updateBanner.errorsCount', { count: nonCfErrors.length })}
              </p>
              <ul className="list-inside list-disc space-y-0.5 opacity-90">
                {nonCfErrors.slice(0, 5).map((err, idx) => (
                  <li key={`${err.sourceId}-${idx}`} className="truncate">
                    <strong>{sourceById.get(err.sourceId)?.name ?? err.sourceId}</strong> —{' '}
                    {err.mangaTitle}: {err.message}
                  </li>
                ))}
                {nonCfErrors.length > 5 && (
                  <li>+{nonCfErrors.length - 5}</li>
                )}
              </ul>
            </div>
          )}
        </div>
      )}
    </>
  );
}
