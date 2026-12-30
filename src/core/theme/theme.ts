import type { AccentPreset, ThemeMode } from '@/src/core/types/manga';

const THEME_STORAGE_KEY = 'kumoyomi:theme_mode';
const ACCENT_STORAGE_KEY = 'kumoyomi:accent_preset';
const CUSTOM_ACCENT_STORAGE_KEY = 'kumoyomi:custom_accent_hex';

const CUSTOM_ACCENT_CSS_VARS = [
  '--ky-accent',
  '--ky-accent-2',
  '--ky-accent-on',
  '--ky-accent-hover',
  '--ky-accent-text',
  '--ky-accent-soft',
  '--ky-accent-ring',
  '--ky-accent-glow',
] as const;

export interface ThemeMeta {
  id: ThemeMode;
  isLight: boolean;
  swatchBg: string;
  swatchCard: string;
  labelKey: 'theme.modeMidnight' | 'theme.modeObsidian' | 'theme.modeTwilight' | 'theme.modePaper';
}

export interface AccentMeta {
  id: Exclude<AccentPreset, 'custom'>;
  primary: string;
  secondary: string;
  labelKey:
    | 'theme.accentAurora'
    | 'theme.accentSakura'
    | 'theme.accentOcean'
    | 'theme.accentEmerald'
    | 'theme.accentAmber'
    | 'theme.accentViolet';
}

export const THEME_MODES: readonly ThemeMeta[] = [
  {
    id: 'midnight',
    isLight: false,
    swatchBg: '#121214',
    swatchCard: '#2c2c2f',
    labelKey: 'theme.modeMidnight',
  },
  {
    id: 'obsidian',
    isLight: false,
    swatchBg: '#111111',
    swatchCard: '#2e2e2e',
    labelKey: 'theme.modeObsidian',
  },
  {
    id: 'twilight',
    isLight: false,
    swatchBg: '#14111a',
    swatchCard: '#2e283b',
    labelKey: 'theme.modeTwilight',
  },
  {
    id: 'paper',
    isLight: true,
    swatchBg: '#f5f4f0',
    swatchCard: '#ffffff',
    labelKey: 'theme.modePaper',
  },
] as const;

export const ACCENT_PRESETS: readonly AccentMeta[] = [
  {
    id: 'aurora',
    primary: '#6366f1',
    secondary: '#6366f1',
    labelKey: 'theme.accentAurora',
  },
  {
    id: 'ocean',
    primary: '#0ea5e9',
    secondary: '#0ea5e9',
    labelKey: 'theme.accentOcean',
  },
  {
    id: 'emerald',
    primary: '#10b981',
    secondary: '#10b981',
    labelKey: 'theme.accentEmerald',
  },
  {
    id: 'violet',
    primary: '#a61cff',
    secondary: '#a61cff',
    labelKey: 'theme.accentViolet',
  },
  {
    id: 'sakura',
    primary: '#f43f5e',
    secondary: '#f43f5e',
    labelKey: 'theme.accentSakura',
  },
  {
    id: 'amber',
    primary: '#f59e0b',
    secondary: '#f59e0b',
    labelKey: 'theme.accentAmber',
  },
] as const;

export const CUSTOM_ACCENT_SWATCHES: readonly string[] = [
  '#e11d48',
  '#f97316',
  '#eab308',
  '#84cc16',
  '#14b8a6',
  '#06b6d4',
  '#2563eb',
  '#8b5cf6',
  '#d946ef',
  '#be123c',
] as const;

export function normalizeHexColor(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned[0]}${cleaned[0]}${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}`.toLowerCase();
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toLowerCase()}`;
  }
  return null;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${clamp(r).toString(16).padStart(2, '0')}${clamp(g).toString(16).padStart(2, '0')}${clamp(b).toString(16).padStart(2, '0')}`;
}

function mixRgb(
  a: [number, number, number],
  b: [number, number, number],
  ratio: number,
): [number, number, number] {
  return [
    a[0] + (b[0] - a[0]) * ratio,
    a[1] + (b[1] - a[1]) * ratio,
    a[2] + (b[2] - a[2]) * ratio,
  ];
}

function relativeLuminance(rgb: [number, number, number]): number {
  const lin = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

export function computeCustomAccentTokens(
  rawHex: string,
  isLight: boolean,
): Record<(typeof CUSTOM_ACCENT_CSS_VARS)[number], string> {
  const hex = normalizeHexColor(rawHex) ?? '#6366f1';
  const rgb = hexToRgb(hex);
  const lum = relativeLuminance(rgb);
  const white: [number, number, number] = [255, 255, 255];
  const black: [number, number, number] = [20, 20, 20];

  // Contrast ratio against white vs near-black (#141414)
  const contrastWhite = 1.05 / (lum + 0.05);
  const contrastDark = (lum + 0.05) / (relativeLuminance(black) + 0.05);
  const onColor = contrastDark > contrastWhite ? '#141414' : '#ffffff';

  const hoverRgb = isLight ? mixRgb(rgb, black, 0.14) : mixRgb(rgb, white, 0.14);

  // Ensure AA-readable accent text against dark background or warm paper light background
  let textRgb = rgb;
  if (isLight) {
    if (lum > 0.25) {
      const darken = Math.min(0.62, (lum - 0.18) * 0.85 + 0.15);
      textRgb = mixRgb(rgb, black, darken);
    }
  } else if (lum < 0.28) {
    const lighten = Math.min(0.65, (0.35 - lum) * 1.45 + 0.22);
    textRgb = mixRgb(rgb, white, lighten);
  }

  return {
    '--ky-accent': hex,
    '--ky-accent-2': hex,
    '--ky-accent-on': onColor,
    '--ky-accent-hover': rgbToHex(...hoverRgb),
    '--ky-accent-text': rgbToHex(...textRgb),
    '--ky-accent-soft': `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${isLight ? '0.13' : '0.16'})`,
    '--ky-accent-ring': `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${isLight ? '0.45' : '0.5'})`,
    '--ky-accent-glow': `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${isLight ? '0.28' : '0.38'})`,
  };
}

export function readCachedTheme(): {
  themeMode: ThemeMode;
  accentColor: AccentPreset;
  customAccentHex: string;
} {
  let themeMode: ThemeMode = 'midnight';
  let accentColor: AccentPreset = 'aurora';
  let customAccentHex = '#6366f1';
  try {
    const t = localStorage.getItem(THEME_STORAGE_KEY) as ThemeMode | null;
    const a = localStorage.getItem(ACCENT_STORAGE_KEY) as AccentPreset | null;
    const c = normalizeHexColor(localStorage.getItem(CUSTOM_ACCENT_STORAGE_KEY));
    if (t && THEME_MODES.some((m) => m.id === t)) themeMode = t;
    if (a && (a === 'custom' || ACCENT_PRESETS.some((p) => p.id === a))) accentColor = a;
    if (c) customAccentHex = c;
  } catch {
    // Ignore storage read errors outside browser storage
  }
  return { themeMode, accentColor, customAccentHex };
}

/**
 * Applies surface theme and accent palette tokens to the root <html> element
 * and caches them locally to prevent flash of un-themed content.
 */
export function applyThemeToDocument(
  themeMode: ThemeMode = 'midnight',
  accentColor: AccentPreset = 'aurora',
  customAccentHex?: string,
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const isLight = themeMode === 'paper';
  const normalizedCustom = normalizeHexColor(customAccentHex) ?? '#6366f1';

  root.dataset.theme = themeMode;
  root.dataset.accent = accentColor;
  root.style.colorScheme = isLight ? 'light' : 'dark';
  root.classList.toggle('dark', !isLight);
  root.classList.toggle('light', isLight);

  if (accentColor === 'custom') {
    const tokens = computeCustomAccentTokens(normalizedCustom, isLight);
    for (const [key, value] of Object.entries(tokens)) {
      root.style.setProperty(key, value);
    }
  } else {
    for (const key of CUSTOM_ACCENT_CSS_VARS) {
      root.style.removeProperty(key);
    }
  }

  try {
    localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    localStorage.setItem(ACCENT_STORAGE_KEY, accentColor);
    if (customAccentHex) {
      localStorage.setItem(CUSTOM_ACCENT_STORAGE_KEY, normalizedCustom);
    }
  } catch {
    // Ignore storage write errors
  }
}
