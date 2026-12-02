import {
  type EngineConfig,
  type ExchangeRateState,
  SteamTryDomEngine,
} from '../shared/converter';

const STEAM_DOMAIN_RE = /(^|\.)(steampowered|steamcommunity)\.com$/i;
const STORAGE_KEY = 'millennium_steam_try_state_v1';
const BOOT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const VISIBLE_POLL_INTERVAL_MS = 2000;
const COLD_RETRY_DELAY_MS = 400;
const MAX_COLD_RETRIES = 12;

let activeCleanup: (() => void) | null = null;

function isValidState(value: unknown): value is ExchangeRateState {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const candidate = value as Partial<ExchangeRateState>;
  return typeof candidate.rate === 'number' && Number.isFinite(candidate.rate);
}

function stateToEngineConfig(state: ExchangeRateState): EngineConfig {
  return {
    rate: state.rate,
    enabled: state.enabled ?? true,
    showUsd: state.show_usd ?? false,
    showOriginalUsd: state.show_original_usd ?? false,
  };
}

function parseFreshCachedState(raw: string | null): ExchangeRateState | null {
  if (!raw) {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isValidState(parsed) || parsed.rate <= 0) {
    return null;
  }
  const updatedAt = typeof parsed.updated_at === 'number' ? parsed.updated_at : 0;
  if (updatedAt <= 0) {
    return null;
  }
  const ageMs = Date.now() - updatedAt * 1000;
  if (ageMs < -300_000 || ageMs > BOOT_CACHE_TTL_MS) {
    return null;
  }
  return {
    ...parsed,
    convert_client_ui:
      typeof parsed.convert_client_ui === 'boolean' ? parsed.convert_client_ui : true,
  };
}

function readFreshCachedState(): ExchangeRateState | null {
  try {
    const fromLocal = parseFreshCachedState(window.localStorage.getItem(STORAGE_KEY));
    if (fromLocal) {
      return fromLocal;
    }
  } catch {
    // Ignore localStorage access / JSON errors and fall back to sessionStorage.
  }

  try {
    return parseFreshCachedState(window.sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeCachedState(state: ExchangeRateState): void {
  if (!Number.isFinite(state.rate) || state.rate <= 0) {
    return;
  }
  const serialized = JSON.stringify(state);
  try {
    window.localStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
  try {
    window.sessionStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

function hasStateChanged(
  prev: ExchangeRateState | null,
  next: ExchangeRateState,
): boolean {
  if (!prev) {
    return true;
  }
  return (
    prev.rev !== next.rev ||
    prev.rate !== next.rate ||
    prev.enabled !== next.enabled ||
    prev.show_usd !== next.show_usd ||
    prev.show_original_usd !== next.show_original_usd
  );
}

export default async function main(): Promise<void> {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !STEAM_DOMAIN_RE.test(window.location.hostname)
  ) {
    return;
  }

  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }

  let disposed = false;
  let syncInFlight = false;
  let coldRetryCount = 0;
  let coldRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let pollInterval: ReturnType<typeof setInterval> | null = null;
  let engine: SteamTryDomEngine | null = null;

  const cachedState = readFreshCachedState();
  let lastState: ExchangeRateState | null = cachedState;

  const ensureEngineStarted = (): boolean => {
    if (disposed || engine) {
      return Boolean(engine);
    }
    const root = document.body ?? document.documentElement;
    if (!root) {
      return false;
    }
    engine = new SteamTryDomEngine({
      doc: document,
      root,
      targetWindow: window,
      config: lastState
        ? stateToEngineConfig(lastState)
        : {
            rate: 0,
            enabled: true,
            showUsd: false,
            showOriginalUsd: false,
          },
    });
    engine.start();
    return true;
  };

  const clearColdRetry = (): void => {
    if (coldRetryTimer !== null) {
      clearTimeout(coldRetryTimer);
      coldRetryTimer = null;
    }
  };

  const syncFromBackend = async (): Promise<void> => {
    if (disposed || syncInFlight) {
      return;
    }
    if (typeof backend === 'undefined' || typeof backend.get_state !== 'function') {
      return;
    }

    syncInFlight = true;
    try {
      const nextRaw = await backend.get_state();
      if (disposed || !isValidState(nextRaw)) {
        return;
      }

      if (hasStateChanged(lastState, nextRaw)) {
        lastState = nextRaw;
        writeCachedState(nextRaw);
        if (engine) {
          engine.updateConfig(stateToEngineConfig(nextRaw));
        }
      } else {
        const shouldRefreshCache =
          !lastState || lastState.updated_at !== nextRaw.updated_at;
        lastState = nextRaw;
        if (shouldRefreshCache) {
          writeCachedState(nextRaw);
        }
      }

      if (nextRaw.rate > 0) {
        coldRetryCount = 0;
        clearColdRetry();
      } else if (nextRaw.refreshing && coldRetryCount < MAX_COLD_RETRIES) {
        coldRetryCount += 1;
        clearColdRetry();
        coldRetryTimer = setTimeout(() => {
          coldRetryTimer = null;
          void syncFromBackend();
        }, COLD_RETRY_DELAY_MS);
      }
    } catch {
      // Backend IPC may momentarily fail during navigation or reload; ignore silently.
    } finally {
      syncInFlight = false;
    }
  };

  const handleDomReady = (): void => {
    ensureEngineStarted();
  };

  const handleFocus = (): void => {
    void syncFromBackend();
  };

  const handleVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') {
      void syncFromBackend();
    }
  };

  const cleanup = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    clearColdRetry();

    if (pollInterval !== null) {
      clearInterval(pollInterval);
      pollInterval = null;
    }

    window.removeEventListener('focus', handleFocus);
    window.removeEventListener('beforeunload', cleanup);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    document.removeEventListener('DOMContentLoaded', handleDomReady);

    if (engine) {
      engine.dispose();
      engine = null;
    }

    if (activeCleanup === cleanup) {
      activeCleanup = null;
    }
  };

  activeCleanup = cleanup;

  if (!ensureEngineStarted()) {
    document.addEventListener('DOMContentLoaded', handleDomReady, { once: true });
  }

  window.addEventListener('focus', handleFocus);
  window.addEventListener('beforeunload', cleanup);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  pollInterval = setInterval(() => {
    if (!disposed && document.visibilityState === 'visible') {
      void syncFromBackend();
    }
  }, VISIBLE_POLL_INTERVAL_MS);

  await syncFromBackend();
}
