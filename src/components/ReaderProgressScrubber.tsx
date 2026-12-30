import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';

interface ReaderProgressScrubberProps {
  total: number;
  value: number;
  rtl?: boolean;
  bufferedIndices?: ReadonlySet<number>;
  ariaLabel?: string;
  onCommit: (pageIndex: number) => void;
  onScrubPreview?: (index: number | null) => void;
  formatLabel?: (pageOneBased: number, total: number) => string;
}

export function ReaderProgressScrubber({
  total,
  value,
  rtl = false,
  bufferedIndices,
  ariaLabel = 'Page progress',
  onCommit,
  onScrubPreview,
  formatLabel = (p, n) => `${p} / ${n}`,
}: ReaderProgressScrubberProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [hoverInfo, setHoverInfo] = useState<{ index: number; visualPct: number } | null>(null);

  useEffect(() => {
    return () => {
      if (isDraggingRef.current) {
        onScrubPreview?.(null);
      }
    };
  }, [onScrubPreview]);

  const bufferedSegments = useMemo(() => {
    if (!bufferedIndices || bufferedIndices.size === 0 || total <= 1) return [];
    const segments: Array<{ startPct: number; widthPct: number }> = [];
    const stepPct = 100 / (total - 1);
    let i = 0;
    while (i < total) {
      if (!bufferedIndices.has(i)) {
        i += 1;
        continue;
      }
      const start = i;
      while (i + 1 < total && bufferedIndices.has(i + 1)) {
        i += 1;
      }
      const end = i;
      const startPct = (start / (total - 1)) * 100;
      const rawWidth = ((end - start) / (total - 1)) * 100;
      const widthPct = Math.min(100 - startPct, Math.max(rawWidth, stepPct * 0.65));
      segments.push({ startPct, widthPct });
      i += 1;
    }
    return segments;
  }, [bufferedIndices, total]);

  if (total <= 1) {
    return (
      <div
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-valuemin={1}
        aria-valuemax={1}
        aria-valuenow={1}
        aria-valuetext={formatLabel(1, 1)}
        className="flex h-8 flex-1 items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ky-accent)]"
      >
        <div className="h-2 w-full rounded-full bg-white/10">
          <div className="ky-accent-badge h-full w-full rounded-full opacity-80" />
        </div>
      </div>
    );
  }

  const displayIndex = draggingIndex ?? Math.max(0, Math.min(total - 1, value));
  const fillPercent = total > 1 ? (displayIndex / (total - 1)) * 100 : 100;
  const visualFillPercent = rtl ? 100 - fillPercent : fillPercent;

  function ratioFromClientX(clientX: number): { index: number; visualPct: number } {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) {
      return { index: displayIndex, visualPct: visualFillPercent };
    }
    const rawRatio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const logicalRatio = rtl ? 1 - rawRatio : rawRatio;
    const index = Math.max(0, Math.min(total - 1, Math.round(logicalRatio * (total - 1))));
    const logicalPct = (index / (total - 1)) * 100;
    const visualPct = rtl ? 100 - logicalPct : logicalPct;
    return { index, visualPct };
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without active pointerId
    }
    isDraggingRef.current = true;
    const info = ratioFromClientX(e.clientX);
    setDraggingIndex(info.index);
    setHoverInfo(info);
    onScrubPreview?.(info.index);
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    const info = ratioFromClientX(e.clientX);
    setHoverInfo(info);
    if (isDraggingRef.current) {
      setDraggingIndex(info.index);
      onScrubPreview?.(info.index);
    }
  }

  function handlePointerUp(e: PointerEvent<HTMLDivElement>) {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    const { index } = ratioFromClientX(e.clientX);
    setDraggingIndex(null);
    onScrubPreview?.(null);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic pointer capture cleanup errors
    }
    onCommit(index);
  }

  function handlePointerCancel() {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    setDraggingIndex(null);
    onScrubPreview?.(null);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      const next = rtl ? Math.min(total - 1, displayIndex + 1) : Math.max(0, displayIndex - 1);
      onCommit(next);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      const next = rtl ? Math.max(0, displayIndex - 1) : Math.min(total - 1, displayIndex + 1);
      onCommit(next);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      onCommit(Math.max(0, displayIndex - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      onCommit(Math.min(total - 1, displayIndex + 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      e.stopPropagation();
      onCommit(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      onCommit(total - 1);
    }
  }

  const showTicks = total <= 30;
  const tooltipTarget =
    draggingIndex !== null
      ? {
          index: draggingIndex,
          visualPct: rtl
            ? 100 - (draggingIndex / (total - 1)) * 100
            : (draggingIndex / (total - 1)) * 100,
        }
      : hoverInfo;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={1}
      aria-valuemax={total}
      aria-valuenow={displayIndex + 1}
      aria-valuetext={formatLabel(displayIndex + 1, total)}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={() => {
        if (!isDraggingRef.current) setHoverInfo(null);
      }}
      onKeyDown={handleKeyDown}
      className="group relative flex h-8 flex-1 cursor-pointer touch-none items-center rounded-full select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ky-accent)]"
    >
      {/* Floating page preview tooltip */}
      {tooltipTarget && (
        <div
          style={{ left: `clamp(26px, ${tooltipTarget.visualPct}%, calc(100% - 26px))` }}
          className="ky-reader-tooltip pointer-events-none absolute -top-8 -translate-x-1/2 whitespace-nowrap rounded-lg border border-white/15 bg-slate-900/95 px-2 py-0.5 font-mono text-[11px] font-semibold text-white shadow-lg backdrop-blur"
        >
          {formatLabel(tooltipTarget.index + 1, total)}
        </div>
      )}

      {/* Track */}
      <div className="relative h-2 w-full overflow-hidden rounded-full bg-white/12 ring-1 ring-white/10 transition-[height] group-hover:h-2.5">
        {/* Buffered page segments */}
        {bufferedSegments.map((seg, idx) => (
          <div
            key={idx}
            style={
              rtl
                ? { right: `${seg.startPct}%`, width: `${seg.widthPct}%` }
                : { left: `${seg.startPct}%`, width: `${seg.widthPct}%` }
            }
            className="pointer-events-none absolute inset-y-0 bg-white/25"
          />
        ))}

        {/* Progress fill */}
        <div
          style={{
            ...(rtl ? { right: 0 } : { left: 0 }),
            width: `${fillPercent}%`,
            backgroundImage: rtl
              ? 'linear-gradient(270deg, var(--ky-accent), var(--ky-accent-2))'
              : 'linear-gradient(90deg, var(--ky-accent), var(--ky-accent-2))',
          }}
          className="absolute inset-y-0 rounded-full"
        />

        {/* Tick marks (only when total <= 30) */}
        {showTicks && (
          <div className="pointer-events-none absolute inset-0">
            {Array.from({ length: total - 2 }).map((_, i) => {
              const pct = ((i + 1) / (total - 1)) * 100;
              return (
                <span
                  key={i}
                  style={{ left: `${pct}%` }}
                  className="absolute inset-y-0 w-px bg-black/35"
                />
              );
            })}
          </div>
        )}
      </div>

      {/* Thumb */}
      <div
        style={{ left: `${visualFillPercent}%` }}
        className={`pointer-events-none absolute h-4 w-4 -translate-x-1/2 rounded-full border-2 border-white bg-[var(--ky-accent)] shadow-md shadow-black/50 transition-transform ${
          draggingIndex !== null ? 'scale-125' : 'group-hover:scale-110'
        }`}
      />
    </div>
  );
}
