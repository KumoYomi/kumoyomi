import { AlertTriangle, CheckCircle2, Info, Minus, Play, Plus, ShieldAlert } from 'lucide-react';
import { useTranslation } from '@/src/core/i18n';

export const PRELOAD_MAX_PAGES = 50;

const PRELOAD_PRESETS = [
  { value: 0, labelKey: 'preload.presetOff' as const },
  { value: 4, labelKey: 'preload.presetSafe' as const },
  { value: 12, labelKey: 'preload.presetFast' as const },
  { value: 25, labelKey: 'preload.presetHeavy' as const },
  { value: 50, labelKey: 'preload.presetMax' as const },
];

export interface PreloadControlProps {
  value: number;
  onChange: (next: number) => void;
  variant?: 'reader' | 'settings';
  bufferedCount?: number;
  pausedReason?: 'rate_limit' | 'cloudflare' | null;
  onResume?: () => void;
  disabledOffline?: boolean;
}

export function PreloadControl({
  value,
  onChange,
  variant = 'settings',
  bufferedCount,
  pausedReason = null,
  onResume,
  disabledOffline = false,
}: PreloadControlProps) {
  const { t } = useTranslation();
  const clamped = Math.max(0, Math.min(PRELOAD_MAX_PAGES, Math.round(value)));
  const isReader = variant === 'reader';

  const commit = (next: number) => {
    const safe = Math.max(0, Math.min(PRELOAD_MAX_PAGES, Math.round(next)));
    if (safe !== clamped) {
      onChange(safe);
    }
  };

  const tier =
    clamped === 0 ? 'off' : clamped <= 10 ? 'safe' : clamped <= 25 ? 'moderate' : 'heavy';

  const guideStyles =
    tier === 'off'
      ? isReader
        ? 'border-white/10 bg-white/5 text-slate-300'
        : 'border-[var(--ky-border)] bg-[var(--ky-surface-2)] text-[var(--ky-text-muted)]'
      : tier === 'safe'
        ? isReader
          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200'
          : 'ky-status-success'
        : tier === 'moderate'
          ? isReader
            ? 'border-amber-500/30 bg-amber-500/12 text-amber-200'
            : 'ky-status-warning'
          : isReader
            ? 'border-rose-500/35 bg-rose-500/12 text-rose-200'
            : 'ky-status-danger';

  const GuideIcon =
    tier === 'off'
      ? Info
      : tier === 'safe'
        ? CheckCircle2
        : tier === 'moderate'
          ? AlertTriangle
          : ShieldAlert;

  const guideText =
    tier === 'off'
      ? t('preload.guideOff')
      : tier === 'safe'
        ? t('preload.guideSafe')
        : tier === 'moderate'
          ? t('preload.guideModerate')
          : t('preload.guideHeavy');

  return (
    <div className="space-y-3">
      {/* Header row with current count + optional live buffer badge */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className={`text-xs font-medium ${isReader ? 'text-slate-200' : 'ky-muted'}`}
        >
          {t('preload.title')}
        </span>

        <div className="flex items-center gap-1.5">
          {!disabledOffline && bufferedCount !== undefined && clamped > 0 && (
            <span
              className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium tabular-nums ${
                isReader
                  ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                  : 'ky-status-success'
              }`}
            >
              {t('preload.bufferedBadge', { count: bufferedCount })}
            </span>
          )}
          <span
            className={`rounded-full px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums ${
              isReader
                ? 'bg-white/10 text-white'
                : 'bg-[var(--ky-surface-2)] text-[var(--ky-text-heading)]'
            }`}
          >
            {clamped === 0 ? t('preload.off') : t('preload.countBadge', { count: clamped })}
          </span>
        </div>
      </div>

      {/* Quick presets */}
      <div className="grid grid-cols-5 gap-1">
        {PRELOAD_PRESETS.map((preset) => {
          const active = clamped === preset.value;
          return (
            <button
              key={preset.value}
              type="button"
              onClick={() => commit(preset.value)}
              className={`rounded-full px-2 py-1.5 text-center text-[11px] font-semibold transition-all duration-200 ${
                active
                  ? 'ky-btn-primary'
                  : isReader
                    ? 'bg-white/10 text-zinc-200 hover:bg-white/15 hover:text-white'
                    : 'ky-btn-secondary'
              }`}
            >
              {t(preset.labelKey)}
            </button>
          );
        })}
      </div>

      {/* Slider + stepper buttons */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={clamped <= 0}
          aria-label={t('preload.decreaseAria')}
          onClick={() => commit(clamped - 1)}
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all duration-200 disabled:opacity-35 ${
            isReader
              ? 'bg-white/10 text-zinc-200 hover:bg-white/15'
              : 'ky-btn-secondary'
          }`}
        >
          <Minus className="h-3.5 w-3.5" />
        </button>

        <input
          type="range"
          min={0}
          max={PRELOAD_MAX_PAGES}
          step={1}
          value={clamped}
          aria-label={t('preload.title')}
          onChange={(e) => commit(Number.parseInt(e.target.value, 10))}
          className="h-2 w-full cursor-pointer accent-[var(--ky-accent)]"
        />

        <button
          type="button"
          disabled={clamped >= PRELOAD_MAX_PAGES}
          aria-label={t('preload.increaseAria')}
          onClick={() => commit(clamped + 1)}
          className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all duration-200 disabled:opacity-35 ${
            isReader
              ? 'bg-white/10 text-zinc-200 hover:bg-white/15'
              : 'ky-btn-secondary'
          }`}
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Offline note or rate-limit/CF paused alert */}
      {disabledOffline ? (
        <p
          className={`rounded-2xl border px-3 py-2.5 text-[11px] leading-relaxed ${
            isReader
              ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-200'
              : 'ky-status-success'
          }`}
        >
          {t('preload.offlineNote')}
        </p>
      ) : (
        pausedReason && (
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/15 px-3 py-2.5 text-[11px] text-amber-200">
            <div className="flex min-w-0 items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span className="leading-snug">
                {pausedReason === 'cloudflare'
                  ? t('preload.pausedCloudflare')
                  : t('preload.pausedRateLimit')}
              </span>
            </div>
            {onResume && (
              <button
                type="button"
                onClick={onResume}
                className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500 px-3 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-amber-400"
              >
                <Play className="h-3 w-3" />
                {t('preload.resumeBtn')}
              </button>
            )}
          </div>
        )
      )}

      {/* Dynamic tiered anti-bot guidance */}
      <div
        className={`flex items-start gap-2 rounded-2xl border px-3 py-2.5 text-[11px] leading-relaxed ${guideStyles}`}
      >
        <GuideIcon className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-85" />
        <span>{guideText}</span>
      </div>
    </div>
  );
}
