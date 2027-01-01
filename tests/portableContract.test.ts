import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  cleanUrl, urlKey, parseLibrary, serializeLibrary, PORTABLE_BYTES,
} from '@/src/core/sync/portableCodec';

const corpus: {
  valid: { text: string; items: number }[];
  invalid: string[];
  urls: { raw: string; clean: string | null; key: string | null }[];
} = JSON.parse(readFileSync('shared/fixtures/library-v1.json', 'utf8'));
const now = 1_750_000_000_000;

describe('Shared Android and browser library contract', () => {
  it.each(corpus.valid.map((c, i) => [i, c] as const))('round trips document %i', (_, sample) => {
    const data = parseLibrary(sample.text, now);
    expect(data.items).toHaveLength(sample.items);
    const output = serializeLibrary(data, now);
    expect(parseLibrary(output, now)).toEqual(data);
    expect(output).not.toContain('unknownTop');
  });
  it.each(corpus.invalid.map((c, i) => [i, c] as const))('rejects document %i', (_, text) => {
    expect(() => parseLibrary(text, now)).toThrow();
  });
  it.each(corpus.urls)('matches $raw', ({ raw, clean, key }) => {
    expect(cleanUrl(raw)).toBe(clean);
    expect(urlKey(raw)).toBe(key);
  });
  it('rejects overly large transfers before parsing', () => {
    expect(() => parseLibrary(' '.repeat(PORTABLE_BYTES) + '{}', now)).toThrow();
  });
  it('removes unknown fields on export as well as import', () => {
    const data = parseLibrary(corpus.valid[0]!.text, now);
    const text = serializeLibrary(Object.assign(data, { headers: 'private' }), now);
    expect(text).not.toContain('private');
  });
});
