import { describe, expect, test } from 'bun:test';
import { formatPreview, formatRelativeTime, formatSource } from '../frontend/panel-format';

describe('settings panel formatting', () => {
  const now = 1_700_000_000_000;
  const sec = now / 1000;

  test('relative time (EN/TR)', () => {
    expect(formatRelativeTime(sec - 5, now, false)).toBe('Just now');
    expect(formatRelativeTime(sec - 5, now, true)).toBe('Az önce');
    expect(formatRelativeTime(sec - 120, now, false)).toBe('2m ago');
    expect(formatRelativeTime(sec - 120, now, true)).toBe('2 dk önce');
    expect(formatRelativeTime(sec - 3 * 3600, now, false)).toBe('3h ago');
    expect(formatRelativeTime(sec - 3 * 86400, now, false)).toBeNull();
    expect(formatRelativeTime(0, now, false)).toBeNull();
    expect(formatRelativeTime(sec + 86400, now, false)).toBeNull();
  });

  test('source labels', () => {
    expect(formatSource('binance-vision', false)).toBe('Binance Vision');
    expect(formatSource('binance', false)).toBe('Binance');
    expect(formatSource('open-er-api', false)).toBe('Open ER-API');
    expect(formatSource('frankfurter', false)).toBe('Frankfurter');
    expect(formatSource('cache', true)).toBe('Önbellek');
    expect(formatSource('', false)).toBe('—');
  });

  test('live preview reacts to showUsd', () => {
    expect(formatPreview(51.58, false)).toBe('$19.99 → 1031.08 TL');
    expect(formatPreview(51.58, true)).toBe('19.99$ (1031.08 TL)');
    expect(formatPreview(0, true)).toBeNull();
  });
});
