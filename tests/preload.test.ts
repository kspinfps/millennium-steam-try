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
        win.dispatchEvent(new win.Event('unload'));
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

  test('sessionStorage doluyken backend yanıtından önce sahiplik almaz', async () => {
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
    await waitMs(40);
    expect(getStateCalls).toBe(1);
    expect(doc.documentElement.dataset.steamTryOwner).toBeUndefined();
    expect(doc.getElementById('p')!.textContent).toBe('$10.00');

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

  test('unload olayı engine i kapatır, DOM u geri yükler ve dinleyicileri temizler', async () => {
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

    w.dispatchEvent(new w.Event('unload'));
    expect(doc.documentElement.dataset.steamTryOwner).toBeUndefined();

    expect(doc.getElementById('m')!.textContent).toBe('$10.00');
    expect(doc.getElementById('m')!.classList.contains(STEAM_TRY_CLASS)).toBe(false);
    expect(doc.getElementById(STYLE_ELEMENT_ID)).toBeNull();

    // Kapanış sonrası focus ve visibilitychange artık backend.get_state tetiklememeli
    w.dispatchEvent(new w.Event('focus'));
    doc.dispatchEvent(new w.Event('visibilitychange'));
    await waitMs(30);

    expect(getStateCalls).toBe(1);
  });

  test('backend yanıtını bekler ve iki depoyu günceller', async () => {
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

    // Backend yanıtından önce rAF olmadan da sahiplik alınmamalı.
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

    expect(doc.getElementById('p')!.textContent).toBe('$10.00');
    expect(doc.documentElement.dataset.steamTryOwner).toBeUndefined();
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

    resolveBackend(cached);
    await mainPromise;
    expect(doc.documentElement.dataset.steamTryOwner).toBe('webkit-preload');

    // DOMContentLoaded hiç tetiklenmeden <body> ve fiyat düğümü parse edilip ekleniyor
    const body = doc.createElement('body');
    body.innerHTML = `<div id="early-price" class="discount_final_price">$10.00</div>`;
    doc.documentElement.appendChild(body);

    await waitMs(15);

    expect(doc.getElementById('early-price')!.textContent).toBe('345.00 TL');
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
  for (const url of ['https://checkout.steampowered.com/', 'https://sub.checkout.steampowered.com/', 'http://store.steampowered.com/']) {
    test('preload ignores ' + url, async () => {
      setupDom(url);
      let calls = 0;
      (globalThis as any).backend = { get_state: async () => { calls++; return makeState(); } };
      await main();
      expect(calls).toBe(0);
      expect(doc.documentElement.dataset.steamTryOwner).toBeUndefined();
    });
  }

  test('bfcache ignores the previous generation of backend requests', async () => {
    const w = setupDom('https://store.steampowered.com/');
    doc.body.textContent = '$10.00';
    let resolve!: (state: ExchangeRateState) => void;
    (globalThis as any).backend = { get_state: () => new Promise(done => { resolve = done; }) };
    const first = main();
    w.dispatchEvent(Object.assign(new w.Event('pagehide'), { persisted: true }));
    (globalThis as any).backend = { get_state: async () => makeState({ rate: 2 }) };
    w.dispatchEvent(Object.assign(new w.Event('pageshow'), { persisted: true }));
    await waitUntil(() => doc.body.textContent === '20.00 TL');
    resolve(makeState({ rate: 1 }));
    await first;
    expect(doc.body.textContent).toBe('20.00 TL');
  });

  for (const stage of ['initial', 'pending', 'active', 'suspended']) {
    test('CDP takes precedence while preload is ' + stage, async () => {
      const w = setupDom('https://store.steampowered.com/');
      const root = doc.documentElement;
      doc.body.textContent = '$10.00';
      let calls = 0;
      let resolve!: (state: ExchangeRateState) => void;
      (globalThis as any).backend = { get_state: () => {
        calls++;
        return new Promise<ExchangeRateState>(done => { resolve = done; });
      } };
      if (stage === 'initial') root.dataset.steamTryOwner = 'cdp-bridge';
      const pending = main();
      if (stage === 'pending') root.dataset.steamTryOwner = 'cdp-bridge';
      if (stage !== 'initial') resolve(makeState());
      await pending;
      if (stage === 'active' || stage === 'suspended') {
        expect(doc.body.textContent).toBe('345.00 TL');
        if (stage === 'suspended') w.dispatchEvent(Object.assign(new w.Event('pagehide'), { persisted: true }));
        root.dataset.steamTryOwner = 'cdp-bridge';
        if (stage === 'suspended') w.dispatchEvent(Object.assign(new w.Event('pageshow'), { persisted: true }));
        await waitMs(20);
      }
      w.dispatchEvent(new w.Event('focus'));
      expect(calls).toBe(stage === 'initial' ? 0 : 1);
      expect(root.dataset.steamTryOwner).toBe('cdp-bridge');
      expect(doc.body.textContent).toBe('$10.00');
    });
  }

  test('failed backend leaves cached prices and ownership untouched', async () => {
    const w = setupDom('https://store.steampowered.com/');
    w.localStorage.setItem(STORAGE_KEY, JSON.stringify(makeState()));
    doc.body.textContent = '$10.00';
    (globalThis as any).backend = { get_state: async () => { throw Error('offline'); } };
    await main();
    expect(doc.body.textContent).toBe('$10.00');
    expect(doc.documentElement.dataset.steamTryOwner).toBeUndefined();
  });

  test('bfcache pauses polling, resumes once, then releases ownership on final pagehide', async () => {
    const w = setupDom('https://store.steampowered.com/');
    doc.body.textContent = '$10.00';
    let calls = 0;
    (globalThis as any).backend = { get_state: async () => makeState({ rate: ++calls }) };
    await main();
    expect(doc.body.textContent).toBe('10.00 TL');
    w.dispatchEvent(Object.assign(new w.Event('pagehide'), { persisted: true }));
    w.dispatchEvent(new w.Event('focus'));
    expect(calls).toBe(1);
    w.dispatchEvent(Object.assign(new w.Event('pageshow'), { persisted: true }));
    await waitUntil(() => doc.body.textContent === '20.00 TL');
    expect(doc.body.textContent).toBe('20.00 TL');
    w.dispatchEvent(new w.Event('pagehide'));
    w.dispatchEvent(new w.Event('focus'));
    expect(calls).toBe(2);
    expect(doc.body.textContent).toBe('$10.00');
    expect(doc.documentElement.dataset.steamTryOwner).toBeUndefined();
  });
});
