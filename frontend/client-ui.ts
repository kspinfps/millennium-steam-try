import { classMapList, Millennium, subscribePluginConfig } from 'millennium';
import {
  SteamTryDomEngine,
  type EngineConfig,
  type ExchangeRateState,
} from '../shared/converter';

/**
 * Steam Desktop Client native UI engine (SharedJSContext).
 * Attaches a SteamTryDomEngine to every eligible popup window.
 * NOTE: popup windows live in different JS realms -> never use `instanceof`.
 */

const EXCLUDED_KEY_RE =
  /Chat|Friend|Persona|AccountName|Comment|Review|Console|Terminal|GameList|AppList|GameNotes|Activity|Discussion|Forum|Broadcast|Code/i;
const ALLOWED_KEY_RE =
  /Wallet|Balance|AccountButton|AccountMenu|Price|Discount|StoreOriginal|StoreSale|DLC|Purchase|Cart|MicroTxn|Toast/i;
const SEMANTIC_CLASS_RE = /Price|Wallet|Balance|Account|DLC|Discount|Purchase|Cart|Toast/i;
const NEVER_ATTACH_RE = /friendslist|chat_|groupchat|voicechat|console|devtools/i;
const COMPOSITE_SHELL_RE = /SP Desktop|SP Overlay|Big Picture|QuickAccess|MainMenu/i;

export const EXTRA_EXCLUDED_SELECTOR =
  '.MillenniumDesktopSidebar, .MillenniumSettings, [data-steam-try-ignore="true"]';

export const REFRESH_INTERVAL_MS = 300_000;
export const COLD_START_RETRY_MS = 400;
export const COLD_START_MAX_RETRIES = 12;
const MAX_ANCESTOR_DEPTH = 4;

type Unsub = (() => void) | void;

export interface ClientUiEngine {
  updateConfig(partial: Partial<EngineConfig>): void;
  restoreAll(): void;
  dispose(): void;
  start?(): void;
  flushSync?(): void;
}

export interface ClientUiDeps {
  classMaps?: Array<Record<string, string>>;
  mainWindow?: Window | null;
  getState?: () => Promise<ExchangeRateState | null | undefined>;
  subscribeConfig?: (cb: (key: string, value: unknown) => void) => Unsub;
  addWindowCreateHook?: (cb: (ctx: any) => void) => void;
  registerUserChanges?: (cb: () => void) => Unsub;
  getLiveBalances?: () => string[];
  createEngine?: (
    config: EngineConfig,
    options: Record<string, unknown>,
  ) => ClientUiEngine;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
  /** Fired with the effective state after every backend read or config change. */
  onStateChange?: (state: ExchangeRateState) => void;
}

export interface ClientUiManager {
  start(): () => void;
  cleanup(): void;
  handlePopup(ctx: any): void;
  refreshState(): Promise<void>;
  /** Applies a state fetched elsewhere (settings panel) without waiting for a poll. */
  applyState(next: ExchangeRateState): void;
  isCompositeShell(name: string, title: string): boolean;
  engines: Map<Window, ClientUiEngine>;
}

function buildClassSets(maps: Array<Record<string, string>>): {
  excludedClasses: Set<string>;
  allowedClasses: Set<string>;
} {
  const excludedClasses = new Set<string>();
  const allowedClasses = new Set<string>();
  for (const mod of maps ?? []) {
    if (!mod || typeof mod !== 'object') continue;
    for (const key of Object.keys(mod)) {
      const minified = mod[key];
      if (typeof minified !== 'string' || !minified) continue;
      if (EXCLUDED_KEY_RE.test(key)) excludedClasses.add(minified);
      if (ALLOWED_KEY_RE.test(key)) allowedClasses.add(minified);
    }
  }
  return { excludedClasses, allowedClasses };
}

function classTokens(el: Element): string[] {
  const raw = (el as Element & { className?: unknown }).className;
  const str =
    typeof raw === 'string'
      ? raw
      : typeof (raw as { baseVal?: unknown } | undefined)?.baseVal === 'string'
        ? String((raw as { baseVal: string }).baseVal)
        : (el.getAttribute?.('class') ?? '');
  return str ? str.split(/\s+/).filter(Boolean) : [];
}

function defaultLiveBalances(): string[] {
  try {
    const user = (window as any).App?.m_CurrentUser;
    const out: string[] = [];
    for (const v of [user?.strAccountBalance, user?.strAccountBalancePending]) {
      const t = typeof v === 'string' ? v.trim() : '';
      if (t) out.push(t);
    }
    return out;
  } catch {
    return [];
  }
}

export function createClientUiManager(deps: ClientUiDeps = {}): ClientUiManager {
  const classMaps = deps.classMaps ?? (classMapList as unknown as Array<Record<string, string>>);
  const { excludedClasses, allowedClasses } = buildClassSets(classMaps);
  const mainWin: Window | null =
    deps.mainWindow !== undefined ? deps.mainWindow : typeof window !== 'undefined' ? window : null;
  const getLiveBalances = deps.getLiveBalances ?? defaultLiveBalances;
  const _setInterval = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const _clearInterval = deps.clearInterval ?? ((id) => clearInterval(id as any));
  const _setTimeout = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const _clearTimeout = deps.clearTimeout ?? ((id) => clearTimeout(id as any));

  const engines = new Map<Window, ClientUiEngine>();
  const popupCleanups = new Map<Window, () => void>();

  let disposed = false;
  let started = false;
  let state: ExchangeRateState | null = null;
  let enabled = true;
  let showUsd = false;
  let showOriginalUsd = false;
  let convertClientUi = true;

  let unsubConfig: Unsub;
  let unsubUser: Unsub;
  let refreshTimer: unknown = null;
  let coldTimer: unknown = null;
  let followUpTimer: unknown = null;
  let followUpCount = 0;
  let syncInFlight = false;
  let focusHandler: (() => void) | null = null;
  let unloadHandler: (() => void) | null = null;

  const currentConfig = (): EngineConfig => ({
    rate: state && Number.isFinite(state.rate) && state.rate > 0 ? state.rate : 0,
    enabled: enabled && convertClientUi,
    showUsd,
    showOriginalUsd,
  });

  const applyConfigAll = (): void => {
    if (disposed) return;
    const cfg = currentConfig();
    for (const engine of engines.values()) {
      try {
        engine.updateConfig(cfg);
        if (!cfg.enabled) engine.restoreAll();
      } catch {
        /* ignore per-engine failure */
      }
    }
  };

  const rescanAll = (): void => {
    if (disposed) return;
    for (const engine of engines.values()) {
      try {
        engine.flushSync?.();
      } catch {
        /* ignore */
      }
    }
  };

  const adoptState = (next: ExchangeRateState | null | undefined): void => {
    if (!next || typeof next !== 'object') return;
    state = next;
    if (typeof next.enabled === 'boolean') enabled = next.enabled;
    if (typeof next.show_usd === 'boolean') showUsd = next.show_usd;
    if (typeof next.show_original_usd === 'boolean') showOriginalUsd = next.show_original_usd;
    if (typeof next.convert_client_ui === 'boolean') convertClientUi = next.convert_client_ui;
  };

  const emitState = (): void => {
    if (disposed || !deps.onStateChange) return;
    try {
      deps.onStateChange({
        rate: 0,
        updated_at: 0,
        source: '',
        refreshing: false,
        error: '',
        rev: 0,
        ...state,
        enabled,
        show_usd: showUsd,
        show_original_usd: showOriginalUsd,
        convert_client_ui: convertClientUi,
      });
    } catch {
      /* a listener must never break the client UI */
    }
  };

  const getStateFn =
    deps.getState ??
    (async () => {
      if (typeof backend === 'undefined' || typeof backend.get_state !== 'function') return null;
      return (await backend.get_state()) as ExchangeRateState;
    });

  const refreshState = async (): Promise<void> => {
    if (disposed || syncInFlight) return;
    syncInFlight = true;
    try {
      const next = await getStateFn();
      if (disposed) return;
      if (!next) return;
      adoptState(next);
      applyConfigAll();
      emitState();
    } catch {
      /* backend not ready */
    } finally {
      syncInFlight = false;
    }
  };

  // A backend refresh finishes asynchronously: pick its result up even if the
  // settings panel that requested it has been closed.
  const scheduleFollowUp = (): void => {
    if (disposed || followUpTimer !== null || followUpCount >= COLD_START_MAX_RETRIES) return;
    followUpTimer = _setTimeout(() => {
      followUpTimer = null;
      followUpCount += 1;
      void refreshState().then(() => {
        if (state?.refreshing) scheduleFollowUp();
      });
    }, COLD_START_RETRY_MS * 2);
  };

  const applyState = (next: ExchangeRateState): void => {
    if (disposed || !next || typeof next !== 'object') return;
    adoptState(next);
    applyConfigAll();
    emitState();
    if (next.refreshing) {
      scheduleFollowUp();
    } else {
      followUpCount = 0;
    }
  };

  const startColdRetry = (): void => {
    let attempts = 0;
    const tick = (): void => {
      coldTimer = null;
      if (disposed) return;
      const cold = !state || !(state.rate > 0);
      if (!cold && !(state && state.refreshing && !(state.rate > 0))) return;
      if (attempts >= COLD_START_MAX_RETRIES) return;
      attempts += 1;
      void refreshState().then(() => {
        if (disposed) return;
        if (state && state.rate <= 0 && state.refreshing && attempts < COLD_START_MAX_RETRIES) {
          coldTimer = _setTimeout(tick, COLD_START_RETRY_MS);
        }
      });
    };
    coldTimer = _setTimeout(tick, COLD_START_RETRY_MS);
  };

  const isCompositeShell = (name: string, title: string): boolean => {
    if (!name) return true; // unknown window: be conservative
    return COMPOSITE_SHELL_RE.test(`${name} ${title}`);
  };

  const hasAllowedAncestry = (parent: Element): boolean => {
    let el: Element | null = parent;
    for (let depth = 0; el && depth <= MAX_ANCESTOR_DEPTH; depth += 1) {
      if (el.nodeType !== 1) break;
      for (const cls of classTokens(el)) {
        if (allowedClasses.has(cls) || SEMANTIC_CLASS_RE.test(cls)) return true;
      }
      el = el.parentElement;
    }
    return false;
  };

  const matchesLiveBalance = (textNode: Text): boolean => {
    const value = textNode.nodeValue?.trim();
    if (!value) return false;
    for (const bal of getLiveBalances()) {
      if (value === bal || value.includes(bal)) return true;
    }
    return false;
  };

  const shouldAttachToPopup = (
    popupWin: Window | undefined,
    popupDoc: Document | undefined,
    name: string,
    title: string,
  ): boolean => {
    if (!popupWin || !popupDoc) return false;
    try {
      const loc = popupWin.location;
      const protocol = loc?.protocol ?? '';
      const hostname = loc?.hostname ?? '';
      const originOk =
        protocol === 'about:' || hostname === '' || hostname === 'steamloopback.host';
      if (!originOk) return false;
    } catch {
      return false;
    }
    if (NEVER_ATTACH_RE.test(`${name} ${title}`)) return false;
    return true;
  };

  const detachPopup = (popupWin: Window): void => {
    const cleanup = popupCleanups.get(popupWin);
    popupCleanups.delete(popupWin);
    try {
      cleanup?.();
    } catch {
      /* ignore */
    }
    const engine = engines.get(popupWin);
    engines.delete(popupWin);
    if (engine) {
      try {
        engine.dispose();
      } catch {
        /* ignore */
      }
    }
  };

  const handlePopup = (ctx: any): void => {
    if (disposed) return;
    try {
      const popupWin: Window | undefined = ctx?.window ?? ctx?.m_popup?.window;
      const popupDoc: Document | undefined = popupWin?.document;
      if (!popupWin || !popupDoc) return;
      if (engines.has(popupWin)) return;

      const name = String(ctx?.m_strName ?? popupWin?.name ?? '');
      const title = String(ctx?.m_strTitle ?? popupDoc?.title ?? '');
      if (!shouldAttachToPopup(popupWin, popupDoc, name, title)) return;

      const composite = isCompositeShell(name, title);

      const excludeElement = (el: Element): boolean => {
        if (el.nodeType !== 1) return false;
        for (const cls of classTokens(el)) {
          if (excludedClasses.has(cls)) return true;
        }
        return false;
      };

      const allowTextNode = (textNode: Text, parentElement: Element): boolean => {
        if (!composite) return true;
        if (parentElement && parentElement.nodeType === 1 && hasAllowedAncestry(parentElement)) {
          return true;
        }
        return matchesLiveBalance(textNode);
      };

      const options = {
        doc: popupDoc,
        root: popupDoc.body ?? popupDoc.documentElement,
        targetWindow: popupWin,
        extraExcludedSelector: EXTRA_EXCLUDED_SELECTOR,
        excludeElement,
        allowTextNode,
      };
      const cfg = currentConfig();
      const engine: ClientUiEngine = deps.createEngine
        ? deps.createEngine(cfg, options)
        : new SteamTryDomEngine({ ...options, config: cfg });

      engines.set(popupWin, engine);

      const onGone = (): void => detachPopup(popupWin);
      popupWin.addEventListener('unload', onGone);
      popupWin.addEventListener('pagehide', onGone);
      popupCleanups.set(popupWin, () => {
        try {
          popupWin.removeEventListener('unload', onGone);
          popupWin.removeEventListener('pagehide', onGone);
        } catch {
          /* window already gone */
        }
      });

      engine.start?.();
      engine.updateConfig(cfg);
    } catch {
      /* never break Steam's window creation */
    }
  };

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    if (refreshTimer !== null) _clearInterval(refreshTimer);
    if (coldTimer !== null) _clearTimeout(coldTimer);
    if (followUpTimer !== null) _clearTimeout(followUpTimer);
    refreshTimer = null;
    coldTimer = null;
    followUpTimer = null;
    try {
      if (typeof unsubConfig === 'function') unsubConfig();
    } catch {
      /* ignore */
    }
    try {
      if (typeof unsubUser === 'function') unsubUser();
    } catch {
      /* ignore */
    }
    if (mainWin) {
      try {
        if (focusHandler) mainWin.removeEventListener('focus', focusHandler);
        if (unloadHandler) {
          mainWin.removeEventListener('beforeunload', unloadHandler);
          mainWin.removeEventListener('unload', unloadHandler);
        }
      } catch {
        /* ignore */
      }
    }
    for (const win of Array.from(engines.keys())) {
      const engine = engines.get(win);
      try {
        engine?.restoreAll();
      } catch {
        /* ignore */
      }
      detachPopup(win);
    }
    engines.clear();
    popupCleanups.clear();
    try {
      if ((mainWin as any)?.__STEAM_TRY_CLIENT_CLEANUP__ === cleanup) {
        delete (mainWin as any).__STEAM_TRY_CLIENT_CLEANUP__;
      }
    } catch {
      /* ignore */
    }
  };

  const start = (): (() => void) => {
    if (started || disposed) return cleanup;
    started = true;

    // Singleton hook: tear down any previous instance (plugin reload).
    try {
      (mainWin as any)?.__STEAM_TRY_CLIENT_CLEANUP__?.();
      if (mainWin) (mainWin as any).__STEAM_TRY_CLIENT_CLEANUP__ = cleanup;
    } catch {
      /* ignore */
    }

    // Direct, un-aliased call: required by Starlight's AST transform.
    unsubConfig = deps.subscribeConfig
      ? deps.subscribeConfig(onConfigChange)
      : subscribePluginConfig((key: string, value: any) => onConfigChange(key, value));

    const addHook =
      deps.addWindowCreateHook ??
      ((cb: (ctx: any) => void) => {
        Millennium.AddWindowCreateHook?.(cb);
      });
    addHook((ctx: any) => {
      if (disposed) return;
      handlePopup(ctx);
    });

    try {
      const register =
        deps.registerUserChanges ??
        ((cb: () => void) =>
          (
            (globalThis as any).SteamClient?.User?.RegisterForCurrentUserChanges?.(cb) as
              | { unregister?: () => void }
              | void
          ));
      const handle = register(() => {
        if (disposed) return;
        void refreshState().then(rescanAll);
      }) as { unregister?: () => void } | (() => void) | void;
      unsubUser =
        typeof handle === 'function'
          ? handle
          : handle && typeof handle.unregister === 'function'
            ? () => handle.unregister?.()
            : undefined;
    } catch {
      /* SteamClient unavailable */
    }

    void refreshState().then(startColdRetry);
    refreshTimer = _setInterval(() => void refreshState(), REFRESH_INTERVAL_MS);

    if (mainWin) {
      focusHandler = () => void refreshState();
      unloadHandler = () => cleanup();
      mainWin.addEventListener('focus', focusHandler);
      mainWin.addEventListener('beforeunload', unloadHandler);
      mainWin.addEventListener('unload', unloadHandler);
    }

    return cleanup;
  };

  function onConfigChange(key: string, value: unknown): void {
    if (disposed) return;
    switch (key) {
      case 'enabled':
        enabled = value !== false;
        break;
      case 'show_usd':
        showUsd = value === true;
        break;
      case 'show_original_usd':
        showOriginalUsd = value === true;
        break;
      case 'convert_client_ui':
        convertClientUi = value !== false;
        break;
      default:
        return;
    }
    applyConfigAll();
    emitState();
  }

  return { start, cleanup, handlePopup, refreshState, applyState, isCompositeShell, engines };
}

export function startClientUiManager(): () => void {
  return createClientUiManager().start();
}
