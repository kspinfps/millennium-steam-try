import { MillenniumChromeDevToolsProtocol } from 'millennium';
import type { ExchangeRateState } from '../shared/converter';

/**
 * SharedJSContext -> Steam Store/Community CDP bridge for Millennium v3.10.0,
 * where the `[webkit]` isolated world cannot reach the backend (no FFI).
 *
 * The injected page script is a raw string on purpose: the bundler/minifier can
 * never rewrite it or make it depend on anything from this module's scope.
 */

export const PLUGIN_ID = 'com.kspinfps.steam-try';

export interface BridgeConfig {
  rate: number;
  enabled: boolean;
  showUsd: boolean;
  showOriginalUsd: boolean;
}

export interface WebkitTargetInfo {
  targetId: string;
  type: string;
  url: string;
  canAccessOpener?: boolean;
}

export interface AttachedTarget {
  targetId: string;
  sessionId: string;
  identifier: string;
  url: string;
  /** Config baked into the registered new-document script. */
  config: BridgeConfig;
  /** Serializes script re-registration per session. */
  queue: Promise<void>;
}

export interface CdpClient {
  on(event: any, listener: (params: any) => void): () => void;
  send(method: any, params?: any, sessionId?: string): Promise<any>;
}

export interface WebkitBridgeDeps {
  cdp?: CdpClient;
  /** Object holding the hot-reload singletons (defaults to `window`). */
  host?: any;
  initialConfig?: Partial<BridgeConfig>;
}

export interface WebkitBridge {
  start(): Promise<void>;
  updateState(state: Partial<ExchangeRateState> | null | undefined): Promise<void>;
  cleanup(): Promise<void>;
  attachedTargets: Map<string, AttachedTarget>;
}

export function sanitizeBridgeConfig(input: {
  rate?: unknown;
  enabled?: unknown;
  showUsd?: unknown;
  showOriginalUsd?: unknown;
}): BridgeConfig {
  const rate = Number(input.rate) || 0;
  return {
    rate: Number.isFinite(rate) && rate > 0 ? rate : 0,
    enabled: Boolean(input.enabled),
    showUsd: Boolean(input.showUsd),
    showOriginalUsd: Boolean(input.showOriginalUsd),
  };
}

/** Layer 1 guard: which CDP targets may be attached to at all. */
export function isAllowedWebkitTarget(
  targetInfo: Partial<WebkitTargetInfo> | null | undefined,
): boolean {
  if (!targetInfo || targetInfo.type !== 'page' || targetInfo.canAccessOpener) {
    return false;
  }
  try {
    const url = new URL(String(targetInfo.url));
    if (url.protocol !== 'https:') {
      return false;
    }
    const host = url.hostname.toLowerCase().replace(/\.+$/, '');
    if (
      host === 'checkout.steampowered.com' ||
      host.endsWith('.checkout.steampowered.com') ||
      host === 'steamloopback.host'
    ) {
      return false;
    }
    return /(^|\.)(steampowered|steamcommunity)\.com$/.test(host);
  } catch {
    return false;
  }
}

const PAGE_SCRIPT: string = String.raw`function (INITIAL_CFG) {
  'use strict';
  var pageHost = String(window.location.hostname || '').toLowerCase().replace(/\.+$/, '');
  if (window.location.protocol !== 'https:' ||
      pageHost === 'checkout.steampowered.com' ||
      pageHost.endsWith('.checkout.steampowered.com') ||
      pageHost === 'steamloopback.host' ||
      !/(^|\.)(steampowered|steamcommunity)\.com$/.test(pageHost)) {
    return;
  }

  var document = window.document;
  if (!document) return;

  var OWNER = 'cdp-bridge';
  var FOREIGN_OWNER = 'webkit-preload';

  function ownerOf() {
    var root = document.documentElement;
    return root && root.dataset ? root.dataset.steamTryOwner : undefined;
  }

  if (ownerOf() === FOREIGN_OWNER) return;

  var existingBridge = window.__STEAM_TRY_BRIDGE__;
  if (existingBridge && typeof existingBridge.pushConfig === 'function') {
    existingBridge.pushConfig(INITIAL_CFG);
    return;
  }

  var STORAGE_KEY = 'millennium_steam_try_state_v1';
  var CACHE_TTL_MS = 86400000;
  var STYLE_ID = 'millennium-steam-try-style';
  var STYLE_CLASS = 'steam-try';
  var FRAME_BUDGET_MS = 4;
  var SYNC_BUDGET_MS = 3;
  var MAX_PROBE_TEXT = 200;
  var firstUsd = -1;
  var EXCLUDED_TAGS = new Set(['INPUT', 'TEXTAREA', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE',
    'PRE', 'SVG', 'MATH', 'OPTION', 'TITLE']);
  var EXCLUDED_SELECTOR = '[contenteditable="true"], [contenteditable=""], .account_name, ' +
    '.persona_name, .commentthread_comment_text, .review_box .content, .forum_op, .bb_code';
  var ORIGINAL_SELECTOR = '.discount_original_price, [class*="StoreOriginalPrice"], ' +
    '[class*="OriginalPrice"], s, strike, del';
  var INTEGER_SELECTOR = '.jqplot-xaxis-tick, .jqplot-yaxis-tick, .price, ' +
    '.discount_final_price, .discount_original_price, .game_purchase_price, .sale_price, ' +
    '.normal_price, [class*="Price"], [class*="GiftCard"], #header_wallet_balance';
  var PURE_RE = /^\s*[-+(]?\s*(?:(?:US)?\$\s*\d[\d,]*(?:\.\d{2})?(?:\s*USD)?|USD[ \t\u00a0\u202f\u2009]+(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?)\s*[)]?\s*$/;
  var FOREIGN_SUFFIX_RE = /^[ \t\u00a0\u202f\u2009]*(?:CAD|AUD|NZD|HKD|SGD|TWD|MXN|CLP|COP|ARS|UYU|BRL|BZD|FJD|JMD|TTD|XCD)\b/i;
  var FOREIGN_PREFIX_RE = /\b(?:CAD|AUD|NZD|HKD|SGD|TWD|MXN|CLP|COP|ARS|UYU|BRL|BZD|FJD|JMD|TTD|XCD)[ \t\u00a0\u202f\u2009]+$/i;
  var PRICE_RE = /(?<![A-Za-z$])(?:US)?\$[ \t\u00a0\u202f\u2009]*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?(?:([ \t\u00a0\u202f\u2009]*USD\b)|(?!(?:\.\d|\d|,\d|[A-Za-z])))|(?<![A-Za-z$])USD[ \t\u00a0\u202f\u2009]+(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?(?![\d.,A-Za-z])/g;

  function toConfig(input) {
    var value = input || {};
    var rate = Number(value.rate) || 0;
    return {
      rate: isFinite(rate) && rate > 0 ? rate : 0,
      enabled: Boolean(value.enabled),
      showUsd: Boolean(value.showUsd),
      showOriginalUsd: Boolean(value.showOriginalUsd)
    };
  }

  function readCache() {
    var names = ['localStorage', 'sessionStorage'];
    for (var i = 0; i < names.length; i++) {
      try {
        var parsed = JSON.parse(window[names[i]].getItem(STORAGE_KEY));
        if (!parsed || typeof parsed.rate !== 'number' || !isFinite(parsed.rate) || parsed.rate <= 0) continue;
        if (!(parsed.updated_at > 0)) continue;
        var age = Date.now() - parsed.updated_at * 1000;
        if (age < -300000 || age > CACHE_TTL_MS) continue;
        return parsed;
      } catch (e) {}
    }
    return null;
  }

  function writeCache() {
    if (!(config.rate > 0)) return;
    var previous = readCache();
    var serialized = JSON.stringify({
      rate: config.rate,
      updated_at: previous && previous.rate === config.rate ? previous.updated_at : Math.floor(Date.now() / 1000),
      source: 'cache',
      refreshing: false,
      error: '',
      rev: 0,
      enabled: config.enabled,
      show_usd: config.showUsd,
      show_original_usd: config.showOriginalUsd,
      convert_client_ui: true
    });
    try { window.localStorage.setItem(STORAGE_KEY, serialized); } catch (e) {}
    try { window.sessionStorage.setItem(STORAGE_KEY, serialized); } catch (e) {}
  }

  function withCache(base) {
    if (base.rate > 0) return base;
    var cached = readCache();
    if (!cached) return base;
    return {
      rate: cached.rate,
      enabled: base.enabled && cached.enabled !== false,
      showUsd: base.showUsd || cached.show_usd === true,
      showOriginalUsd: base.showOriginalUsd || cached.show_original_usd === true
    };
  }

  var config = withCache(toConfig(INITIAL_CFG));
  var generation = 0;
  var disposed = false;
  var suspended = false;
  var observer = null;
  var bootObserver = null;
  var rafId = null;
  var hiddenTimerId = null;
  var walker = null;
  var walkerRoot = null;
  var pending = new Set();
  var nodeState = new WeakMap();
  var trackedSet = new WeakSet();
  var tracked = new Set();
  var styled = new Map();
  var syncUsed = 0;
  var syncStart = 0;

  function now() {
    var perf = window.performance;
    return perf && typeof perf.now === 'function' ? perf.now() : Date.now();
  }

  function ready() {
    return !disposed && !suspended && config.enabled && config.rate > 0;
  }

  function hasMarker(text) {
    return text.indexOf('$') !== -1 || text.indexOf('USD') !== -1;
  }

  function convert(text, allowIntegerContainer) {
    if (!text || !hasMarker(text) || !(config.rate > 0)) return null;
    var allowInteger = allowIntegerContainer || PURE_RE.test(text);
    var changed = false;
    firstUsd = -1;
    PRICE_RE.lastIndex = 0;
    var result = text.replace(PRICE_RE, function (match, intPart, decPart, usdSuffix, preInt, preDec, offset, full) {
      if (FOREIGN_PREFIX_RE.test(full.slice(0, offset)) ||
          FOREIGN_SUFFIX_RE.test(full.slice(offset + match.length))) return match;
      var digits;
      if (intPart !== undefined) {
        if (!decPart && !usdSuffix && !allowInteger) return match;
        digits = intPart.replace(/,/g, '') + (decPart || '');
      } else {
        if (!preDec && !allowInteger) return match;
        digits = preInt.replace(/,/g, '') + (preDec ? '.' + preDec : '');
      }
      var usd = parseFloat(digits);
      if (!isFinite(usd)) return match;
      changed = true;
      if (firstUsd < 0) firstUsd = usd;
      var lira = (usd * config.rate).toFixed(2) + ' TL';
      return config.showUsd ? usd.toFixed(2) + '$ (' + lira + ')' : lira;
    });
    return changed && result !== text ? result : null;
  }

  function closest(el, selector) {
    if (!el || typeof el.closest !== 'function') return false;
    try { return el.closest(selector) !== null; } catch (e) { return false; }
  }

  function isExcluded(el) {
    if (!el) return true;
    for (var current = el; current; current = current.parentElement) {
      if (current.tagName && EXCLUDED_TAGS.has(current.tagName.toUpperCase())) return true;
      if (typeof current.getAttribute === 'function') {
        var editable = current.getAttribute('contenteditable');
        if (editable === 'true' || editable === '') return true;
      }
    }
    return closest(el, EXCLUDED_SELECTOR);
  }

  function hasTwoPrices(text) {
    PRICE_RE.lastIndex = 0;
    var two = PRICE_RE.test(text) && PRICE_RE.test(text);
    PRICE_RE.lastIndex = 0;
    return two;
  }

  /* Class-based selectors first, then computed line-through / drawn ::before, ::after strikes. */
  function isOriginalPrice(el) {
    if (closest(el, ORIGINAL_SELECTOR)) return true;
    if (typeof window.getComputedStyle !== 'function') return false;
    var current = el;
    for (var depth = 0; current && depth <= 2; depth++, current = current.parentElement) {
      var probeText = current.textContent || '';
      /* Static selectors missed: never force layout on body-sized containers. */
      if (probeText.length > MAX_PROBE_TEXT) break;
      /* A container holding both prices must not mark the final price as original. */
      if (hasTwoPrices(probeText)) break;
      try {
        if (String(window.getComputedStyle(current).textDecorationLine || '').indexOf('line-through') !== -1) {
          return true;
        }
        var pseudos = ['::before', '::after'];
        for (var i = 0; i < pseudos.length; i++) {
          var style = window.getComputedStyle(current, pseudos[i]);
          if ((style.content === '""' || style.content === "''") && style.position === 'absolute') {
            var height = parseFloat(style.height);
            if (parseFloat(style.borderBottomWidth) > 0 || parseFloat(style.borderTopWidth) > 0 ||
                (height > 0 && height <= 4)) {
              return true;
            }
          }
        }
      } catch (e) {}
    }
    return false;
  }

  function syncStyleTag() {
    var existing = document.getElementById(STYLE_ID);
    if (!disposed && config.enabled && config.showUsd && styled.size > 0) {
      var target = document.head || document.documentElement;
      if (existing || !target) return;
      var style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = '.' + STYLE_CLASS + ' { font-size: 0.8em !important; }';
      target.appendChild(style);
    } else if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }

  /* Hover tooltips: only ever on elements that had no title of their own. */
  var titled = new Map();

  function detachTitle(entry, node) {
    var el = entry.title;
    if (!el) return;
    entry.title = null;
    var rec = titled.get(el);
    if (!rec) return;
    rec.nodes.delete(node);
    if (rec.nodes.size > 0) return;
    titled.delete(el);
    if (el.getAttribute('title') === rec.value) el.removeAttribute('title');
  }

  function attachTitle(entry, node, el, usd) {
    if (typeof el.setAttribute !== 'function' || !(usd >= 0)) return;
    if (entry.title && entry.title !== el) detachTitle(entry, node);
    var value = '$' + usd.toFixed(2) + ' (1$ = ' + config.rate.toFixed(2) + ' TL)';
    var rec = titled.get(el);
    if (rec && el.getAttribute('title') !== rec.value) {
      titled.delete(el);
      rec = undefined;
      if (entry.title === el) entry.title = null;
    }
    if (!rec) {
      if (el.hasAttribute('title')) return;
      rec = { value: value, nodes: new Set() };
      titled.set(el, rec);
      el.setAttribute('title', value);
    } else if (rec.value !== value) {
      rec.value = value;
      el.setAttribute('title', value);
    }
    rec.nodes.add(node);
    entry.title = el;
  }

  function clearTitles() {
    titled.forEach(function (rec, el) {
      if (el.getAttribute('title') === rec.value) el.removeAttribute('title');
    });
    titled.clear();
  }

  function detachStyle(entry, node) {
    var el = entry.styled;
    if (!el) return;
    entry.styled = null;
    var nodes = styled.get(el);
    if (nodes) {
      nodes.delete(node);
      if (nodes.size > 0) return;
      styled.delete(el);
    }
    el.classList.remove(STYLE_CLASS);
  }

  function attachStyle(entry, node, el) {
    if (entry.styled && entry.styled !== el) detachStyle(entry, node);
    var nodes = styled.get(el);
    if (!nodes) {
      nodes = new Set();
      styled.set(el, nodes);
    }
    nodes.add(node);
    el.classList.add(STYLE_CLASS);
    syncStyleTag();
    entry.styled = el;
  }

  function track(node) {
    if (trackedSet.has(node)) return;
    trackedSet.add(node);
    tracked.add(typeof WeakRef === 'function' ? new WeakRef(node) : { deref: function () { return node; } });
  }

  function forEachTracked(callback) {
    tracked.forEach(function (ref) {
      var node = ref.deref();
      var entry = node && nodeState.get(node);
      if (!entry || node.isConnected === false) {
        if (entry) { detachStyle(entry, node); detachTitle(entry, node); }
        if (node) trackedSet.delete(node);
        tracked.delete(ref);
        return;
      }
      if (callback) callback(node, entry);
    });
  }

  function pruneDisconnected() {
    if (tracked.size > 256) forEachTracked();
    titled.forEach(function (rec, el) {
      rec.nodes.forEach(function (node) {
        if (el.isConnected !== false && node.parentElement === el && node.isConnected !== false && nodeState.has(node)) return;
        rec.nodes.delete(node);
      });
      if (el.isConnected === false) {
        titled.delete(el);
      } else if (!rec.nodes.size) {
        titled.delete(el);
        if (el.getAttribute('title') === rec.value) el.removeAttribute('title');
      }
    });
    styled.forEach(function (nodes, el) {
      nodes.forEach(function (node) {
        if (el.isConnected !== false && node.parentElement === el && node.isConnected !== false) return;
        var entry = nodeState.get(node);
        if (entry && entry.styled === el) entry.styled = null;
        nodes.delete(node);
      });
      if (!nodes.size) {
        el.classList.remove(STYLE_CLASS);
        styled.delete(el);
      }
    });
    if (!styled.size) syncStyleTag();
  }

  function restoreNode(node, entry) {
    if (node.nodeValue === entry.rendered && node.nodeValue !== entry.original) {
      node.nodeValue = entry.original;
    }
    entry.rendered = entry.original;
    detachStyle(entry, node);
    detachTitle(entry, node);
  }

  function processNode(node) {
    var value = node.nodeValue;
    var entry = nodeState.get(node);
    if (!value) {
      if (entry) {
        detachStyle(entry, node);
        detachTitle(entry, node);
        nodeState.delete(node);
      }
      return;
    }
    if (!entry && !hasMarker(value)) return;

    var source = value;
    if (entry && value === entry.rendered) {
      track(node);
      if (entry.generation === generation && (!config.showUsd || entry.styled === node.parentElement)) return;
      source = entry.original;
    }

    var parent = node.parentElement;
    if (!parent || isExcluded(parent) || (config.showOriginalUsd && isOriginalPrice(parent))) {
      if (entry) {
        restoreNode(node, entry);
        nodeState.delete(node);
      }
      return;
    }

    var converted = convert(source, closest(parent, INTEGER_SELECTOR));
    var usdForTitle = firstUsd;
    if (converted === null) {
      if (entry) {
        restoreNode(node, entry);
        nodeState.delete(node);
      }
      return;
    }

    if (!entry) {
      entry = { original: source, rendered: source, styled: null, title: null, generation: generation };
      nodeState.set(node, entry);
    }
    entry.original = source;
    entry.rendered = converted;
    entry.generation = generation;
    if (node.nodeValue !== converted) node.nodeValue = converted;
    track(node);
    if (config.showUsd) attachStyle(entry, node, parent);
    else detachStyle(entry, node);
    attachTitle(entry, node, parent, usdForTitle);
  }

  function clearQueue() {
    pending.clear();
    walker = null;
    walkerRoot = null;
    cancelScheduledFlush();
  }

  function cancelScheduledFlush() {
    if (hiddenTimerId !== null) {
      window.clearTimeout(hiddenTimerId);
      hiddenTimerId = null;
    }
    if (rafId !== null) {
      if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(rafId);
      else window.clearTimeout(rafId);
      rafId = null;
    }
  }

  function restoreAll() {
    forEachTracked(restoreNode);
    styled.forEach(function (nodes, el) { el.classList.remove(STYLE_CLASS); });
    styled.clear();
    clearTitles();
    var existing = document.getElementById(STYLE_ID);
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
  }

  /* Returns true when the queue is drained, false when the budget ran out. */
  function flush(maxMs) {
    if (!ready()) {
      clearQueue();
      return true;
    }
    var start = now();
    var steps = 0;
    while (true) {
      if (steps > 0 && now() - start >= maxMs) return false;
      steps++;
      if (walker) {
        if (walkerRoot.isConnected === false) {
          walker = null;
          continue;
        }
        if (walker.currentNode.isConnected === false) walker = document.createTreeWalker(walkerRoot, 4);
        var text = walker.nextNode();
        if (text) processNode(text);
        else walker = null;
        continue;
      }
      if (pending.size === 0) {
        walkerRoot = null;
        pruneDisconnected();
        return true;
      }
      var node = pending.values().next().value;
      pending.delete(node);
      if (node.isConnected === false) continue;
      if (node.nodeType === 3) {
        processNode(node);
      } else if (node.nodeType === 1 && (node === document.documentElement || !isExcluded(node))) {
        walkerRoot = node;
        walker = document.createTreeWalker(node, 4);
      }
    }
  }

  function isHidden() {
    return document.hidden === true || document.visibilityState === 'hidden';
  }

  function onVisibilityChange() {
    if (disposed || suspended) return;
    if (isHidden() ? rafId === null : hiddenTimerId === null) return;
    cancelScheduledFlush();
    if (pending.size || walker) schedule();
  }

  function schedule() {
    if (disposed || suspended || rafId !== null || hiddenTimerId !== null) return;
    var run = function () {
      rafId = null;
      hiddenTimerId = null;
      syncUsed = 0;
      syncStart = now();
      if (ownerOf() === FOREIGN_OWNER) {
        dispose();
        return;
      }
      if (!flush(FRAME_BUDGET_MS)) schedule();
    };
    if (isHidden()) {
      hiddenTimerId = window.setTimeout(run, 50);
      return;
    }
    rafId = typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(run)
      : window.setTimeout(run, 16);
  }

  /* Pre-paint micro budget: at most SYNC_BUDGET_MS per 16 ms window. */
  function flushSoon() {
    if (!ready()) return;
    var t0 = now();
    if (t0 - syncStart >= 16) {
      syncStart = t0;
      syncUsed = 0;
    }
    var remaining = SYNC_BUDGET_MS - syncUsed;
    if (remaining <= 0.2) {
      schedule();
      return;
    }
    var done = flush(remaining);
    syncUsed += now() - t0;
    if (!done) schedule();
  }

  function scanAll() {
    var root = document.documentElement;
    if (!root || !ready()) return;
    clearQueue();
    pending.add(root);
    flushSoon();
  }

  function applyConfig(next) {
    var previous = config;
    if (next.rate === previous.rate && next.enabled === previous.enabled &&
        next.showUsd === previous.showUsd && next.showOriginalUsd === previous.showOriginalUsd) {
      return;
    }
    config = next;
    generation++;
    if (!config.enabled || !(config.rate > 0)) {
      clearQueue();
      restoreAll();
      return;
    }
    syncStyleTag();
    if (!config.showUsd) {
      styled.forEach(function (nodes, el) { el.classList.remove(STYLE_CLASS); });
      styled.clear();
    }
    forEachTracked(function (node, entry) {
      if (!config.showUsd) entry.styled = null;
      processNode(node);
    });
    if (!styled.size) syncStyleTag();
    var wasReady = previous.enabled && previous.rate > 0;
    if (!wasReady || (previous.showOriginalUsd && !config.showOriginalUsd)) scanAll();
  }

  function pushConfig(input) {
    if (disposed) return;
    if (ownerOf() === FOREIGN_OWNER) {
      dispose();
      return;
    }
    var next = toConfig(input);
    if (!(next.rate > 0)) next.rate = config.rate;
    applyConfig(next);
    writeCache();
  }

  function onMutations(mutations) {
    if (disposed) return;
    if (ownerOf() === FOREIGN_OWNER) {
      dispose();
      return;
    }
    if (!ready()) return;
    var queued = false;
    var full = document.documentElement;
    for (var i = 0; i < mutations.length; i++) {
      var mutation = mutations[i];
      if (mutation.type === 'characterData') {
        var target = mutation.target;
        if (target.nodeType !== 3) continue;
        var entry = nodeState.get(target);
        var value = target.nodeValue || '';
        if (entry ? value === entry.rendered : !hasMarker(value)) continue;
        if (!pending.has(full)) pending.add(target);
        queued = true;
      } else if (mutation.type === 'childList') {
        if (mutation.removedNodes.length && (styled.size || titled.size || tracked.size > 256)) queued = true;
        for (var j = 0; j < mutation.addedNodes.length; j++) {
          var node = mutation.addedNodes[j];
          if (node.nodeType === 3) {
            if (!hasMarker(node.nodeValue || '') && !nodeState.has(node)) continue;
          } else if (node.nodeType !== 1 || isExcluded(node)) {
            continue;
          }
          if (!pending.has(full)) pending.add(node);
          queued = true;
        }
      }
    }
    if (queued) flushSoon();
  }

  function observe() {
    var root = document.documentElement;
    if (!root || observer || typeof window.MutationObserver !== 'function') return;
    observer = new window.MutationObserver(onMutations);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-steam-try-owner']
    });
  }

  function disconnect() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (bootObserver) {
      bootObserver.disconnect();
      bootObserver = null;
    }
  }

  /* New-document scripts can run before <html> exists. */
  function boot() {
    if (disposed) return;
    var root = document.documentElement;
    if (!root) {
      if (!bootObserver && typeof window.MutationObserver === 'function') {
        bootObserver = new window.MutationObserver(function () {
          if (document.documentElement) boot();
        });
        bootObserver.observe(document, { childList: true });
      }
      return;
    }
    if (bootObserver) {
      bootObserver.disconnect();
      bootObserver = null;
    }
    if (ownerOf() === FOREIGN_OWNER) {
      dispose();
      return;
    }
    root.dataset.steamTryOwner = OWNER;
    syncStyleTag();
    observe();
    writeCache();
    scanAll();
  }

  function onPageHide() {
    suspended = true;
    disconnect();
    clearQueue();
  }

  function onPageShow(event) {
    if (disposed || !event || !event.persisted) return;
    suspended = false;
    if (ownerOf() === FOREIGN_OWNER) {
      dispose();
      return;
    }
    var cached = readCache();
    if (cached) {
      applyConfig({
        rate: cached.rate,
        enabled: cached.enabled !== false,
        showUsd: cached.show_usd === true,
        showOriginalUsd: cached.show_original_usd === true
      });
    }
    boot();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    disconnect();
    clearQueue();
    restoreAll();
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    }
    var root = document.documentElement;
    if (root && root.dataset && root.dataset.steamTryOwner === OWNER) delete root.dataset.steamTryOwner;
    if (window.__STEAM_TRY_BRIDGE__ === bridge) delete window.__STEAM_TRY_BRIDGE__;
  }

  var bridge = { pushConfig: pushConfig, dispose: dispose };
  window.__STEAM_TRY_BRIDGE__ = bridge;
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
  }
  boot();
}`;

/** Self-contained new-document script; only validated primitives are embedded. */
export function buildInjectedScript(config: BridgeConfig): string {
  return `;(${PAGE_SCRIPT})(${JSON.stringify(sanitizeBridgeConfig(config))});`;
}

/** For already-loaded documents: updates the page bridge, installing it if missing. */
export function buildRuntimeSyncExpression(config: BridgeConfig): string {
  return buildInjectedScript(config);
}

function buildPushExpression(config: BridgeConfig): string {
  return `window.__STEAM_TRY_BRIDGE__?.pushConfig(${JSON.stringify(config)})`;
}

const DISPOSE_EXPRESSION = 'window.__STEAM_TRY_BRIDGE__?.dispose()';

function stripFragment(url: string): string {
  const index = url.indexOf('#');
  return index === -1 ? url : url.slice(0, index);
}

function isSameConfig(a: BridgeConfig, b: BridgeConfig): boolean {
  return (
    a.rate === b.rate &&
    a.enabled === b.enabled &&
    a.showUsd === b.showUsd &&
    a.showOriginalUsd === b.showOriginalUsd
  );
}

export function createWebkitBridge(deps: WebkitBridgeDeps = {}): WebkitBridge {
  const host: any = deps.host ?? (typeof window !== 'undefined' ? window : globalThis);
  const attachedTargets = new Map<string, AttachedTarget>();
  const knownTargets = new Map<string, WebkitTargetInfo>();
  const attaching = new Map<string, Promise<void>>();
  /** targetId -> URL that failed to attach; prevents attach/detach event loops. */
  const failedUrls = new Map<string, string>();
  const unsubscribers: Array<() => void> = [];

  let config = sanitizeBridgeConfig({ enabled: true, ...deps.initialConfig });
  let cdp: CdpClient | null = deps.cdp ?? null;
  let disposed = false;
  let startPromise: Promise<void> | null = null;
  let cleanupPromise: Promise<void> | null = null;

  const send = (method: string, params?: unknown, sessionId?: string): Promise<any> => {
    if (!cdp) {
      return Promise.resolve(undefined);
    }
    try {
      return Promise.resolve(cdp.send(method, params, sessionId));
    } catch (error) {
      return Promise.reject(error);
    }
  };

  const ignore = (): void => {};

  const evaluate = (expression: string, sessionId: string): Promise<void> =>
    send('Runtime.evaluate', { expression, silent: true }, sessionId).then(ignore, ignore);

  const removeScript = (identifier: string, sessionId: string): Promise<void> =>
    send('Page.removeScriptToEvaluateOnNewDocument', { identifier }, sessionId).then(
      ignore,
      ignore,
    );

  const detachSession = (sessionId: string): Promise<void> =>
    send('Target.detachFromTarget', { sessionId }).then(ignore, ignore);

  const isWanted = (targetId: string): boolean =>
    !disposed && isAllowedWebkitTarget(knownTargets.get(targetId));

  const refreshScript = (entry: AttachedTarget): Promise<void> => {
    entry.queue = entry.queue
      .then(async () => {
        if (attachedTargets.get(entry.targetId) !== entry || isSameConfig(entry.config, config)) {
          return;
        }
        const used = config;
        // Sent back to back so a navigation cannot slip in between.
        const removed = removeScript(entry.identifier, entry.sessionId);
        const added = send(
          'Page.addScriptToEvaluateOnNewDocument',
          { source: buildInjectedScript(used) },
          entry.sessionId,
        );
        await removed;
        entry.identifier = (await added)?.identifier ?? entry.identifier;
        entry.config = used;
      })
      .catch(ignore);
    return entry.queue;
  };

  const runAttach = async (targetId: string): Promise<void> => {
    let sessionId = '';
    let identifier = '';
    try {
      sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
      if (!isWanted(targetId)) {
        await detachSession(sessionId);
        return;
      }
      await send('Page.enable', {}, sessionId);
      if (!isWanted(targetId)) {
        await detachSession(sessionId);
        return;
      }
      const used = config;
      identifier = (
        await send(
          'Page.addScriptToEvaluateOnNewDocument',
          { source: buildInjectedScript(used) },
          sessionId,
        )
      ).identifier;
      if (!isWanted(targetId)) {
        void removeScript(identifier, sessionId);
        await detachSession(sessionId);
        return;
      }
      const entry: AttachedTarget = {
        targetId,
        sessionId,
        identifier,
        url: knownTargets.get(targetId)!.url,
        config: used,
        queue: Promise.resolve(),
      };
      attachedTargets.set(targetId, entry);
      failedUrls.delete(targetId);
      await send(
        'Runtime.evaluate',
        { expression: buildRuntimeSyncExpression(config), silent: true },
        sessionId,
      );
      await refreshScript(entry);
    } catch {
      // A failed evaluate on a registered session is harmless (mid-navigation).
      if (!attachedTargets.has(targetId)) {
        const url = knownTargets.get(targetId)?.url;
        if (url !== undefined) {
          failedUrls.set(targetId, url);
        }
        if (sessionId) {
          await detachSession(sessionId);
        }
      }
    }
  };

  const attach = (targetId: string): Promise<void> => {
    const pending = attaching.get(targetId);
    if (pending) {
      return pending;
    }
    if (
      !isWanted(targetId) ||
      attachedTargets.has(targetId) ||
      failedUrls.get(targetId) === knownTargets.get(targetId)!.url
    ) {
      return Promise.resolve();
    }
    const run = runAttach(targetId).finally(() => attaching.delete(targetId));
    attaching.set(targetId, run.then(ignore));
    return run;
  };

  const revoke = (targetId: string): void => {
    const entry = attachedTargets.get(targetId);
    if (!entry) {
      return;
    }
    attachedTargets.delete(targetId);
    void removeScript(entry.identifier, entry.sessionId);
    void detachSession(entry.sessionId);
  };

  const handleTargetInfo = (info: WebkitTargetInfo | undefined): void => {
    if (disposed || !info?.targetId) {
      return;
    }
    knownTargets.set(info.targetId, info);
    if (!isAllowedWebkitTarget(info)) {
      revoke(info.targetId);
      return;
    }
    const entry = attachedTargets.get(info.targetId);
    if (!entry) {
      void attach(info.targetId);
    } else if (entry.url !== info.url) {
      // Navigation / bfcache restore: make sure the new document is current.
      // Identical URLs and fragment-only changes keep the same document, so the
      // page bridge is already current and no extra Runtime.evaluate is sent.
      const needsSync = stripFragment(entry.url) !== stripFragment(info.url);
      entry.url = info.url;
      if (needsSync) {
        void evaluate(buildRuntimeSyncExpression(config), entry.sessionId);
      }
    }
  };

  const updateState: WebkitBridge['updateState'] = (state) => {
    if (disposed || !state || typeof state !== 'object') {
      return Promise.resolve();
    }
    const next = sanitizeBridgeConfig({
      rate: state.rate,
      enabled: state.enabled !== false,
      showUsd: state.show_usd === true,
      showOriginalUsd: state.show_original_usd === true,
    });
    if (next.rate <= 0) {
      next.rate = config.rate;
    }
    if (isSameConfig(next, config)) {
      return Promise.resolve();
    }
    config = next;

    const tasks: Array<Promise<void>> = [];
    for (const entry of attachedTargets.values()) {
      tasks.push(evaluate(buildPushExpression(config), entry.sessionId), refreshScript(entry));
    }
    return Promise.all(tasks).then(ignore);
  };

  const onUnload = (): void => {
    void cleanup();
  };

  const cleanup = (): Promise<void> => {
    if (cleanupPromise) {
      return cleanupPromise;
    }
    disposed = true;

    for (const unsubscribe of unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        /* ignore */
      }
    }
    try {
      host.removeEventListener?.('beforeunload', onUnload);
      if (host.__STEAM_TRY_BRIDGE_CLEANUP__ === cleanup) {
        delete host.__STEAM_TRY_BRIDGE_CLEANUP__;
      }
    } catch {
      /* ignore */
    }

    const tasks = Array.from(attachedTargets.values(), async (entry) => {
      await evaluate(DISPOSE_EXPRESSION, entry.sessionId);
      await removeScript(entry.identifier, entry.sessionId);
      await detachSession(entry.sessionId);
    });
    attachedTargets.clear();
    knownTargets.clear();
    failedUrls.clear();
    cleanupPromise = Promise.all(tasks).then(ignore);
    return cleanupPromise;
  };

  const run = async (): Promise<void> => {
    try {
      const result = await send('Target.getTargets');
      if (disposed) {
        return;
      }
      const tasks: Array<Promise<void>> = [];
      for (const info of (result?.targetInfos ?? []) as WebkitTargetInfo[]) {
        // An event received meanwhile is newer than this snapshot.
        if (!knownTargets.has(info.targetId)) {
          knownTargets.set(info.targetId, info);
        }
        tasks.push(attach(info.targetId));
      }
      await Promise.all(tasks);
    } catch {
      /* CDP unavailable; target events may still arrive */
    }
  };

  const start = (): Promise<void> => {
    if (disposed) {
      return Promise.resolve();
    }
    if (startPromise) {
      return startPromise;
    }

    // Singleton hook: tear down any previous instance (plugin hot reload).
    try {
      void host.__STEAM_TRY_BRIDGE_CLEANUP__?.();
      host.__STEAM_TRY_BRIDGE_CLEANUP__ = cleanup;
      host.addEventListener?.('beforeunload', onUnload);
    } catch {
      /* ignore */
    }

    try {
      if (!cdp) {
        cdp = (host.__STEAM_TRY_CDP_INSTANCE__ ??= new MillenniumChromeDevToolsProtocol(
          PLUGIN_ID,
        )) as unknown as CdpClient;
      }
      const client = cdp;

      unsubscribers.push(
        client.on('Target.targetCreated', (params: any) => handleTargetInfo(params?.targetInfo)),
        client.on('Target.targetInfoChanged', (params: any) =>
          handleTargetInfo(params?.targetInfo),
        ),
        client.on('Target.targetDestroyed', (params: any) => {
          const targetId = params?.targetId as string;
          knownTargets.delete(targetId);
          failedUrls.delete(targetId);
          attachedTargets.delete(targetId);
        }),
        client.on('Target.detachedFromTarget', (params: any) => {
          for (const [targetId, entry] of attachedTargets) {
            if (entry.sessionId === params?.sessionId) {
              attachedTargets.delete(targetId);
            }
          }
        }),
      );
    } catch {
      return Promise.resolve();
    }

    startPromise = run();
    return startPromise;
  };

  return { start, updateState, cleanup, attachedTargets };
}
