import { useEffect, useMemo, useState } from 'react';

interface SourceIconProps {
  name: string;
  iconUrl?: string;
  baseUrl?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<SourceIconProps['size']>, string> = {
  xs: 'h-4 w-4 rounded-[5px] text-[8px]',
  sm: 'h-5 w-5 rounded-md text-[9px]',
  md: 'h-7 w-7 rounded-lg text-[11px]',
  lg: 'h-12 w-12 rounded-2xl text-sm',
  xl: 'h-14 w-14 rounded-2xl text-base',
};

const BADGE_CLASS =
  'bg-[var(--ky-surface-2)] text-[var(--ky-text-heading)] ring-[var(--ky-border-strong)]';

function computeInitials(name: string): string {
  const words = name
    .replace(/[^a-zA-Z0-9À-ÿ]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase();
  }
  return (words[0] ?? name).slice(0, 2).toUpperCase() || '?';
}

/**
 * Displays a crisp source icon (`iconUrl`, site `/favicon.ico` fallback, or monogram badge).
 */
export function SourceIcon({
  name,
  iconUrl,
  baseUrl,
  size = 'sm',
  className = '',
}: SourceIconProps) {
  const candidates = useMemo(() => {
    const list: string[] = [];
    if (iconUrl?.trim()) {
      list.push(iconUrl.trim());
    }
    if (baseUrl?.trim()) {
      try {
        const origin = new URL(baseUrl).origin;
        list.push(`${origin}/favicon.ico`);
      } catch {
        // Ignore invalid baseUrl
      }
    }
    return list;
  }, [iconUrl, baseUrl]);

  const [candidateIdx, setCandidateIdx] = useState(0);

  useEffect(() => {
    setCandidateIdx(0);
  }, [iconUrl, baseUrl]);

  const sizeCls = SIZE_CLASSES[size];
  const activeSrc = candidates[candidateIdx];

  if (!activeSrc) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex shrink-0 items-center justify-center font-semibold ring-1 ${sizeCls} ${BADGE_CLASS} ${className}`}
      >
        {computeInitials(name)}
      </span>
    );
  }

  return (
    <img
      src={activeSrc}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setCandidateIdx((idx) => idx + 1)}
      className={`shrink-0 bg-[var(--ky-surface-2)] object-cover ring-1 ring-[var(--ky-border)] ${sizeCls} ${className}`}
    />
  );
}
