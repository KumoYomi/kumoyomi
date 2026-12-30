import {
  CircleHelp,
  Columns2,
  ExternalLink,
  FileImage,
  Minus,
  Plus,
  RotateCcw,
  Rows3,
  X,
} from 'lucide-react';
import { PreloadControl } from '@/src/components/PreloadControl';
import { ToggleSwitch } from '@/src/components/ToggleSwitch';
import { useTranslation } from '@/src/core/i18n';
import type { PageFitMode, ReaderMode, ReadingDirection } from '@/src/core/types/manga';
import type { PreloadPausedReason } from '@/src/features/reader/useChapterPreloader';
import {
  MAX_READER_ZOOM,
  MIN_READER_ZOOM,
  stepReaderZoom,
} from '@/src/features/reader/zoomUtils';

export interface ReaderSettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  readerMode: ReaderMode;
  direction: ReadingDirection;
  pageFitMode: PageFitMode;
  zoomPercent: number;
  webtoonWidth: number;
  webtoonGap: number;
  continuousWebtoon: boolean;
  doubleOffset: boolean;
  doublePageGap: number;
  autoSplitWideSpreads: boolean;
  preloadCount: number;
  bufferedAheadCount: number;
  preloadPausedReason: PreloadPausedReason;
  isOfflineCached: boolean;
  autoHideHud: boolean;
  showFloatingPagePill: boolean;
  sourceChapterUrl?: string;
  hasPerMangaReadingOverride?: boolean;
  onResetPerMangaReadingPrefs?: () => void;
  onReaderModeChange: (mode: ReaderMode) => void;
  onDirectionChange: (dir: ReadingDirection) => void;
  onFitModeChange: (fit: PageFitMode) => void;
  onZoomChange: (zoom: number) => void;
  onWebtoonWidthChange: (width: number) => void;
  onWebtoonGapChange: (gap: number) => void;
  onContinuousWebtoonChange: (continuous: boolean) => void;
  onDoubleOffsetChange: (offset: boolean) => void;
  onDoublePageGapChange: (gap: number) => void;
  onAutoSplitWideSpreadsChange: (autoSplit: boolean) => void;
  onPreloadCountChange: (count: number) => void;
  onResumePreload: () => void;
  onAutoHideHudChange: (autoHide: boolean) => void;
  onShowFloatingPagePillChange: (show: boolean) => void;
  onOpenShortcutsHelp: () => void;
}

const WEBTOON_WIDTH_PRESETS = [
  { value: 680, labelKey: 'reader.widthNarrow' as const, hint: '680' },
  { value: 840, labelKey: 'reader.widthComfort' as const, hint: '840' },
  { value: 1120, labelKey: 'reader.widthWide' as const, hint: '1120' },
  { value: 0, labelKey: 'reader.widthFull' as const, hint: '100%' },
];

const FIT_OPTIONS: Array<{
  id: PageFitMode;
  labelKey: 'reader.fitContain' | 'reader.fitWidth' | 'reader.fitHeight' | 'reader.fitOriginalShort';
}> = [
  { id: 'contain', labelKey: 'reader.fitContain' },
  { id: 'width', labelKey: 'reader.fitWidth' },
  { id: 'height', labelKey: 'reader.fitHeight' },
  { id: 'original', labelKey: 'reader.fitOriginalShort' },
];

const SPINE_GAP_OPTIONS = [0, 4, 8];

export function ReaderSettingsDrawer({
  open,
  onClose,
  readerMode,
  direction,
  pageFitMode,
  zoomPercent,
  webtoonWidth,
  webtoonGap,
  continuousWebtoon,
  doubleOffset,
  doublePageGap,
  autoSplitWideSpreads,
  preloadCount,
  bufferedAheadCount,
  preloadPausedReason,
  isOfflineCached,
  autoHideHud,
  showFloatingPagePill,
  sourceChapterUrl,
  hasPerMangaReadingOverride,
  onResetPerMangaReadingPrefs,
  onReaderModeChange,
  onDirectionChange,
  onFitModeChange,
  onZoomChange,
  onWebtoonWidthChange,
  onWebtoonGapChange,
  onContinuousWebtoonChange,
  onDoubleOffsetChange,
  onDoublePageGapChange,
  onAutoSplitWideSpreadsChange,
  onPreloadCountChange,
  onResumePreload,
  onAutoHideHudChange,
  onShowFloatingPagePillChange,
  onOpenShortcutsHelp,
}: ReaderSettingsDrawerProps) {
  const { t } = useTranslation();

  if (!open) return null;

  return (
    <div data-no-stage-tap="true" className="fixed inset-0 z-40">
      {/* Backdrop */}
      <div
        aria-hidden="true"
        onClick={onClose}
        className="fixed inset-0 bg-black/55 backdrop-blur-[2px] transition-opacity"
      />

      {/* Slide-over panel (desktop right) / Bottom sheet (mobile) */}
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={t('reader.drawerTitle')}
        onClick={(e) => e.stopPropagation()}
        className="ky-reader-drawer fixed inset-x-0 bottom-0 z-50 flex max-h-[82dvh] flex-col overflow-hidden rounded-t-2xl border-t border-white/15 shadow-2xl backdrop-blur-xl sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[340px] sm:rounded-none sm:border-l sm:border-t-0"
      >
        {/* Mobile grab handle */}
        <div className="flex justify-center pt-2 sm:hidden">
          <span className="h-1 w-10 rounded-full bg-white/20" />
        </div>

        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <h2 className="text-sm font-bold tracking-tight text-white">
            {t('reader.drawerTitle')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-slate-200 transition hover:bg-white/[0.15] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Sections */}
        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4 text-xs">
          {/* 1. Reading Mode & Direction */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {t('reader.sectionMode')}
              </h3>
              {hasPerMangaReadingOverride && onResetPerMangaReadingPrefs && (
                <button
                  type="button"
                  data-reset-manga-reading-prefs="true"
                  onClick={onResetPerMangaReadingPrefs}
                  className="inline-flex items-center gap-1 rounded-full bg-white/[0.08] px-2 py-0.5 text-[10px] font-medium text-[var(--ky-accent-text)] transition hover:bg-white/[0.15]"
                >
                  <RotateCcw className="h-2.5 w-2.5" />
                  <span>{t('reader.savedForMangaReset')}</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'webtoon', labelKey: 'reader.modeWebtoon', Icon: Rows3 },
                  { id: 'single', labelKey: 'reader.modePage', Icon: FileImage },
                  { id: 'double', labelKey: 'reader.modeDouble', Icon: Columns2 },
                ] as const
              ).map(({ id, labelKey, Icon }) => {
                const active = readerMode === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onReaderModeChange(id)}
                    className={`flex flex-col items-center justify-center gap-1.5 rounded-2xl px-2 py-2.5 text-xs font-semibold transition-all duration-200 ${
                      active
                        ? 'ky-pill-active'
                        : 'bg-white/[0.08] text-slate-200 hover:bg-white/[0.15] hover:text-white'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{t(labelKey)}</span>
                  </button>
                );
              })}
            </div>

            {readerMode !== 'webtoon' && (
              <div className="grid grid-cols-2 gap-1 rounded-full bg-white/[0.06] p-1">
                <button
                  type="button"
                  aria-pressed={direction === 'rtl'}
                  onClick={() => onDirectionChange('rtl')}
                  className={`rounded-full px-3 py-1.5 text-center text-xs font-semibold transition-all duration-200 ${
                    direction === 'rtl'
                      ? 'ky-btn-primary'
                      : 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  {t('reader.dirMangaShort')}
                </button>
                <button
                  type="button"
                  aria-pressed={direction === 'ltr'}
                  onClick={() => onDirectionChange('ltr')}
                  className={`rounded-full px-3 py-1.5 text-center text-xs font-semibold transition-all duration-200 ${
                    direction === 'ltr'
                      ? 'ky-btn-primary'
                      : 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
                  }`}
                >
                  {t('reader.dirComicShort')}
                </button>
              </div>
            )}
          </section>

          {/* 2. Display & Fit (context-sensitive) */}
          <section className="space-y-3 border-t border-white/10 pt-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t('reader.sectionDisplay')}
            </h3>

            {readerMode === 'webtoon' ? (
              <div className="space-y-3">
                {/* Width presets */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-slate-300">
                    <span>
                      {webtoonWidth === 0
                        ? t('reader.widthFullLabel')
                        : t('reader.widthLabel', { px: webtoonWidth })}
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    {WEBTOON_WIDTH_PRESETS.map((preset) => {
                      const active = webtoonWidth === preset.value;
                      return (
                        <button
                          key={preset.value}
                          type="button"
                          onClick={() => onWebtoonWidthChange(preset.value)}
                          className={`flex flex-col items-center rounded-2xl px-1.5 py-1.5 text-center transition-all duration-200 ${
                            active
                              ? 'ky-pill-active'
                              : 'bg-white/[0.08] text-slate-200 hover:bg-white/[0.15] hover:text-white'
                          }`}
                        >
                          <span className="text-[11px] font-semibold">{t(preset.labelKey)}</span>
                          <span className="font-mono text-[10px] opacity-70">{preset.hint}</span>
                        </button>
                      );
                    })}
                  </div>

                  <input
                    type="range"
                    min={480}
                    max={1600}
                    step={20}
                    value={webtoonWidth === 0 ? 1600 : webtoonWidth}
                    aria-label={t('reader.widthLabel', { px: webtoonWidth || 1600 })}
                    onChange={(e) =>
                      onWebtoonWidthChange(Number.parseInt(e.target.value, 10))
                    }
                    className="h-2 w-full cursor-pointer accent-[var(--ky-accent)]"
                  />
                </div>

                {/* Gap slider */}
                <label className="block space-y-1.5 text-slate-300">
                  <div className="flex items-center justify-between">
                    <span>{t('reader.gapLabel', { px: webtoonGap })}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={32}
                    step={4}
                    value={webtoonGap}
                    onChange={(e) =>
                      onWebtoonGapChange(Number.parseInt(e.target.value, 10))
                    }
                    className="h-2 w-full cursor-pointer accent-[var(--ky-accent)]"
                  />
                </label>

                {/* Zoom controls in Webtoon mode */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-300">{t('reader.zoomLabel')}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={zoomPercent <= MIN_READER_ZOOM}
                      aria-label={t('reader.zoomOut')}
                      title={t('reader.zoomOut')}
                      onClick={() => onZoomChange(stepReaderZoom(zoomPercent, -1))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.08] text-white transition hover:bg-white/[0.15] disabled:opacity-35"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-[3.25rem] text-center font-mono text-xs font-semibold tabular-nums text-white">
                      {zoomPercent}%
                    </span>
                    <button
                      type="button"
                      disabled={zoomPercent >= MAX_READER_ZOOM}
                      aria-label={t('reader.zoomIn')}
                      title={t('reader.zoomIn')}
                      onClick={() => onZoomChange(stepReaderZoom(zoomPercent, 1))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.08] text-white transition hover:bg-white/[0.15] disabled:opacity-35"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={zoomPercent === 100}
                      aria-label={t('reader.zoomReset')}
                      title={t('reader.zoomReset')}
                      onClick={() => onZoomChange(100)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.08] text-white transition hover:bg-white/[0.15] disabled:opacity-35"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Continuous chapter chaining toggle */}
                <div className="flex items-center justify-between gap-3 rounded-2xl bg-white/[0.06] p-3 text-slate-200">
                  <div>
                    <span className="block font-medium">{t('reader.continuousWebtoon')}</span>
                    <span className="block text-[10px] text-slate-400">
                      {t('reader.continuousWebtoonHint')}
                    </span>
                  </div>
                  <ToggleSwitch
                    variant="reader"
                    checked={continuousWebtoon}
                    ariaLabel={t('reader.continuousWebtoon')}
                    onChange={onContinuousWebtoonChange}
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                {/* 4-way Fit */}
                <div className="space-y-1.5">
                  <span className="block text-slate-300">{t('reader.fitLabel')}</span>
                  <div className="grid grid-cols-4 gap-1 rounded-full bg-white/[0.06] p-1">
                    {FIT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={pageFitMode === opt.id}
                        onClick={() => onFitModeChange(opt.id)}
                        className={`rounded-full px-2 py-1.5 text-center text-[11px] font-semibold transition-all duration-200 ${
                          pageFitMode === opt.id
                            ? 'ky-btn-primary'
                            : 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
                        }`}
                      >
                        {t(opt.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Zoom controls */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-300">{t('reader.zoomLabel')}</span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={zoomPercent <= MIN_READER_ZOOM}
                      aria-label={t('reader.zoomOut')}
                      title={t('reader.zoomOut')}
                      onClick={() => onZoomChange(stepReaderZoom(zoomPercent, -1))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.08] text-white transition hover:bg-white/[0.15] disabled:opacity-35"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-[3.25rem] text-center font-mono text-xs font-semibold tabular-nums text-white">
                      {zoomPercent}%
                    </span>
                    <button
                      type="button"
                      disabled={zoomPercent >= MAX_READER_ZOOM}
                      aria-label={t('reader.zoomIn')}
                      title={t('reader.zoomIn')}
                      onClick={() => onZoomChange(stepReaderZoom(zoomPercent, 1))}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.08] text-white transition hover:bg-white/[0.15] disabled:opacity-35"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={zoomPercent === 100}
                      aria-label={t('reader.zoomReset')}
                      title={t('reader.zoomReset')}
                      onClick={() => onZoomChange(100)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.08] text-white transition hover:bg-white/[0.15] disabled:opacity-35"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Double-page only options */}
                {readerMode === 'double' && (
                  <div className="space-y-3 rounded-2xl bg-white/[0.06] p-3">
                    <div className="flex items-center justify-between gap-2 text-slate-200">
                      <span>{t('reader.doubleCoverOffset')}</span>
                      <ToggleSwitch
                        variant="reader"
                        checked={doubleOffset}
                        ariaLabel={t('reader.doubleCoverOffset')}
                        onChange={onDoubleOffsetChange}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-3 text-slate-200">
                      <div>
                        <span className="block">{t('reader.autoSplitWideSpreads')}</span>
                        <span className="block text-[10px] text-slate-400">
                          {t('reader.autoSplitWideSpreadsHint')}
                        </span>
                      </div>
                      <ToggleSwitch
                        variant="reader"
                        checked={autoSplitWideSpreads}
                        ariaLabel={t('reader.autoSplitWideSpreads')}
                        onChange={onAutoSplitWideSpreadsChange}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-300">{t('reader.spineGapLabel')}</span>
                      <div className="flex items-center gap-1 rounded-full bg-white/[0.08] p-0.5">
                        {SPINE_GAP_OPTIONS.map((gap) => (
                          <button
                            key={gap}
                            type="button"
                            aria-pressed={doublePageGap === gap}
                            onClick={() => onDoublePageGapChange(gap)}
                            className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold transition-all duration-200 ${
                              doublePageGap === gap
                                ? 'ky-btn-primary'
                                : 'text-slate-300 hover:bg-white/[0.08] hover:text-white'
                            }`}
                          >
                            {gap}px
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 3. Preloader & Network */}
          <section className="space-y-2 border-t border-white/10 pt-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t('reader.sectionPreload')}
            </h3>
            <PreloadControl
              variant="reader"
              value={preloadCount}
              onChange={onPreloadCountChange}
              bufferedCount={bufferedAheadCount}
              pausedReason={preloadPausedReason}
              onResume={onResumePreload}
              disabledOffline={isOfflineCached}
            />
          </section>

          {/* 4. Interface & Actions */}
          <section className="space-y-3 border-t border-white/10 pt-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t('reader.sectionInterface')}
            </h3>

            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2 text-slate-200">
                <span>{t('reader.autoHideHud')}</span>
                <ToggleSwitch
                  variant="reader"
                  checked={autoHideHud}
                  ariaLabel={t('reader.autoHideHud')}
                  onChange={onAutoHideHudChange}
                />
              </div>

              <div className="flex items-center justify-between gap-2 text-slate-200">
                <span>{t('reader.showPagePill')}</span>
                <ToggleSwitch
                  variant="reader"
                  checked={showFloatingPagePill}
                  ariaLabel={t('reader.showPagePill')}
                  onChange={onShowFloatingPagePillChange}
                />
              </div>
            </div>

            <div className="space-y-2 pt-1">
              {sourceChapterUrl && (
                <a
                  href={sourceChapterUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex w-full items-center justify-between gap-2 rounded-full bg-white/[0.08] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/[0.15]"
                >
                  <span className="truncate">{t('reader.openSourceWebsite')}</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-slate-300" />
                </a>
              )}

              <button
                type="button"
                onClick={onOpenShortcutsHelp}
                className="flex w-full items-center justify-between gap-2 rounded-full bg-white/[0.08] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/[0.15]"
              >
                <span>{t('reader.keyboardShortcutsBtn')}</span>
                <CircleHelp className="h-3.5 w-3.5 shrink-0 text-slate-300" />
              </button>
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
