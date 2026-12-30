export interface ExchangeRateState {
  rate: number;
  updated_at: number;
  source: string;
  refreshing: boolean;
  error: string;
  rev: number;
  enabled: boolean;
  show_usd: boolean;
  show_original_usd: boolean;
  convert_client_ui?: boolean;
}

export interface ConvertOptions {
  showUsd: boolean;
  allowIntegerPrices?: boolean;
}

export interface EngineConfig {
  rate: number;
  enabled: boolean;
  showUsd: boolean;
  showOriginalUsd: boolean;
}

export interface TrackedTextEntry {
  original: string;
  lastRendered: string;
  styledElement: Element | null;
  /** Element whose hover `title` we own for this node (never a pre-existing title). */
  titleElement?: Element | null;
}

export interface ConvertedUsdText {
  text: string;
  /** First USD amount converted inside `text`, used for the hover tooltip. */
  firstUsd: number;
}

export interface SteamTryDomEngineOptions {
  doc?: Document;
  document?: Document;
  root?: Node;
  targetWindow?: Window;
  frameBudgetMs?: number;
  syncBudgetMs?: number;
  extraExcludedSelector?: string;
  excludeElement?: (el: Element) => boolean;
  allowTextNode?: (textNode: Text, parentElement: Element) => boolean;
  config?: Partial<EngineConfig>;
}

interface WeakRefLike<T extends object> {
  deref(): T | undefined;
}

interface WeakRefCtor {
  new <T extends object>(target: T): WeakRefLike<T>;
}

const NativeWeakRef: WeakRefCtor | undefined =
  typeof (globalThis as { WeakRef?: WeakRefCtor }).WeakRef === 'function'
    ? (globalThis as { WeakRef?: WeakRefCtor }).WeakRef
    : undefined;

export const STYLE_ELEMENT_ID = 'millennium-steam-try-style';
export const STEAM_TRY_CLASS = 'steam-try';
export const DEFAULT_FRAME_BUDGET_MS = 4;
export const DEFAULT_SYNC_BUDGET_MS = 3;

const STYLE_CSS_TEXT = `.${STEAM_TRY_CLASS} { font-size: 0.8em !important; }`;

const EXCLUDED_TAGS: ReadonlySet<string> = new Set([
  'INPUT',
  'TEXTAREA',
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'CODE',
  'PRE',
  'SVG',
  'MATH',
  'OPTION',
  'TITLE',
]);

export const EXCLUDED_ANCESTOR_SELECTOR = [
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '.account_name',
  '.persona_name',
  '.commentthread_comment_text',
  '.review_box .content',
  '.forum_op',
  '.bb_code',
].join(', ');

export const ORIGINAL_PRICE_SELECTOR = [
  '.discount_original_price',
  '[class*="StoreOriginalPrice"]',
  '[class*="OriginalPrice"]',
  's',
  'strike',
  'del',
].join(', ');

export const INTEGER_PRICE_CONTAINER_SELECTOR = [
  '.jqplot-xaxis-tick',
  '.jqplot-yaxis-tick',
  '.price',
  '.discount_final_price',
  '.discount_original_price',
  '.game_purchase_price',
  '.sale_price',
  '.normal_price',
  '[class*="Price"]',
  '[class*="GiftCard"]',
  '#header_wallet_balance',
].join(', ');

const PURE_PRICE_RE =
  /^\s*[-+(]?\s*(?:(?:US)?\$\s*\d[\d,]*(?:\.\d{2})?(?:\s*USD)?|USD[ \t\u00a0\u202f\u2009]+(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?)\s*[)]?\s*$/;

const FOREIGN_CURRENCY_PREFIX_RE =
  /\b(?:CAD|AUD|NZD|HKD|SGD|TWD|MXN|CLP|COP|ARS|UYU|BRL|BZD|FJD|JMD|TTD|XCD)[ \t\u00a0\u202f\u2009]+$/i;

const FOREIGN_CURRENCY_SUFFIX_RE =
  /^[ \t\u00a0\u202f\u2009]*(?:CAD|AUD|NZD|HKD|SGD|TWD|MXN|CLP|COP|ARS|UYU|BRL|BZD|FJD|JMD|TTD|XCD)\b/i;

/**
 * Matches USD amounts such as:
 *   $19.99, $0.03, $19.99 USD, $ 19.99, US$19.99, US$ 19.99,
 *   $1,234.56, $1,234.56 USD, $10 USD, $10 (gated by allowIntegerPrices)
 *
 * Rejects foreign prefixes (CA$, A$, NZ$, R$, MX$, U$S, etc.) via lookbehind
 * ensuring no ASCII letter or `$` immediately precedes `$` (except standalone `US$`),
 * and rejects malformed decimals/trailing identifiers (e.g. $10.5, $10.999, $10M).
 */
const USD_PRICE_RE =
  /(?<![A-Za-z$])(?:US)?\$[ \t\u00a0\u202f\u2009]*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{2})?(?:([ \t\u00a0\u202f\u2009]*USD\b)|(?!(?:\.\d|\d|,\d|[A-Za-z])))|(?<![A-Za-z$])USD[ \t\u00a0\u202f\u2009]+(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?(?![\d.,A-Za-z])/g;

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export function hasPriceMarker(text: string): boolean {
  return text.includes('$') || text.includes('USD');
}

export function isPurePriceExpression(text: string): boolean {
  return PURE_PRICE_RE.test(text);
}

export function formatConvertedPrice(
  usdPrice: number,
  rate: number,
  showUsd: boolean,
): string {
  const tryPrice = usdPrice * rate;
  if (showUsd) {
    return `${usdPrice.toFixed(2)}$ (${tryPrice.toFixed(2)} TL)`;
  }
  return `${tryPrice.toFixed(2)} TL`;
}

/** Hover tooltip with the original USD amount and the rate, e.g. `$29.99 (1$ = 51.58 TL)`. */
export function formatOriginalTitle(usdPrice: number, rate: number): string {
  return `$${usdPrice.toFixed(2)} (1$ = ${rate.toFixed(2)} TL)`;
}

/**
 * Pure USD-to-TRY text converter.
 * Returns the converted string when at least one valid USD price was replaced,
 * or `null` if nothing changed.
 */
export function convertUsdText(
  text: string,
  rate: number,
  options: ConvertOptions,
): string | null {
  return convertUsdTextDetailed(text, rate, options)?.text ?? null;
}

/** Same as `convertUsdText`, additionally reporting the first converted USD amount. */
export function convertUsdTextDetailed(
  text: string,
  rate: number,
  options: ConvertOptions,
): ConvertedUsdText | null {
  if (!text || !hasPriceMarker(text) || !Number.isFinite(rate) || rate <= 0) {
    return null;
  }
  let firstUsd = -1;

  const allowInteger =
    Boolean(options.allowIntegerPrices) || isPurePriceExpression(text);
  const showUsd = Boolean(options.showUsd);

  let changed = false;
  USD_PRICE_RE.lastIndex = 0;

  const result = text.replace(
    USD_PRICE_RE,
    (
      match: string,
      intPart: string | undefined,
      decPart: string | undefined,
      usdSuffix: string | undefined,
      prefixInt: string | undefined,
      prefixCents: string | undefined,
      offset: number,
      fullText: string,
    ): string => {
      if (prefixInt !== undefined) {
        intPart = prefixInt;
        decPart = prefixCents ? '.' + prefixCents : undefined;
      }
      if (intPart === undefined) return match;
      const hasDecimal = Boolean(decPart);
      const hasUsdSuffix = Boolean(usdSuffix);

      if (!hasDecimal && !hasUsdSuffix && !allowInteger) {
        return match;
      }

      if (FOREIGN_CURRENCY_PREFIX_RE.test(fullText.slice(0, offset)) ||
          FOREIGN_CURRENCY_SUFFIX_RE.test(fullText.slice(offset + match.length))) {
        return match;
      }

      const numericRaw = `${intPart.replace(/,/g, '')}${decPart ?? ''}`;
      const usdPrice = Number.parseFloat(numericRaw);
      if (!Number.isFinite(usdPrice)) {
        return match;
      }

      changed = true;
      if (firstUsd < 0) {
        firstUsd = usdPrice;
      }
      return formatConvertedPrice(usdPrice, rate, showUsd);
    },
  );

  if (!changed || result === text) {
    return null;
  }

  return { text: result, firstUsd };
}

export function isExcludedElement(el: Element | null): boolean {
  if (!el) {
    return true;
  }

  let current: Element | null = el;
  while (current) {
    const tag = current.tagName;
    if (tag && EXCLUDED_TAGS.has(tag.toUpperCase())) {
      return true;
    }

    if (typeof current.getAttribute === 'function') {
      const ce = current.getAttribute('contenteditable');
      if (ce === 'true' || ce === '') {
        return true;
      }
    }

    current = current.parentElement;
  }

  if (typeof el.closest === 'function') {
    try {
      if (el.closest(EXCLUDED_ANCESTOR_SELECTOR) !== null) {
        return true;
      }
    } catch {
      // Ignore selector engine errors in minimal DOM shims.
    }
  }

  return false;
}

export function isOriginalPriceNode(
  el: Element | null,
  win?: Window | typeof globalThis,
): boolean {
  if (!el) return false;
  try {
    if (el.closest?.(ORIGINAL_PRICE_SELECTOR)) return true;
  } catch {
    // Fall through when the selector engine is unavailable.
  }

  // Static selectors missed: only fall back to layout-forcing getComputedStyle
  // for small price-sized elements (never body-sized containers).
  const view = win ?? el.ownerDocument?.defaultView ?? globalThis;
  if (typeof view.getComputedStyle !== 'function') return false;
  let cur: Element | null = el;
  for (let depth = 0; cur && depth <= 2; depth++, cur = cur.parentElement) {
    const text = cur.textContent ?? '';
    if (text.length > MAX_STYLE_PROBE_TEXT_LENGTH) break;
    USD_PRICE_RE.lastIndex = 0;
    if (USD_PRICE_RE.test(text) && USD_PRICE_RE.test(text)) break;
    try {
      if (view.getComputedStyle(cur).textDecorationLine?.includes('line-through')) {
        return true;
      }
      for (const selector of ['::before', '::after']) {
        const pseudo = view.getComputedStyle(cur, selector);
        if ((pseudo.content === '""' || pseudo.content === "''") && pseudo.position === 'absolute') {
          const height = parseFloat(pseudo.height);
          if (parseFloat(pseudo.borderBottomWidth) > 0 || parseFloat(pseudo.borderTopWidth) > 0 ||
              (height > 0 && height <= 4)) {
            return true;
          }
        }
      }
    } catch {
      // Some DOM implementations cannot inspect pseudo-elements.
    }
  }
  return false;
}

export function isIntegerPriceContainer(el: Element | null): boolean {
  if (!el || typeof el.closest !== 'function') {
    return false;
  }
  try {
    return el.closest(INTEGER_PRICE_CONTAINER_SELECTOR) !== null;
  } catch {
    return false;
  }
}

const MAX_STYLE_PROBE_TEXT_LENGTH = 200;

const NODE_TYPE_ELEMENT = 1;
const NODE_TYPE_TEXT = 3;
const NODE_TYPE_DOCUMENT = 9;
const NODE_TYPE_FRAGMENT = 11;
const SHOW_TEXT_FILTER = 4;

/**
 * Zero-FPS-drop, frame-budgeted DOM conversion engine.
 * - Cross-realm safe: drives rAF, cancelAnimationFrame, and MutationObserver from `targetWindow`.
 * - Mutates ONLY leaf `Text` nodes (`nodeValue`), preserving React trees & icons.
 * - Never runs `document.querySelectorAll` on mutations.
 * - Caps each animation frame slice at `frameBudgetMs` (default 4 ms).
 */
export class SteamTryDomEngine {
  private readonly doc: Document;
  private readonly win: Window | typeof globalThis;
  private readonly root: Node;
  private readonly frameBudgetMs: number;
  private readonly syncBudgetMs: number;
  private readonly extraExcludedSelector: string | null;
  private readonly excludeElementHook: ((el: Element) => boolean) | null;
  private readonly allowTextNodeHook:
    | ((textNode: Text, parentElement: Element) => boolean)
    | null;

  private config: EngineConfig;
  private observer: MutationObserver | null = null;
  private rafId: number | null = null;
  private hiddenTimerId: number | null = null;
  private syncResetRafId: number | null = null;
  private syncBudgetUsedMs = 0;
  private syncBudgetWindowStartMs = 0;
  private syncResetScheduled = false;
  private activeWalker: TreeWalker | null = null;
  private readonly pendingNodes = new Set<Node>();

  private readonly nodeState = new WeakMap<Text, TrackedTextEntry>();
  private readonly trackedSet = new WeakSet<Text>();
  private readonly trackedRefs: Set<WeakRefLike<Text>> | null;
  private readonly trackedFallback: Set<Text> | null;
  private readonly styledElementCounts = new Map<Element, Set<Text>>();
  /** Elements whose hover `title` was added by us (never pre-existing titles). */
  private readonly ownedTitles = new Map<Element, { value: string; nodes: Set<Text> }>();

  private isApplying = false;
  private started = false;
  private disposed = false;
  private pruneThreshold = 512;

  constructor(options: SteamTryDomEngineOptions = {}) {
    const resolvedDoc =
      options.doc ??
      options.document ??
      options.targetWindow?.document ??
      (typeof document !== 'undefined' ? document : undefined);
    if (!resolvedDoc) {
      throw new Error('SteamTryDomEngine requires a Document instance.');
    }

    this.doc = resolvedDoc;
    this.win = options.targetWindow ?? this.doc.defaultView ?? globalThis;
    this.root = options.root ?? resolvedDoc.body ?? resolvedDoc.documentElement;
    this.frameBudgetMs = options.frameBudgetMs ?? DEFAULT_FRAME_BUDGET_MS;
    const requestedSyncBudget = options.syncBudgetMs ?? DEFAULT_SYNC_BUDGET_MS;
    this.syncBudgetMs = Math.max(0, Math.min(requestedSyncBudget, this.frameBudgetMs));

    const trimmedExtraSelector = options.extraExcludedSelector?.trim();
    this.extraExcludedSelector = trimmedExtraSelector ? trimmedExtraSelector : null;
    this.excludeElementHook =
      typeof options.excludeElement === 'function' ? options.excludeElement : null;
    this.allowTextNodeHook =
      typeof options.allowTextNode === 'function' ? options.allowTextNode : null;

    this.config = {
      rate: options.config?.rate ?? 0,
      enabled: options.config?.enabled ?? true,
      showUsd: options.config?.showUsd ?? false,
      showOriginalUsd: options.config?.showOriginalUsd ?? false,
    };

    if (NativeWeakRef) {
      this.trackedRefs = new Set<WeakRefLike<Text>>();
      this.trackedFallback = null;
    } else {
      this.trackedRefs = null;
      this.trackedFallback = new Set<Text>();
    }
  }

  public getConfig(): Readonly<EngineConfig> {
    return { ...this.config };
  }

  public getPendingCount(): number {
    return this.pendingNodes.size + (this.activeWalker ? 1 : 0);
  }

  public getTrackedCount(): number {
    return this.trackedRefs ? this.trackedRefs.size : (this.trackedFallback?.size ?? 0);
  }

  public start(): void {
    if (this.disposed || this.started) {
      return;
    }
    this.started = true;
    this.doc.addEventListener('visibilitychange', this.onVisibilityChange);

    this.syncStyleTag();
    this.attachObserver();

    if (this.isReadyToConvert()) {
      this.enqueueNode(this.root);
      this.flushWithinSyncBudget();
    }
  }

  public updateConfig(partial: Partial<EngineConfig>): void {
    if (this.disposed) {
      return;
    }

    const prev = this.config;
    const next: EngineConfig = {
      rate: partial.rate !== undefined ? partial.rate : prev.rate,
      enabled: partial.enabled !== undefined ? partial.enabled : prev.enabled,
      showUsd: partial.showUsd !== undefined ? partial.showUsd : prev.showUsd,
      showOriginalUsd:
        partial.showOriginalUsd !== undefined
          ? partial.showOriginalUsd
          : prev.showOriginalUsd,
    };

    const changed =
      next.rate !== prev.rate ||
      next.enabled !== prev.enabled ||
      next.showUsd !== prev.showUsd ||
      next.showOriginalUsd !== prev.showOriginalUsd;

    if (!changed) {
      return;
    }

    this.config = next;

    if (!next.enabled) {
      this.clearPendingQueue();
      this.restoreAll();
      return;
    }

    this.syncStyleTag();

    if (!Number.isFinite(next.rate) || next.rate <= 0) {
      this.clearPendingQueue();
      this.restoreAll();
      return;
    }

    this.reapplyAll();

    const wasReady =
      prev.enabled && Number.isFinite(prev.rate) && prev.rate > 0;
    const needsFullScan =
      !wasReady ||
      (prev.showOriginalUsd && !next.showOriginalUsd);

    if (this.started && needsFullScan) {
      this.enqueueNode(this.root);
      this.flushWithinSyncBudget();
    }
  }

  /**
   * Processes queued nodes within `maxMs` milliseconds.
   * Returns `true` when the queue is fully drained, `false` if budget was reached.
   */
  public flushBudget(maxMs: number = this.frameBudgetMs): boolean {
    if (this.disposed || !this.isReadyToConvert()) {
      this.clearPendingQueue();
      return true;
    }

    const start = nowMs();
    let steps = 0;

    while (true) {
      if (steps > 0 && (maxMs <= 0 || (steps & 15) === 0) && nowMs() - start >= maxMs) {
        return false;
      }

      if (this.activeWalker) {
        const walkerRoot = this.activeWalker.root;
        if (!this.isNodeConnected(walkerRoot)) {
          this.activeWalker = null;
          steps++;
          continue;
        }
        if (!this.isNodeConnected(this.activeWalker.currentNode)) {
          const ownerDoc =
            walkerRoot.nodeType === NODE_TYPE_DOCUMENT
              ? (walkerRoot as Document)
              : walkerRoot.ownerDocument || this.doc;
          this.activeWalker = ownerDoc.createTreeWalker(walkerRoot, SHOW_TEXT_FILTER);
        }
        const nextText = this.activeWalker.nextNode() as Text | null;
        steps++;
        if (nextText) {
          this.processTextNode(nextText);
          continue;
        }
        this.activeWalker = null;
      }

      if (this.pendingNodes.size === 0) {
        this.pruneDisconnectedStyledElements();
        this.maybePruneTracked();
        return true;
      }

      if (steps > 0 && nowMs() - start >= maxMs) {
        return false;
      }

      const first = this.pendingNodes.values().next();
      const node = first.value as Node;
      this.pendingNodes.delete(node);
      steps++;

      if (!this.isNodeConnected(node)) {
        continue;
      }

      if (node.nodeType === NODE_TYPE_TEXT) {
        this.processTextNode(node as Text);
      } else if (
        node.nodeType === NODE_TYPE_ELEMENT ||
        node.nodeType === NODE_TYPE_DOCUMENT ||
        node.nodeType === NODE_TYPE_FRAGMENT
      ) {
        if (
          node.nodeType === NODE_TYPE_ELEMENT &&
          this.isElementExcluded(node as Element)
        ) {
          continue;
        }
        const ownerDoc =
          node.nodeType === NODE_TYPE_DOCUMENT
            ? (node as Document)
            : node.ownerDocument || this.doc;
        this.activeWalker = ownerDoc.createTreeWalker(node, SHOW_TEXT_FILTER);
      }
    }
  }

  public flushSync(): void {
    this.cancelScheduledFlush();
    while (!this.flushBudget(Number.POSITIVE_INFINITY)) {
      // Drain completely.
    }
  }

  public restoreAll(): void {
    this.isApplying = true;
    try {
      this.forEachLiveTrackedNode((textNode, entry) => {
        this.restoreTextNode(textNode, entry);
      });

      this.pruneDisconnectedStyledElements();
      this.clearAllStyles();
      this.clearAllTitles();
    } finally {
      this.isApplying = false;
    }
  }

  public reapplyAll(): void {
    if (!this.isReadyToConvert()) {
      this.restoreAll();
      return;
    }

    this.syncStyleTag();

    if (!this.config.showUsd) {
      this.clearAllStyles();
    }

    this.isApplying = true;
    try {
      this.forEachLiveTrackedNode((textNode, entry) => {
        const currentValue = textNode.nodeValue ?? '';
        if (currentValue !== entry.lastRendered) {
          entry.original = currentValue;
        }

        const parent = textNode.parentElement;
        if (
          !parent ||
          this.isElementExcluded(parent) ||
          !this.isTextNodeAllowed(textNode, parent) ||
          (this.config.showOriginalUsd && isOriginalPriceNode(parent, this.win))
        ) {
          this.restoreTextNode(textNode, entry);
          this.nodeState.delete(textNode);
          return;
        }

        const allowIntegerPrices = isIntegerPriceContainer(parent);
        const detailed = convertUsdTextDetailed(entry.original, this.config.rate, {
          showUsd: this.config.showUsd,
          allowIntegerPrices,
        });

        if (detailed === null) {
          this.restoreTextNode(textNode, entry);
          this.nodeState.delete(textNode);
          return;
        }
        const converted = detailed.text;
        this.attachTitle(parent, textNode, entry, detailed.firstUsd);

        if (textNode.nodeValue !== converted) {
          textNode.nodeValue = converted;
        }
        entry.lastRendered = converted;

        if (this.config.showUsd) {
          if (entry.styledElement && entry.styledElement !== parent) {
            this.detachStyledElement(entry.styledElement, textNode);
          }
          this.attachStyledElement(parent, textNode);
          entry.styledElement = parent;
        } else if (entry.styledElement) {
          this.detachStyledElement(entry.styledElement, textNode);
          entry.styledElement = null;
        }
      });

      this.pruneDisconnectedStyledElements();
    } finally {
      this.isApplying = false;
    }
  }

  public resume(): void {
    if (!this.disposed) return;
    this.disposed = false;
    this.start();
  }

  public dispose(preserveRendered = false): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.started = false;
    this.doc.removeEventListener('visibilitychange', this.onVisibilityChange);

    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }

    this.cancelSyncBudgetReset();
    this.syncBudgetUsedMs = 0;
    this.syncBudgetWindowStartMs = 0;

    this.clearPendingQueue();
    if (preserveRendered) return;
    this.restoreAll();

    this.trackedRefs?.clear();
    this.trackedFallback?.clear();
  }

  private getRequestFrameBinding():
    | { host: Window | typeof globalThis; fn: (callback: FrameRequestCallback) => number }
    | null {
    const winRaf = (
      this.win as { requestAnimationFrame?: (callback: FrameRequestCallback) => number }
    ).requestAnimationFrame;
    if (typeof winRaf === 'function') {
      return { host: this.win, fn: winRaf };
    }
    const globalRaf = (
      globalThis as { requestAnimationFrame?: (callback: FrameRequestCallback) => number }
    ).requestAnimationFrame;
    if (typeof globalRaf === 'function') {
      return { host: globalThis, fn: globalRaf };
    }
    return null;
  }

  private cancelFrame(id: number): void {
    const winCancel = (this.win as { cancelAnimationFrame?: (handle: number) => void })
      .cancelAnimationFrame;
    if (typeof winCancel === 'function') {
      winCancel.call(this.win, id);
      return;
    }
    const globalCancel = (
      globalThis as { cancelAnimationFrame?: (handle: number) => void }
    ).cancelAnimationFrame;
    if (typeof globalCancel === 'function') {
      globalCancel.call(globalThis, id);
    }
  }

  private isElementExcluded(el: Element | null): boolean {
    if (isExcludedElement(el)) {
      return true;
    }
    if (!el) {
      return true;
    }

    if (this.extraExcludedSelector && typeof el.closest === 'function') {
      try {
        if (el.closest(this.extraExcludedSelector) !== null) {
          return true;
        }
      } catch {
        // Ignore selector engine errors in minimal DOM shims.
      }
    }

    if (this.excludeElementHook) {
      let current: Element | null = el;
      while (current) {
        try {
          if (this.excludeElementHook(current)) {
            return true;
          }
        } catch {
          return true;
        }
        current = current.parentElement;
      }
    }

    return false;
  }

  private isTextNodeAllowed(textNode: Text, parentElement: Element): boolean {
    if (!this.allowTextNodeHook) {
      return true;
    }
    try {
      return Boolean(this.allowTextNodeHook(textNode, parentElement));
    } catch {
      return false;
    }
  }

  private isReadyToConvert(): boolean {
    return (
      this.config.enabled &&
      Number.isFinite(this.config.rate) &&
      this.config.rate > 0
    );
  }

  private isNodeConnected(node: Node): boolean {
    if (typeof node.isConnected === 'boolean') {
      return node.isConnected;
    }
    return this.doc.contains ? this.doc.contains(node) : true;
  }

  private attachObserver(): void {
    if (this.observer) {
      return;
    }

    const MutationObserverCtor =
      (this.win as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
      globalThis.MutationObserver;
    if (typeof MutationObserverCtor !== 'function') {
      return;
    }

    this.observer = new MutationObserverCtor((mutations) => {
      if (this.disposed || this.isApplying || !this.isReadyToConvert()) {
        return;
      }

      let enqueued = false;
      let pruneNeeded = false;

      for (let i = 0; i < mutations.length; i++) {
        const mutation = mutations[i];
        if (mutation.type === 'characterData') {
          const target = mutation.target;
          if (target.nodeType !== NODE_TYPE_TEXT) {
            continue;
          }
          const textNode = target as Text;
          const entry = this.nodeState.get(textNode);
          const value = textNode.nodeValue ?? '';

          if (entry && value === entry.lastRendered) {
            continue;
          }
          if (!entry && !hasPriceMarker(value)) {
            continue;
          }

          this.enqueueNode(textNode);
          enqueued = true;
        } else if (mutation.type === 'childList') {
          if (
            mutation.removedNodes.length > 0 &&
            (this.ownedTitles.size > 0 || this.styledElementCounts.size > 0)
          ) {
            pruneNeeded = true;
          }
          const added = mutation.addedNodes;
          for (let j = 0; j < added.length; j++) {
            const node = added[j];
            if (node.nodeType === NODE_TYPE_TEXT) {
              const textNode = node as Text;
              const value = textNode.nodeValue ?? '';
              if (hasPriceMarker(value) || this.nodeState.has(textNode)) {
                this.enqueueNode(textNode);
                enqueued = true;
              }
            } else if (node.nodeType === NODE_TYPE_ELEMENT) {
              if (!this.isElementExcluded(node as Element)) {
                this.enqueueNode(node);
                enqueued = true;
              }
            }
          }
        }
      }

      if (enqueued || pruneNeeded) {
        // An empty-queue flushBudget still runs pruneDisconnectedStyledElements().
        this.flushWithinSyncBudget();
      }
    });

    this.observer.observe(this.root, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  private enqueueNode(node: Node): void {
    if (this.pendingNodes.has(this.root) && node !== this.root) {
      return;
    }
    if (node === this.root) {
      this.pendingNodes.clear();
      this.activeWalker = null;
    }
    this.pendingNodes.add(node);
  }

  private clearPendingQueue(): void {
    this.pendingNodes.clear();
    this.activeWalker = null;
    this.cancelScheduledFlush();
  }

  private cancelScheduledFlush(): void {
    if (this.hiddenTimerId !== null) {
      this.win.clearTimeout(this.hiddenTimerId);
      this.hiddenTimerId = null;
    }
    if (this.rafId !== null) {
      this.cancelFrame(this.rafId);
      this.rafId = null;
    }
  }

  private isHidden(): boolean {
    return this.doc.hidden === true || this.doc.visibilityState === 'hidden';
  }

  private readonly onVisibilityChange = (): void => {
    if (this.isHidden()) {
      this.cancelSyncBudgetReset();
      if (this.rafId === null) return;
    } else if (this.hiddenTimerId === null) return;
    this.cancelScheduledFlush();
    if (this.getPendingCount()) this.scheduleFlush();
  };

  private cancelSyncBudgetReset(): void {
    if (this.syncResetRafId !== null) {
      this.cancelFrame(this.syncResetRafId);
      this.syncResetRafId = null;
    }
    this.syncResetScheduled = false;
  }

  private resetSyncBudgetWindow(timestamp: number = nowMs()): void {
    this.syncBudgetUsedMs = 0;
    this.syncBudgetWindowStartMs = timestamp;
  }

  private scheduleSyncBudgetReset(): void {
    if (
      this.disposed ||
      this.syncResetScheduled ||
      this.isHidden() ||
      this.rafId !== null ||
      this.syncBudgetMs <= 0
    ) {
      return;
    }

    const raf = this.getRequestFrameBinding();
    if (!raf) {
      return;
    }

    this.syncResetScheduled = true;
    this.syncResetRafId = raf.fn.call(raf.host, () => {
      this.syncResetRafId = null;
      this.syncResetScheduled = false;
      this.resetSyncBudgetWindow();
    });
  }

  private flushWithinSyncBudget(): void {
    if (this.disposed || !this.isReadyToConvert()) {
      return;
    }

    const syncBudgetLimit = Math.min(this.syncBudgetMs, this.frameBudgetMs);
    if (syncBudgetLimit <= 0) {
      this.scheduleFlush();
      return;
    }

    const now = nowMs();
    if (
      this.syncBudgetWindowStartMs === 0 ||
      now - this.syncBudgetWindowStartMs >= 16
    ) {
      this.resetSyncBudgetWindow(now);
    }

    const remaining = syncBudgetLimit - this.syncBudgetUsedMs;
    if (remaining > 0.2) {
      const t0 = nowMs();
      const finished = this.flushBudget(remaining);
      this.syncBudgetUsedMs += Math.max(0, nowMs() - t0);
      if (!finished && !this.disposed) {
        this.scheduleFlush();
      } else {
        this.scheduleSyncBudgetReset();
      }
    } else {
      this.scheduleFlush();
    }
  }

  private scheduleFlush(): void {
    if (this.disposed || this.rafId !== null || this.hiddenTimerId !== null) {
      return;
    }

    const run = () => {
      this.rafId = null;
      this.hiddenTimerId = null;
      this.resetSyncBudgetWindow();
      if (!this.disposed && !this.flushBudget(this.frameBudgetMs)) {
        this.scheduleFlush();
      }
    };
    if (this.isHidden()) {
      this.hiddenTimerId = this.win.setTimeout(run, 50);
      return;
    }

    const raf = this.getRequestFrameBinding();
    if (raf) {
      this.rafId = raf.fn.call(raf.host, run);
    } else {
      this.flushSync();
    }
  }

  private processTextNode(textNode: Text): void {
    const currentValue = textNode.nodeValue;
    if (!currentValue) {
      const existing = this.nodeState.get(textNode);
      if (existing) {
        this.detachTitle(textNode, existing);
        if (existing.styledElement) {
          this.detachStyledElement(existing.styledElement, textNode);
          existing.styledElement = null;
        }
        this.nodeState.delete(textNode);
      }
      return;
    }

    const existing = this.nodeState.get(textNode);
    if (!existing && !hasPriceMarker(currentValue)) {
      return;
    }

    const parent = textNode.parentElement;
    if (
      !parent ||
      this.isElementExcluded(parent) ||
      !this.isTextNodeAllowed(textNode, parent) ||
      (this.config.showOriginalUsd && isOriginalPriceNode(parent, this.win))
    ) {
      if (existing) {
        this.restoreTextNode(textNode, existing);
        this.nodeState.delete(textNode);
      }
      return;
    }

    if (existing) {
      if (currentValue === existing.lastRendered) {
        return;
      }
      // React / Steam dynamically replaced the node text.
      if (!hasPriceMarker(currentValue)) {
        this.detachTitle(textNode, existing);
        if (existing.styledElement) {
          this.detachStyledElement(existing.styledElement, textNode);
          existing.styledElement = null;
        }
        this.nodeState.delete(textNode);
        return;
      }
    }

    const originalText = currentValue;
    const allowIntegerPrices = isIntegerPriceContainer(parent);
    const detailed = convertUsdTextDetailed(originalText, this.config.rate, {
      showUsd: this.config.showUsd,
      allowIntegerPrices,
    });
    const converted = detailed === null ? null : detailed.text;

    if (detailed === null || converted === null) {
      if (existing) {
        this.detachTitle(textNode, existing);
        if (existing.styledElement) {
          this.detachStyledElement(existing.styledElement, textNode);
          existing.styledElement = null;
        }
        this.nodeState.delete(textNode);
      }
      return;
    }

    this.isApplying = true;
    try {
      textNode.nodeValue = converted;

      let styledElement: Element | null = null;
      if (this.config.showUsd) {
        if (existing?.styledElement && existing.styledElement !== parent) {
          this.detachStyledElement(existing.styledElement, textNode);
        }
        this.attachStyledElement(parent, textNode);
        styledElement = parent;
      } else if (existing?.styledElement) {
        this.detachStyledElement(existing.styledElement, textNode);
      }

      if (existing) {
        existing.original = originalText;
        existing.lastRendered = converted;
        existing.styledElement = styledElement;
        this.attachTitle(parent, textNode, existing, detailed.firstUsd);
      } else {
        const created: TrackedTextEntry = {
          original: originalText,
          lastRendered: converted,
          styledElement,
          titleElement: null,
        };
        this.nodeState.set(textNode, created);
        this.attachTitle(parent, textNode, created, detailed.firstUsd);
        this.trackNode(textNode);
      }
    } finally {
      this.isApplying = false;
    }
  }

  private restoreTextNode(textNode: Text, entry: TrackedTextEntry): void {
    if (textNode.nodeValue === entry.lastRendered && textNode.nodeValue !== entry.original) {
      const wasApplying = this.isApplying;
      this.isApplying = true;
      try {
        textNode.nodeValue = entry.original;
      } finally {
        this.isApplying = wasApplying;
      }
    }
    entry.lastRendered = entry.original;
    this.detachTitle(textNode, entry);
    if (entry.styledElement) {
      this.detachStyledElement(entry.styledElement, textNode);
      entry.styledElement = null;
    }
  }

  private trackNode(textNode: Text): void {
    if (this.trackedSet.has(textNode)) {
      return;
    }
    this.trackedSet.add(textNode);
    if (this.trackedRefs && NativeWeakRef) {
      this.trackedRefs.add(new NativeWeakRef(textNode));
    } else if (this.trackedFallback) {
      this.trackedFallback.add(textNode);
    }
  }

  private forEachLiveTrackedNode(
    callback: (textNode: Text, entry: TrackedTextEntry) => void,
  ): void {
    if (this.trackedRefs) {
      for (const ref of Array.from(this.trackedRefs)) {
        const node = ref.deref();
        if (!node || !this.isNodeConnected(node)) {
          if (node) {
            this.trackedSet.delete(node);
          }
          this.trackedRefs.delete(ref);
          continue;
        }
        const entry = this.nodeState.get(node);
        if (!entry) {
          this.trackedSet.delete(node);
          this.trackedRefs.delete(ref);
          continue;
        }
        callback(node, entry);
      }
    } else if (this.trackedFallback) {
      for (const node of Array.from(this.trackedFallback)) {
        if (!this.isNodeConnected(node)) {
          this.trackedSet.delete(node);
          this.trackedFallback.delete(node);
          continue;
        }
        const entry = this.nodeState.get(node);
        if (!entry) {
          this.trackedSet.delete(node);
          this.trackedFallback.delete(node);
          continue;
        }
        callback(node, entry);
      }
    }
  }

  private pruneDisconnectedStyledElements(): void {
    for (const [el, record] of Array.from(this.ownedTitles.entries())) {
      if (!this.isNodeConnected(el)) {
        this.ownedTitles.delete(el);
        continue;
      }
      for (const node of Array.from(record.nodes)) {
        if (!this.isNodeConnected(node) || !this.nodeState.has(node)) {
          record.nodes.delete(node);
        }
      }
      if (record.nodes.size === 0) {
        this.ownedTitles.delete(el);
        if (el.getAttribute('title') === record.value) {
          el.removeAttribute('title');
        }
      }
    }

    if (this.styledElementCounts.size === 0) {
      return;
    }

    for (const [el, nodes] of Array.from(this.styledElementCounts.entries())) {
      if (!this.isNodeConnected(el)) {
        this.styledElementCounts.delete(el);
        continue;
      }

      for (const node of Array.from(nodes)) {
        if (!this.isNodeConnected(node) || !this.nodeState.has(node)) {
          nodes.delete(node);
        }
      }

      if (nodes.size === 0) {
        el.classList.remove(STEAM_TRY_CLASS);
        this.styledElementCounts.delete(el);
      }
    }
  }

  private maybePruneTracked(): void {
    const size = this.getTrackedCount();
    if (size < this.pruneThreshold) {
      return;
    }

    if (this.trackedRefs) {
      for (const ref of Array.from(this.trackedRefs)) {
        const node = ref.deref();
        if (!node || !this.isNodeConnected(node) || !this.nodeState.has(node)) {
          if (node) {
            this.trackedSet.delete(node);
          }
          this.trackedRefs.delete(ref);
        }
      }
    } else if (this.trackedFallback) {
      for (const node of Array.from(this.trackedFallback)) {
        if (!this.isNodeConnected(node) || !this.nodeState.has(node)) {
          this.trackedSet.delete(node);
          this.trackedFallback.delete(node);
        }
      }
    }

    this.pruneDisconnectedStyledElements();

    this.pruneThreshold = Math.max(512, this.getTrackedCount() * 2);
  }

  private attachStyledElement(el: Element, textNode: Text): void {
    let set = this.styledElementCounts.get(el);
    if (!set) {
      set = new Set<Text>();
      this.styledElementCounts.set(el, set);
    }
    set.add(textNode);
    el.classList.add(STEAM_TRY_CLASS);
  }

  private detachStyledElement(el: Element, textNode: Text): void {
    const set = this.styledElementCounts.get(el);
    if (set) {
      set.delete(textNode);
      if (set.size === 0) {
        this.styledElementCounts.delete(el);
        el.classList.remove(STEAM_TRY_CLASS);
      }
    } else {
      el.classList.remove(STEAM_TRY_CLASS);
    }
  }

  private attachTitle(el: Element, textNode: Text, entry: TrackedTextEntry, usd: number): void {
    if (typeof el.getAttribute !== 'function' || typeof el.setAttribute !== 'function') {
      return;
    }
    if (entry.titleElement && entry.titleElement !== el) {
      this.detachTitle(textNode, entry);
    }
    const value = formatOriginalTitle(usd, this.config.rate);
    let record = this.ownedTitles.get(el);
    if (record && el.getAttribute('title') !== record.value) {
      // Someone else rewrote the title since we set it: it is theirs now.
      this.ownedTitles.delete(el);
      record = undefined;
      if (entry.titleElement === el) {
        entry.titleElement = null;
      }
    }
    if (!record) {
      if (el.hasAttribute('title')) {
        return;
      }
      record = { value, nodes: new Set<Text>() };
      this.ownedTitles.set(el, record);
      el.setAttribute('title', value);
    } else if (record.value !== value) {
      record.value = value;
      el.setAttribute('title', value);
    }
    record.nodes.add(textNode);
    entry.titleElement = el;
  }

  private detachTitle(textNode: Text, entry: TrackedTextEntry): void {
    const el = entry.titleElement;
    if (!el) {
      return;
    }
    entry.titleElement = null;
    const record = this.ownedTitles.get(el);
    if (!record) {
      return;
    }
    record.nodes.delete(textNode);
    if (record.nodes.size > 0) {
      return;
    }
    this.ownedTitles.delete(el);
    if (el.getAttribute('title') === record.value) {
      el.removeAttribute('title');
    }
  }

  private clearAllTitles(): void {
    for (const [el, record] of this.ownedTitles) {
      if (el.getAttribute('title') === record.value) {
        el.removeAttribute('title');
      }
    }
    this.ownedTitles.clear();
  }

  private clearAllStyles(): void {
    for (const el of this.styledElementCounts.keys()) {
      el.classList.remove(STEAM_TRY_CLASS);
    }
    this.styledElementCounts.clear();
    this.removeStyleTag();
  }

  private syncStyleTag(): void {
    if (this.config.enabled && this.config.showUsd) {
      this.ensureStyleTag();
    } else {
      this.removeStyleTag();
    }
  }

  private ensureStyleTag(): void {
    if (this.doc.getElementById(STYLE_ELEMENT_ID)) {
      return;
    }
    const target = this.doc.head || this.doc.documentElement;
    if (!target) {
      return;
    }
    const style = this.doc.createElement('style');
    style.id = STYLE_ELEMENT_ID;
    style.textContent = STYLE_CSS_TEXT;
    target.appendChild(style);
  }

  private removeStyleTag(): void {
    const existing = this.doc.getElementById(STYLE_ELEMENT_ID);
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }
  }
}
