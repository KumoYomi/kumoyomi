import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { ReaderProgressScrubber } from '@/src/components/ReaderProgressScrubber';
import { useTranslation } from '@/src/core/i18n';
import type { ReaderMode, ReadingDirection } from '@/src/core/types/manga';
import type { ParsedPageItem } from '@/src/core/types/source';

export interface ReaderFooterProps {
  visible: boolean;
  readerMode: ReaderMode;
  direction: ReadingDirection;
  currentPage: number;
  totalPages: number;
  activeSpreadPages?: ParsedPageItem[];
  bufferedIndices: ReadonlySet<number>;
  canGoPrev: boolean;
  canGoNext: boolean;
  onStep: (delta: number) => void;
  onJumpToPage: (pageIndex: number) => void;
  onToggleDirection: () => void;
  onHudPointerEnter?: () => void;
  onHudPointerLeave?: () => void;
}

export function ReaderFooter({
  visible,
  readerMode,
  direction,
  currentPage,
  totalPages,
  activeSpreadPages,
  bufferedIndices,
  canGoPrev,
  canGoNext,
  onStep,
  onJumpToPage,
  onToggleDirection,
  onHudPointerEnter,
  onHudPointerLeave,
}: ReaderFooterProps) {
  const { t } = useTranslation();
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);

  if (totalPages <= 0) return null;

  const isPaged = readerMode !== 'webtoon';
  const isRtl = isPaged && direction === 'rtl';

  const leftDelta = isRtl ? 1 : -1;
  const rightDelta = isRtl ? -1 : 1;
  const leftDisabled = isRtl ? !canGoNext : !canGoPrev;
  const rightDisabled = isRtl ? !canGoPrev : !canGoNext;
  const leftLabel = isRtl ? t('reader.nextShort') : t('reader.prevShort');
  const rightLabel = isRtl ? t('reader.prevShort') : t('reader.nextShort');
  const leftTooltip = isRtl ? t('reader.nextPageTooltip') : t('reader.prevPageTooltip');
  const rightTooltip = isRtl ? t('reader.prevPageTooltip') : t('reader.nextPageTooltip');

  const counterText = (() => {
    if (scrubPreview !== null) {
      return `${scrubPreview + 1} / ${totalPages}`;
    }
    if (readerMode === 'double' && activeSpreadPages && activeSpreadPages.length >= 2) {
      const start = activeSpreadPages[0]!.index + 1;
      const end = activeSpreadPages[activeSpreadPages.length - 1]!.index + 1;
      return `${start}–${end} / ${totalPages}`;
    }
    return `${currentPage + 1} / ${totalPages}`;
  })();

  return (
    <footer
      data-no-stage-tap="true"
      onPointerEnter={onHudPointerEnter}
      onPointerLeave={onHudPointerLeave}
      className={`ky-reader-bar fixed inset-x-0 bottom-0 z-30 select-none border-t border-white/[0.08] px-3 py-2 backdrop-blur-md transition-transform duration-200 sm:px-4 sm:py-2.5 ${
        visible ? 'translate-y-0' : 'pointer-events-none translate-y-full'
      }`}
    >
      <div className="mx-auto flex max-w-4xl items-center gap-2 text-xs sm:gap-3">
        {isPaged && (
          <button
            type="button"
            disabled={leftDisabled}
            aria-label={leftTooltip}
            title={leftTooltip}
            onClick={() => onStep(leftDelta)}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-white/[0.08] px-2.5 font-semibold text-white transition-all duration-200 hover:bg-white/[0.15] disabled:opacity-35 sm:px-3"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{leftLabel}</span>
          </button>
        )}

        <ReaderProgressScrubber
          total={totalPages}
          value={currentPage}
          rtl={isRtl}
          bufferedIndices={bufferedIndices}
          ariaLabel={t('reader.pageScrubberAria')}
          onCommit={onJumpToPage}
          onScrubPreview={setScrubPreview}
          formatLabel={(p, n) => `${p} / ${n}`}
        />

        <div className="flex shrink-0 items-center gap-1.5">
          <span className="min-w-[3.75rem] text-right font-mono text-xs font-semibold tabular-nums text-white sm:min-w-[4.5rem]">
            {counterText}
          </span>

          {isPaged && (
            <button
              type="button"
              onClick={onToggleDirection}
              aria-label={t('reader.toggleDirectionTooltip')}
              title={t('reader.toggleDirectionTooltip')}
              className="rounded-full bg-white/[0.08] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-white transition-all duration-200 hover:bg-white/[0.15]"
            >
              {direction === 'rtl' ? 'RTL' : 'LTR'}
            </button>
          )}
        </div>

        {isPaged && (
          <button
            type="button"
            disabled={rightDisabled}
            aria-label={rightTooltip}
            title={rightTooltip}
            onClick={() => onStep(rightDelta)}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-white/[0.08] px-2.5 font-semibold text-white transition-all duration-200 hover:bg-white/[0.15] disabled:opacity-35 sm:px-3"
          >
            <span className="hidden sm:inline">{rightLabel}</span>
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </footer>
  );
}
