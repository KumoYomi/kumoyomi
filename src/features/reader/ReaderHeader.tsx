import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileImage,
  HardDrive,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  RotateCcw,
  Rows3,
  SlidersHorizontal,
} from 'lucide-react';
import { ChapterPickerMenu } from '@/src/components/ChapterPickerMenu';
import { useTranslation } from '@/src/core/i18n';
import type { ChapterEntity, ReaderMode, ReadingDirection } from '@/src/core/types/manga';
import type { PreloadPausedReason } from '@/src/features/reader/useChapterPreloader';
import { MAX_READER_ZOOM, MIN_READER_ZOOM } from '@/src/features/reader/zoomUtils';

export interface ReaderHeaderProps {
  visible: boolean;
  mangaTitle?: string;
  chapterTitle?: string;
  isOfflineCached: boolean;
  chapters: ChapterEntity[];
  activeChapterId: string;
  offlineChapterIds: ReadonlySet<string>;
  prevChapter?: ChapterEntity;
  nextChapter?: ChapterEntity;
  readerMode: ReaderMode;
  direction: ReadingDirection;
  zoomPercent: number;
  drawerOpen: boolean;
  isFullscreen: boolean;
  preloadPausedReason: PreloadPausedReason;
  onBack: () => void;
  onSelectChapter: (chapterId: string) => void;
  onCycleMode: () => void;
  onToggleDirection: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom: () => void;
  onToggleDrawer: () => void;
  onToggleFullscreen: () => void;
  onHudPointerEnter?: () => void;
  onHudPointerLeave?: () => void;
  onChapterMenuOpenChange?: (open: boolean) => void;
}

export function ReaderHeader({
  visible,
  mangaTitle,
  chapterTitle,
  isOfflineCached,
  chapters,
  activeChapterId,
  offlineChapterIds,
  prevChapter,
  nextChapter,
  readerMode,
  direction,
  zoomPercent,
  drawerOpen,
  isFullscreen,
  preloadPausedReason,
  onBack,
  onSelectChapter,
  onCycleMode,
  onToggleDirection,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onToggleDrawer,
  onToggleFullscreen,
  onHudPointerEnter,
  onHudPointerLeave,
  onChapterMenuOpenChange,
}: ReaderHeaderProps) {
  const { t } = useTranslation();

  const ModeIcon =
    readerMode === 'webtoon' ? Rows3 : readerMode === 'double' ? Columns2 : FileImage;
  const modeLabel =
    readerMode === 'webtoon'
      ? t('reader.modeWebtoon')
      : readerMode === 'double'
        ? t('reader.modeDouble')
        : t('reader.modePage');

  return (
    <header
      data-no-stage-tap="true"
      onPointerEnter={onHudPointerEnter}
      onPointerLeave={onHudPointerLeave}
      className={`ky-reader-bar fixed inset-x-0 top-0 z-30 select-none border-b border-white/[0.08] backdrop-blur-md transition-transform duration-200 ${
        visible ? 'translate-y-0' : 'pointer-events-none -translate-y-full'
      }`}
    >
      <div className="mx-auto flex h-13 max-w-[1800px] flex-nowrap items-center justify-between gap-2 px-2.5 sm:gap-3 sm:px-4">
        {/* Left: Back + truncated Manga / Chapter title + Offline badge */}
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
          <button
            type="button"
            onClick={onBack}
            aria-label={t('common.back')}
            title={t('common.back')}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-white/[0.08] px-3 text-xs font-semibold text-white transition-all duration-200 hover:bg-white/[0.15]"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden lg:inline">{t('common.back')}</span>
          </button>

          <div className="min-w-0 flex-1 leading-tight">
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="truncate text-xs font-semibold text-white sm:text-sm">
                {mangaTitle ?? t('common.loading')}
              </p>
              {isOfflineCached && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                  <HardDrive className="h-3 w-3" />
                  <span className="hidden sm:inline">{t('common.offline')}</span>
                </span>
              )}
            </div>
            {chapterTitle && (
              <p className="truncate text-[11px] text-slate-400">{chapterTitle}</p>
            )}
          </div>
        </div>

        {/* Center: [<] [ChapterPickerMenu] [>] */}
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={!prevChapter}
            aria-label={t('reader.prevChapter')}
            title={t('reader.prevChapter')}
            onClick={() => prevChapter && onSelectChapter(prevChapter.id)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-white transition-all duration-200 hover:bg-white/[0.15] disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <ChapterPickerMenu
            chapters={chapters}
            activeChapterId={activeChapterId}
            offlineChapterIds={offlineChapterIds}
            onSelect={onSelectChapter}
            onOpenChange={onChapterMenuOpenChange}
            labels={{
              selectAria: t('reader.selectChapter'),
              searchPlaceholder: t('reader.searchChapterPlaceholder'),
              emptyMatch: t('reader.noMatchingChapter'),
              reverseOrder: t('reader.reverseChapterOrder'),
              pageProgress: (page, total) => (total > 0 ? `p. ${page}/${total}` : `p. ${page}`),
              newBadge: t('common.new'),
              closeLabel: t('common.close'),
            }}
          />

          <button
            type="button"
            disabled={!nextChapter}
            aria-label={t('reader.nextChapter')}
            title={t('reader.nextChapter')}
            onClick={() => nextChapter && onSelectChapter(nextChapter.id)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-white transition-all duration-200 hover:bg-white/[0.15] disabled:opacity-35"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        {/* Right: Quick mode cycle, RTL/LTR (paged), inline Zoom -/%/+, Settings Drawer, Fullscreen */}
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onCycleMode}
            data-header-mode-cycle="true"
            aria-label={`${t('reader.sectionMode')}: ${modeLabel}`}
            title={`${t('reader.sectionMode')}: ${modeLabel} (M)`}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/[0.08] px-3 text-xs font-semibold text-white transition-all duration-200 hover:bg-white/[0.15]"
          >
            <ModeIcon className="h-3.5 w-3.5 shrink-0 text-[var(--ky-accent-text)]" />
            <span className="hidden lg:inline">{modeLabel}</span>
          </button>

          {readerMode !== 'webtoon' && (
            <button
              type="button"
              onClick={onToggleDirection}
              data-header-direction-toggle="true"
              aria-label={t('reader.toggleDirectionTooltip')}
              title={t('reader.toggleDirectionTooltip')}
              className="hidden h-8 items-center gap-1 rounded-full bg-white/[0.08] px-2.5 font-mono text-[11px] font-semibold text-white transition-all duration-200 hover:bg-white/[0.15] sm:inline-flex"
            >
              {direction === 'rtl' ? '← RTL' : 'LTR →'}
            </button>
          )}

          {/* Direct inline Zoom (- / 100% / +) on desktop/tablet */}
          <div className="hidden h-8 items-center rounded-full bg-white/[0.08] p-0.5 md:inline-flex">
            <button
              type="button"
              disabled={zoomPercent <= MIN_READER_ZOOM}
              onClick={onZoomOut}
              data-header-zoom-out="true"
              aria-label={t('reader.zoomOut')}
              title={`${t('reader.zoomOut')} (-)`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-200 transition hover:bg-white/[0.14] hover:text-white disabled:opacity-35"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onResetZoom}
              disabled={zoomPercent === 100}
              data-header-zoom-reset="true"
              aria-label={t('reader.zoomReset')}
              title={`${t('reader.zoomReset')} (0)`}
              className={`min-w-[3rem] rounded-full px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums transition ${
                zoomPercent !== 100
                  ? 'bg-white/[0.14] text-white hover:bg-white/20'
                  : 'text-slate-200'
              }`}
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              disabled={zoomPercent >= MAX_READER_ZOOM}
              onClick={onZoomIn}
              data-header-zoom-in="true"
              aria-label={t('reader.zoomIn')}
              title={`${t('reader.zoomIn')} (+)`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-slate-200 transition hover:bg-white/[0.14] hover:text-white disabled:opacity-35"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Compact reset badge on narrow mobile screens when zoomed */}
          {zoomPercent !== 100 && (
            <button
              type="button"
              onClick={onResetZoom}
              aria-label={t('reader.zoomReset')}
              title={t('reader.zoomReset')}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-white/[0.14] px-2.5 font-mono text-[11px] font-semibold tabular-nums text-white transition hover:bg-white/20 md:hidden"
            >
              <span>{zoomPercent}%</span>
              <RotateCcw className="h-3 w-3 text-slate-300" />
            </button>
          )}

          <button
            type="button"
            onClick={onToggleDrawer}
            aria-expanded={drawerOpen}
            aria-label={t('reader.optionsTooltip')}
            title={`${t('reader.optionsTooltip')} (O)`}
            className={`relative inline-flex h-8 w-8 items-center justify-center rounded-full transition-all duration-200 ${
              drawerOpen
                ? 'ky-pill-active'
                : 'bg-white/[0.08] text-white hover:bg-white/[0.15]'
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" />
            {preloadPausedReason !== null && (
              <span
                aria-hidden="true"
                className="absolute right-1 top-1 h-2 w-2 rounded-full bg-amber-400 ring-2 ring-[#101012]"
              />
            )}
          </button>

          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-label={t('reader.fullscreenTooltip')}
            title={t('reader.fullscreenTooltip')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.08] text-white transition-all duration-200 hover:bg-white/[0.15]"
          >
            {isFullscreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
