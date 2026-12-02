import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import {
  type ExchangeRateState,
  STEAM_TRY_CLASS,
  STYLE_ELEMENT_ID,
} from '../webview/converter';
import main from '../webview/preload';

const STORAGE_KEY = 'millennium_steam_try_state_v1';

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 1200,
  intervalMs = 20,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      break;
    }
    await waitMs(intervalMs);
  }
}

function makeState(overrides: Partial<ExchangeRateState> = {}): ExchangeRateState {
  return {
    rate: 34.5,
    updated_at: Math.floor(Date.now() / 1000) - 30,
    source: 'binance',
    refreshing: false,
    error: '',
    rev: 1,
    enabled: true,
    show_usd: false,
    show_original_usd: false,
    convert_client_ui: true,
    ...overrides,
  };
}

interface GlobalSnapshot {
  window: unknown;
  document: unknown;
  MutationObserver: unknown;
  requestAnimationFrame: unknown;
  cancelAnimationFrame: unknown;
  backend: unknown;
}

describe('webview/preload main() yaşam döngüsü testleri', () => {
  let win: Window | null = null;
  let doc: Document;
  let snapshot: GlobalSnapshot;

  function setupDom(url: string): Window {
    const created = new Window({ url });
    win = created;
    doc = created.document as unknown as Document;

    const g = globalThis as unknown as Record<string, unknown>;
    g.window = created;
    g.document = doc;
    g.MutationObserver = created.MutationObserver;
    g.requestAnimationFrame = created.requestAnimationFrame.bind(created);
    g.cancelAnimationFrame = created.cancelAnimationFrame.bind(created);

    return created;
  }

  beforeEach(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    snapshot = {
      window: g.window,
      document: g.document,
      MutationObserver: g.MutationObserver,
      requestAnimationFrame: g.requestAnimationFrame,
      cancelAnimationFrame: g.cancelAnimationFrame,
      backend: g.backend,
    };
  });

  afterEach(() => {
    if (win) {
      try {
        win.dispatchEvent(new win.Event('beforeunload'));
      } catch {
        // Ignore teardown errors on partially initialized windows.
      }
      win.close();
      win = null;
    }

    const g = globalThis as unknown as Record<string, unknown>;
    const restoreKey = (key: keyof GlobalSnapshot): void => {
      if (snapshot[key] === undefined) {
        delete g[key];
      } else {
        g[key] = snapshot[key];
      }
    };

    restoreKey('window');
    restoreKey('document');
    restoreKey('MutationObserver');
    restoreKey('requestAnimationFrame');
    restoreKey('cancelAnimationFrame');
    restoreKey('backend');
  });

  test('Steam dışı domainde (example.com) backend.get_state çağrılmadan çıkar', async () => {
    setupDom('https://example.com/store');
    doc.body.innerHTML = `<div id="p" class="discount_final_price">$19.99</div>`;

    let getStateCalls = 0;
    (globalThis as unknown as Record<string, unknown>).backend = {
      get_state: async () => {
        getStateCalls += 1;
        return makeState();
      },
    };

    await main();
    await waitMs(35);

    expect(getStateCalls).toBe(0);
    expect(doc.getElementById('p')!.textContent).toBe('$19.99');
  });

  test('store.steampowered.com üzerinde sessionStorage önbelleğindeki taze kurla anında dönüşüm yapar', async () => {
    const w = setupDom('https://store.steampowered.com/app/123');
    doc.body.innerHTML = `<div id="p" class="discount_final_price">$10.00</div>`;

    const cached = makeState({ rate: 34.5, rev: 1 });
    w.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(cached));

    let resolveBackend!: (value: ExchangeRateState) => void;
    let getStateCalls = 0;
    (globalThis as unknown as Record<string, unknown>).backend = {
      get_state: () => {
        getStateCalls += 1;
        return new Promise<ExchangeRateState>((resolve) => {
          resolveBackend = resolve;
        });
      },
    };

    const mainPromise = main();
    // Backend cevabı henüz dönmeden rAF ile önbellekten çeviri yapılmalı
    await waitMs(40);
    expect(getStateCalls).toBe(1);
    expect(doc.getElementById('p')!.textContent).toBe('345.00 TL');

    resolveBackend(cached);
    await mainPromise;
    expect(doc.getElementById('p')!.textContent).toBe('345.00 TL');
  });

  test('rev artışıyla focus ve visibilitychange olaylarında ayarları canlı günceller', async () => {
    const w = setupDom('https://store.steampowered.com/cart');
    doc.body.innerHTML = `<div id="p" class="discount_final_price">$10.00</div>`;

    let currentState = makeState({ rate: 34.5, rev: 1, enabled: true, show_usd: false });
    let getStateCalls = 0;
    (globalThis as unknown as Record<string, unknown>).backend = {
      get_state: async () => {
        getStateCalls += 1;
        return currentState;
      },
    };

    await main();
    await waitMs(40);
    expect(getStateCalls).toBe(1);
    expect(doc.getElementById('p')!.textContent).toBe('345.00 TL');

    // rev 2 + show_usd: true -> focus olayı canlı güncellemeli
    currentState = makeState({ rate: 34.5, rev: 2, enabled: true, show_usd: true });
    w.dispatchEvent(new w.Event('focus'));
    await waitMs(30);

    expect(getStateCalls).toBe(2);
    expect(doc.getElementById('p')!.textContent).toBe('10.00$ (345.00 TL)');
    expect(doc.getElementById('p')!.classList.contains(STEAM_TRY_CLASS)).toBe(true);

    // visibilityState hidden iken visibilitychange çağrı yapmamalı
    Object.defineProperty(doc, 'visibilityState', {
      value: 'hidden',
      configurable: true,
    });
    currentState = makeState({ rate: 34.5, rev: 3, enabled: false, show_usd: true });
    doc.dispatchEvent(new w.Event('visibilitychange'));
    await waitMs(30);
    expect(getStateCalls).toBe(2);
    expect(doc.getElementById('p')!.textContent).toBe('10.00$ (345.00 TL)');

    // visibilityState visible olunca rev 3 + enabled: false uygulanıp orijinale dönmeli
    Object.defineProperty(doc, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    doc.dispatchEvent(new w.Event('visibilitychange'));
    await waitMs(30);

    expect(getStateCalls).toBe(3);
    expect(doc.getElementById('p')!.textContent).toBe('$10.00');
    expect(doc.getElementById('p')!.classList.contains(STEAM_TRY_CLASS)).toBe(false);
  });

  test('soğuk başlangıçta (rate: 0, refreshing: true -> rate: 34.5) hızlı yeniden deneme ile fiyatları çevirir', async () => {
    setupDom('https://store.steampowered.com/');
    doc.body.innerHTML = `<div id="cold" class="discount_final_price">$10.00</div>`;

    let callIndex = 0;
    (globalThis as unknown as Record<string, unknown>).backend = {
      get_state: async () => {
        callIndex += 1;
        if (callIndex === 1) {
          return makeState({ rate: 0, updated_at: 0, source: '', refreshing: true, rev: 0 });
        }
        return makeState({ rate: 34.5, refreshing: false, rev: 1 });
      },
    };

    await main();
    expect(callIndex).toBe(1);
    expect(doc.getElementById('cold')!.textContent).toBe('$10.00');

    // COLD_RETRY_DELAY_MS = 400 ms + rAF dönüşüm penceresi
    await waitUntil(
      () => callIndex >= 2 && doc.getElementById('cold')!.textContent === '345.00 TL',
      1500,
    );

    expect(callIndex).toBeGreaterThanOrEqual(2);
    expect(doc.getElementById('cold')!.textContent).toBe('345.00 TL');
  });

  test('beforeunload olayı engine i kapatır, DOM u geri yükler ve dinleyicileri temizler', async () => {
    const w = setupDom('https://steamcommunity.com/market/');
    doc.body.innerHTML = `<div id="m" class="discount_final_price">$10.00</div>`;

    let getStateCalls = 0;
    (globalThis as unknown as Record<string, unknown>).backend = {
      get_state: async () => {
        getStateCalls += 1;
        return makeState({ rate: 34.5, rev: 1, enabled: true, show_usd: true });
      },
    };

    await main();
    await waitMs(40);

    expect(getStateCalls).toBe(1);
    expect(doc.getElementById('m')!.textContent).toBe('10.00$ (345.00 TL)');
    expect(doc.getElementById(STYLE_ELEMENT_ID)).not.toBeNull();

    w.dispatchEvent(new w.Event('beforeunload'));

    expect(doc.getElementById('m')!.textContent).toBe('$10.00');
    expect(doc.getElementById('m')!.classList.contains(STEAM_TRY_CLASS)).toBe(false);
    expect(doc.getElementById(STYLE_ELEMENT_ID)).toBeNull();

    // Kapanış sonrası focus ve visibilitychange artık backend.get_state tetiklememeli
    w.dispatchEvent(new w.Event('focus'));
    doc.dispatchEvent(new w.Event('visibilitychange'));
    await waitMs(30);

    expect(getStateCalls).toBe(1);
  });

  test('sessionStorage boşken localStorage daki taze kurla t = 0 ms anında dönüşüm yapar', async () => {
    const w = setupDom('https://store.steampowered.com/app/570');
    doc.body.innerHTML = `<div id="p" class="discount_final_price">$10.00</div>`;

    // sessionStorage tamamen boş; localStorage'da 12 saatlik (24 saat TTL içinde) taze kur var
    w.sessionStorage.clear();
    const cached = makeState({
      rate: 34.5,
      updated_at: Math.floor(Date.now() / 1000) - 12 * 60 * 60,
      rev: 1,
    });
    w.localStorage.setItem(STORAGE_KEY, JSON.stringify(cached));

    // rAF callback'lerini hiç çalıştırmadan t = 0 ms senkron dönüşümü doğrula
    const g = globalThis as unknown as Record<string, unknown>;
    g.requestAnimationFrame = () => 1;
    g.cancelAnimationFrame = () => {};

    let resolveBackend!: (value: ExchangeRateState) => void;
    let getStateCalls = 0;
    g.backend = {
      get_state: () => {
        getStateCalls += 1;
        return new Promise<ExchangeRateState>((resolve) => {
          resolveBackend = resolve;
        });
      },
    };

    const mainPromise = main();

    // Hiç await / timer / rAF olmadan t = 0 ms anında fiyat TL'ye dönmüş olmalı
    expect(doc.getElementById('p')!.textContent).toBe('345.00 TL');
    expect(getStateCalls).toBe(1);

    // Arka plandaki backend yanıtı güncel kurla gelince hem DOM hem iki depo güncellenmeli
    const fresh = makeState({ rate: 35.0, rev: 2 });
    resolveBackend(fresh);
    await mainPromise;

    expect(doc.getElementById('p')!.textContent).toBe('350.00 TL');
    expect(JSON.parse(w.localStorage.getItem(STORAGE_KEY)!).rate).toBe(35.0);
    expect(JSON.parse(w.sessionStorage.getItem(STORAGE_KEY)!).rate).toBe(35.0);
  });

  test('document.readyState loading iken DOMContentLoaded beklenmeden document.documentElement üzerinde gözlem hemen başlar', async () => {
    const w = setupDom('https://store.steampowered.com/app/730');

    // document_start anını simüle et: <body> henüz parse edilmemiş ve readyState === 'loading'
    doc.body.remove();
    expect(doc.body).toBeNull();
    expect(doc.documentElement).not.toBeNull();
    Object.defineProperty(doc, 'readyState', {
      value: 'loading',
      configurable: true,
    });

    const cached = makeState({ rate: 34.5, rev: 1 });
    w.localStorage.setItem(STORAGE_KEY, JSON.stringify(cached));

    // rAF çalışmasa bile MutationObserver microtask'i ile anında dönüşüm beklenir
    const g = globalThis as unknown as Record<string, unknown>;
    g.requestAnimationFrame = () => 1;
    g.cancelAnimationFrame = () => {};

    let resolveBackend!: (value: ExchangeRateState) => void;
    g.backend = {
      get_state: () =>
        new Promise<ExchangeRateState>((resolve) => {
          resolveBackend = resolve;
        }),
    };

    const mainPromise = main();

    // DOMContentLoaded hiç tetiklenmeden <body> ve fiyat düğümü parse edilip ekleniyor
    const body = doc.createElement('body');
    body.innerHTML = `<div id="early-price" class="discount_final_price">$10.00</div>`;
    doc.documentElement.appendChild(body);

    await waitMs(15);

    expect(doc.getElementById('early-price')!.textContent).toBe('345.00 TL');

    resolveBackend(cached);
    await mainPromise;
  });

  test('convert_client_ui: false iken webview mağaza dönüşümü çalışmaya devam eder, enabled: false iken durur', async () => {
    const w = setupDom('https://store.steampowered.com/app/440');
    doc.body.innerHTML = `<div id="p" class="discount_final_price">$10.00</div>`;

    let currentState = makeState({
      rate: 34.5,
      rev: 1,
      enabled: true,
      convert_client_ui: false,
    });
    (globalThis as unknown as Record<string, unknown>).backend = {
      get_state: async () => currentState,
    };

    await main();
    await waitMs(30);
    expect(doc.getElementById('p')!.textContent).toBe('345.00 TL');

    currentState = makeState({
      rate: 34.5,
      rev: 2,
      enabled: false,
      convert_client_ui: false,
    });
    w.dispatchEvent(new w.Event('focus'));
    await waitMs(30);
    expect(doc.getElementById('p')!.textContent).toBe('$10.00');
  });
});
