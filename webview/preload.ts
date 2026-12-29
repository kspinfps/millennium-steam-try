import {
  type EngineConfig,
  type ExchangeRateState,
  SteamTryDomEngine,
} from '../shared/converter';

const STEAM_DOMAIN_RE = /(^|\.)(steampowered|steamcommunity)\.com$/i;
const STORAGE_KEY = 'millennium_steam_try_state_v1';
const BOOT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const VISIBLE_POLL_INTERVAL_MS = 30000;
const COLD_RETRY_DELAY_MS = 400;
const MAX_COLD_RETRIES = 12;

let warnedBackendUnavailable = false;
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

export default async function main(): Promise<void> {
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    document.documentElement?.dataset.steamTryOwner === 'cdp-bridge' ||
    window.location.protocol !== 'https:' ||
    /(^|\.)checkout\.steampowered\.com$/i.test(window.location.hostname) ||
    !STEAM_DOMAIN_RE.test(window.location.hostname)
  ) {
    return;
  }

  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }

  let disposed = false;
  let generation = 0;
  let ownerObserver: MutationObserver | null = null;
  let syncInFlight = false;
  let coldRetryCount = 0;
  let coldRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let pollInterval: ReturnType<typeof setInterval> | null = null;
  let engine: SteamTryDomEngine | null = null;

  let suspended = false;
  let ownsRoot = false;
  let lastState: ExchangeRateState | null = null;

  const canContinue = (): boolean => {
    if (disposed || suspended) return false;
    const owner = document.documentElement?.dataset.steamTryOwner;
    if ((ownsRoot || owner) && owner !== 'webkit-preload') {
      cleanup();
      return false;
    }
    return true;
  };

  const apply = (): void => {
    if (!canContinue() || !lastState) return;
    const root = document.documentElement;
    if (!root) {
      document.addEventListener('DOMContentLoaded', apply, { once: true });
      return;
    }
    const config = stateToEngineConfig(lastState);
    if (engine) {
      engine.updateConfig(config);
      return;
    }
    engine = new SteamTryDomEngine({ doc: document, root, targetWindow: window, config });
    ownsRoot = true;
    root.dataset.steamTryOwner = 'webkit-preload';
    if (typeof window.MutationObserver === 'function') {
      ownerObserver = new window.MutationObserver(() => { canContinue(); });
      ownerObserver.observe(root, { attributeFilter: ['data-steam-try-owner'] });
    }
    try {
      engine.start();
    } catch (error) {
      cleanup();
      throw error;
    }
  };

  const clearColdRetry = (): void => {
    if (coldRetryTimer !== null) {
      clearTimeout(coldRetryTimer);
      coldRetryTimer = null;
    }
  };

  const syncFromBackend = async (): Promise<void> => {
    if (!canContinue() || syncInFlight) {
      return;
    }
    if (typeof backend === 'undefined' || !backend || typeof backend.get_state !== 'function') {
      if (!warnedBackendUnavailable) {
        warnedBackendUnavailable = true;
        console.warn('[steam-try] backend unavailable');
      }
      return;
    }

    const currentGeneration = generation;
    syncInFlight = true;
    try {
      const nextRaw = await backend.get_state();
      if (currentGeneration !== generation || !canContinue() || !isValidState(nextRaw)) {
        return;
      }

      const cached = nextRaw.rate === 0 && nextRaw.refreshing
        ? readFreshCachedState() : null;
      if (lastState?.rate !== nextRaw.rate || lastState.updated_at !== nextRaw.updated_at ||
          lastState.rev !== nextRaw.rev || lastState.enabled !== nextRaw.enabled ||
          lastState.show_usd !== nextRaw.show_usd || lastState.show_original_usd !== nextRaw.show_original_usd) {
        writeCachedState(nextRaw);
      }
      lastState = cached ? { ...nextRaw, rate: cached.rate } : nextRaw;
      apply();
      if (disposed) return;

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
      if (currentGeneration === generation) syncInFlight = false;
    }
  };

  const handleFocus = (): void => { void syncFromBackend(); };
  const handleVisibilityChange = (): void => {
    if (canContinue() && document.visibilityState === 'visible') handleFocus();
  };

  function pause(): void {
    suspended = true;
    generation++;
    syncInFlight = false;
    clearColdRetry();
    if (pollInterval !== null) clearInterval(pollInterval);
    pollInterval = null;
    document.removeEventListener('DOMContentLoaded', apply);
    ownerObserver?.disconnect();
    ownerObserver = null;
    engine?.dispose();
  }

  function cleanup(): void {
    if (disposed) return;
    disposed = true;
    pause();
    window.removeEventListener('focus', handleFocus);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('pagehide', handlePageHide);
    window.removeEventListener('pageshow', handlePageShow);
    window.removeEventListener('unload', cleanup);
    const root = document.documentElement;
    if (ownsRoot && root?.dataset.steamTryOwner === 'webkit-preload') {
      delete root.dataset.steamTryOwner;
    }
    engine = null;
    if (activeCleanup === cleanup) activeCleanup = null;
  }

  function handlePageHide(event: PageTransitionEvent): void {
    if (event.persisted) pause();
    else cleanup();
  }

  function handlePageShow(event: PageTransitionEvent): void {
    if (!event.persisted || !suspended) return;
    suspended = false;
    if (!canContinue()) return;
    engine = null;
    if (ownsRoot) apply();
    coldRetryCount = 0;
    void start();
  }

  async function start(): Promise<void> {
    pollInterval = setInterval(handleVisibilityChange, VISIBLE_POLL_INTERVAL_MS);
    await syncFromBackend();
  }

  activeCleanup = cleanup;
  window.addEventListener('focus', handleFocus);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('pageshow', handlePageShow);
  window.addEventListener('unload', cleanup);
  await start();
}
