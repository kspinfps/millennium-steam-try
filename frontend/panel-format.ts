import { formatConvertedPrice } from '../shared/converter';

/** Sample amount used by the live preview row in the settings panel. */
export const PREVIEW_USD = 19.99;

const SOURCE_LABELS: Record<string, string> = {
  'binance-vision': 'Binance Vision',
  binance: 'Binance',
  'open-er-api': 'Open ER-API',
  frankfurter: 'Frankfurter',
};

export function formatSource(source: string, tr: boolean): string {
  if (!source) {
    return '—';
  }
  if (source === 'cache') {
    return tr ? 'Önbellek' : 'Cache';
  }
  return SOURCE_LABELS[source] ?? source;
}

/**
 * Human-friendly relative time: `Just now` / `2m ago` (`Az önce` / `2 dk önce`).
 * Falls back to `null` for timestamps older than a day or in the far future so the
 * caller can render an absolute date instead.
 */
export function formatRelativeTime(
  timestampSec: number,
  nowMs: number,
  tr: boolean,
): string | null {
  if (!Number.isFinite(timestampSec) || timestampSec <= 0) {
    return null;
  }
  const diffSec = Math.floor(nowMs / 1000 - timestampSec);
  if (diffSec < -300) {
    return null;
  }
  if (diffSec < 45) {
    return tr ? 'Az önce' : 'Just now';
  }
  const minutes = Math.max(1, Math.round(diffSec / 60));
  if (minutes < 60) {
    return tr ? `${minutes} dk önce` : `${minutes}m ago`;
  }
  const hours = Math.floor(diffSec / 3600);
  if (hours < 24) {
    return tr ? `${hours} sa önce` : `${hours}h ago`;
  }
  return null;
}

/** Live preview text that reacts to the `showUsd` setting. */
export function formatPreview(rate: number, showUsd: boolean): string | null {
  if (!Number.isFinite(rate) || rate <= 0) {
    return null;
  }
  const converted = formatConvertedPrice(PREVIEW_USD, rate, showUsd);
  return showUsd ? converted : `$${PREVIEW_USD.toFixed(2)} → ${converted}`;
}
