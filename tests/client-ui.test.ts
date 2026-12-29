import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { ExchangeRateState } from '../shared/converter';

mock.module('millennium', () => ({
  MillenniumChromeDevToolsProtocol: class {},
  classMapList: [],
  Millennium: {},
  subscribePluginConfig: () => () => {},
}));

const { createClientUiManager } = await import('../frontend/client-ui');

const RATE = 50;

function makeState(overrides: Partial<ExchangeRateState> = {}): ExchangeRateState {
  return {
    rate: RATE,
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

function makeFakeTimers() {
  let nextId = 1;
  const timers = new Map<number, () => void>();
  return {
    setInterval: (fn: () => void, _ms: number) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearInterval: (id: unknown) => {
      timers.delete(id as number);
    },
    setTimeout: (fn: () => void, _ms: number) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id: unknown) => {
      timers.delete(id as number);
    },
    activeCount: () => timers.size,
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

describe('frontend/client-ui createClientUiManager testleri', () => {
  const openWindows: Window[] = [];
  let activeCleanup: (() => void) | null = null;

  function createPopupWindow(url = 'about:blank?createflags=123', name = '', title = ''): Window {
    const win = new Window({ url });
    if (name) {
      win.name = name;
    }
    if (title) {
      win.document.title = title;
    }
    openWindows.push(win);
    return win;
  }

  function createHarness(options: {
    state?: ExchangeRateState;
    classMaps?: Array<Record<string, string>>;
    liveBalances?: string[];
  } = {}) {
    const mainWin = createPopupWindow('about:blank', 'SharedJSContext', 'SharedJSContext');
    const timers = makeFakeTimers();
    let currentState = options.state ?? makeState();
    let configCb: ((key: string, value: unknown) => void) | null = null;
    let windowCreateCb: ((ctx: unknown) => void) | null = null;
    let userChangesCb: (() => void) | null = null;

    const manager = createClientUiManager({
      mainWindow: mainWin as unknown as Window,
      classMaps: options.classMaps ?? [
        {
          WalletBalance: '_wAlLeT_hAsH',
          AccountButton: '_aCcBtN_hAsH',
          ChatMessage: '_cHaTmSg_hAsH',
          GameListTitle: '_gAmElSt_hAsH',
        },
      ],
      getState: async () => currentState,
      subscribeConfig: (cb) => {
        configCb = cb;
        return () => {
          configCb = null;
        };
      },
      addWindowCreateHook: (cb) => {
        windowCreateCb = cb;
      },
      registerUserChanges: (cb) => {
        userChangesCb = cb;
        return {
          unregister: () => {
            userChangesCb = null;
          },
        };
      },
      getLiveBalances: () => options.liveBalances ?? [],
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    });

    const cleanup = manager.start();
    activeCleanup = cleanup;

    return {
      mainWin,
      manager,
      timers,
      setState: (next: ExchangeRateState) => {
        currentState = next;
      },
      emitConfig: (key: string, value: unknown) => {
        configCb?.(key, value);
      },
      emitWindowCreate: (ctx: unknown) => {
        windowCreateCb?.(ctx);
      },
      emitUserChange: () => {
        userChangesCb?.();
      },
    };
  }

  beforeEach(() => {
    activeCleanup = null;
  });

  afterEach(() => {
    if (activeCleanup) {
      activeCleanup();
      activeCleanup = null;
    }
    while (openWindows.length > 0) {
      const win = openWindows.pop()!;
      try {
        win.close();
      } catch {
        // Ignore teardown errors.
      }
    }
  });

  test('SP Desktop_uid0 bileşik kabuğunda cüzdan bakiyesini çevirir, oyun adı/sohbet/MillenniumSettings/ignore alanlarına dokunmaz', async () => {
    const harness = createHarness({
      liveBalances: ['$25.00'],
    });
    await harness.manager.refreshState();

    const desktopWin = createPopupWindow(
      'https://steamloopback.host/index.html',
      'SP Desktop_uid0',
      'Steam',
    );
    desktopWin.document.body.innerHTML = `
      <div class="titlebar">
        <div class="_aCcBtN_hAsH">
          <span id="wallet-balance" class="_wAlLeT_hAsH">$25.00</span>
        </div>
      </div>
      <div class="_gAmElSt_hAsH">
        <span id="game-name">$10.00 Simulator</span>
      </div>
      <div class="_cHaTmSg_hAsH">
        <span id="chat-msg">Send me $10.00</span>
      </div>
      <div class="generic-panel">
        <span id="generic-text">$10.00</span>
      </div>
      <div class="MillenniumSettings _wAlLeT_hAsH">
        <span id="settings-wallet-preview">$25.00 → 1250.00 TL</span>
      </div>
      <div data-steam-try-ignore="true" class="_wAlLeT_hAsH">
        <span id="ignored-wallet-preview">$25.00 → 1250.00 TL</span>
      </div>
    `;

    harness.emitWindowCreate({
      m_strName: 'SP Desktop_uid0',
      m_strTitle: 'Steam',
      window: desktopWin,
    });

    expect(harness.manager.engines.size).toBe(1);
    expect(desktopWin.document.getElementById('wallet-balance')!.textContent).toBe('1250.00 TL');
    expect(desktopWin.document.getElementById('game-name')!.textContent).toBe('$10.00 Simulator');
    expect(desktopWin.document.getElementById('chat-msg')!.textContent).toBe('Send me $10.00');
    expect(desktopWin.document.getElementById('generic-text')!.textContent).toBe('$10.00');
    expect(desktopWin.document.getElementById('settings-wallet-preview')!.textContent).toBe(
      '$25.00 → 1250.00 TL',
    );
    expect(desktopWin.document.getElementById('ignored-wallet-preview')!.textContent).toBe(
      '$25.00 → 1250.00 TL',
    );
  });

  test('hariç tutulan pencereler (friendslist_uid0, chat_ChatWindow_1, console) asla bağlanmaz', async () => {
    const harness = createHarness();
    await harness.manager.refreshState();

    const friendsWin = createPopupWindow('about:blank?createflags=1', 'friendslist_uid0', 'Friends');
    friendsWin.document.body.innerHTML = '<div class="price">$10.00</div>';

    const chatWin = createPopupWindow('about:blank?createflags=2', 'chat_ChatWindow_1', 'Chat');
    chatWin.document.body.innerHTML = '<div class="price">$10.00</div>';

    const consoleWin = createPopupWindow('about:blank?createflags=3', 'console', 'Console');
    consoleWin.document.body.innerHTML = '<div class="price">$10.00</div>';

    harness.manager.handlePopup({ m_strName: 'friendslist_uid0', window: friendsWin });
    harness.manager.handlePopup({ m_strName: 'chat_ChatWindow_1', window: chatWin });
    harness.manager.handlePopup({ m_strName: 'console', window: consoleWin });

    expect(harness.manager.engines.size).toBe(0);
    expect(friendsWin.document.querySelector('.price')!.textContent).toBe('$10.00');
    expect(chatWin.document.querySelector('.price')!.textContent).toBe('$10.00');
    expect(consoleWin.document.querySelector('.price')!.textContent).toBe('$10.00');
  });

  test('dış https://store.steampowered.com penceresini reddeder; about:blank?createflags=123 ve steamloopback.host popuplarını kabul eder', async () => {
    const harness = createHarness();
    await harness.manager.refreshState();

    const externalStoreWin = createPopupWindow(
      'https://store.steampowered.com/app/730',
      'PopupBrowser',
      'Store',
    );
    externalStoreWin.document.body.innerHTML = '<div id="ext-p" class="price">$19.99</div>';

    const aboutPopupWin = createPopupWindow(
      'about:blank?createflags=123',
      'Menu$100',
      'Account Menu',
    );
    aboutPopupWin.document.body.innerHTML = '<div id="about-p">$10.00</div>';

    const loopbackWin = createPopupWindow(
      'https://steamloopback.host/popup.html',
      'notificationtoasts_1',
      'Notification',
    );
    loopbackWin.document.body.innerHTML = '<div id="loop-p">$5.00</div>';

    harness.manager.handlePopup({
      m_strName: 'PopupBrowser',
      m_strTitle: 'Store',
      window: externalStoreWin,
    });
    expect(harness.manager.engines.size).toBe(0);
    expect(externalStoreWin.document.getElementById('ext-p')!.textContent).toBe('$19.99');

    harness.manager.handlePopup({
      m_strName: 'Menu$100',
      m_strTitle: 'Account Menu',
      window: aboutPopupWin,
    });
    harness.manager.handlePopup({
      m_strName: 'notificationtoasts_1',
      m_strTitle: 'Notification',
      window: loopbackWin,
    });

    expect(harness.manager.engines.size).toBe(2);
    expect(aboutPopupWin.document.getElementById('about-p')!.textContent).toBe('500.00 TL');
    expect(loopbackWin.document.getElementById('loop-p')!.textContent).toBe('250.00 TL');
  });

  test('küçük özel popup (Menu$, notificationtoasts_1) içindeki USD tutarlarını çevirir', async () => {
    const harness = createHarness();
    await harness.manager.refreshState();

    const menuWin = createPopupWindow('about:blank?createflags=10', 'Menu$', '');
    menuWin.document.body.innerHTML = '<span id="menu-bal">$12.50</span>';

    const toastWin = createPopupWindow('about:blank?createflags=11', 'notificationtoasts_1', '');
    toastWin.document.body.innerHTML = '<span id="toast-price">Gift worth $20.00 received</span>';

    harness.manager.handlePopup({ m_strName: 'Menu$', m_strTitle: '', window: menuWin });
    harness.manager.handlePopup({
      m_strName: 'notificationtoasts_1',
      m_strTitle: '',
      window: toastWin,
    });

    expect(menuWin.document.getElementById('menu-bal')!.textContent).toBe('625.00 TL');
    expect(toastWin.document.getElementById('toast-price')!.textContent).toBe(
      'Gift worth 1000.00 TL received',
    );
  });

  test('popup unload ve pagehide olayları ilgili engine i dispose() edip engines haritasından siler', async () => {
    const harness = createHarness();
    await harness.manager.refreshState();

    const winUnload = createPopupWindow('about:blank?createflags=20', 'Menu$unload', '');
    winUnload.document.body.innerHTML = '<div id="u-price">$10.00</div>';

    const winPageHide = createPopupWindow('about:blank?createflags=21', 'notificationtoasts_2', '');
    winPageHide.document.body.innerHTML = '<div id="p-price">$15.00</div>';

    harness.manager.handlePopup({ m_strName: 'Menu$unload', window: winUnload });
    harness.manager.handlePopup({ m_strName: 'notificationtoasts_2', window: winPageHide });

    expect(harness.manager.engines.size).toBe(2);
    expect(winUnload.document.getElementById('u-price')!.textContent).toBe('500.00 TL');
    expect(winPageHide.document.getElementById('p-price')!.textContent).toBe('750.00 TL');

    const engineUnload = harness.manager.engines.get(winUnload as unknown as Window)!;
    const origDispose = engineUnload.dispose.bind(engineUnload);
    let unloadDisposed = false;
    engineUnload.dispose = () => {
      unloadDisposed = true;
      origDispose();
    };

    winUnload.dispatchEvent(new winUnload.Event('unload'));
    expect(unloadDisposed).toBe(true);
    expect(harness.manager.engines.has(winUnload as unknown as Window)).toBe(false);
    expect(harness.manager.engines.size).toBe(1);
    expect(winUnload.document.getElementById('u-price')!.textContent).toBe('$10.00');

    const enginePageHide = harness.manager.engines.get(winPageHide as unknown as Window)!;
    const origDispose2 = enginePageHide.dispose.bind(enginePageHide);
    let pageHideDisposed = false;
    enginePageHide.dispose = () => {
      pageHideDisposed = true;
      origDispose2();
    };

    winPageHide.dispatchEvent(new winPageHide.Event('pagehide'));
    expect(pageHideDisposed).toBe(true);
    expect(harness.manager.engines.has(winPageHide as unknown as Window)).toBe(false);
    expect(harness.manager.engines.size).toBe(0);
    expect(winPageHide.document.getElementById('p-price')!.textContent).toBe('$15.00');
  });

  test('convert_client_ui false/true geçişinde tüm açık Steam Client pencerelerini geri yükler ve yeniden çevirir', async () => {
    const harness = createHarness();
    await harness.manager.refreshState();

    const winA = createPopupWindow('about:blank?createflags=30', 'Menu$A', '');
    winA.document.body.innerHTML = '<span id="a">$10.00</span>';

    const winB = createPopupWindow('https://steamloopback.host/toast', 'notificationtoasts_1', '');
    winB.document.body.innerHTML = '<span id="b">$20.00</span>';

    harness.manager.handlePopup({ m_strName: 'Menu$A', window: winA });
    harness.manager.handlePopup({ m_strName: 'notificationtoasts_1', window: winB });

    expect(winA.document.getElementById('a')!.textContent).toBe('500.00 TL');
    expect(winB.document.getElementById('b')!.textContent).toBe('1000.00 TL');

    harness.emitConfig('convert_client_ui', false);
    expect(winA.document.getElementById('a')!.textContent).toBe('$10.00');
    expect(winB.document.getElementById('b')!.textContent).toBe('$20.00');

    harness.emitConfig('convert_client_ui', true);
    expect(winA.document.getElementById('a')!.textContent).toBe('500.00 TL');
    expect(winB.document.getElementById('b')!.textContent).toBe('1000.00 TL');
  });

  test('cleanup() ve beforeunload tüm açık popupları restore edip dispose() eder ve sonraki handlePopup çağrılarını yoksayar', async () => {
    const harness1 = createHarness();
    await harness1.manager.refreshState();

    const p1 = createPopupWindow('about:blank?createflags=40', 'Menu$c1', '');
    p1.document.body.innerHTML = '<span id="c1">$10.00</span>';
    harness1.manager.handlePopup({ m_strName: 'Menu$c1', window: p1 });
    expect(p1.document.getElementById('c1')!.textContent).toBe('500.00 TL');

    const eng1 = harness1.manager.engines.get(p1 as unknown as Window)!;
    const calls1: string[] = [];
    const origRestore1 = eng1.restoreAll.bind(eng1);
    const origDispose1 = eng1.dispose.bind(eng1);
    eng1.restoreAll = () => {
      calls1.push('restoreAll');
      origRestore1();
    };
    eng1.dispose = () => {
      calls1.push('dispose');
      origDispose1();
    };

    harness1.manager.cleanup();

    expect(calls1).toContain('restoreAll');
    expect(calls1).toContain('dispose');
    expect(p1.document.getElementById('c1')!.textContent).toBe('$10.00');
    expect(harness1.manager.engines.size).toBe(0);
    expect(harness1.timers.activeCount()).toBe(0);

    const pAfter = createPopupWindow('about:blank?createflags=41', 'Menu$after', '');
    pAfter.document.body.innerHTML = '<span id="cafter">$10.00</span>';
    harness1.manager.handlePopup({ m_strName: 'Menu$after', window: pAfter });
    expect(harness1.manager.engines.size).toBe(0);
    expect(pAfter.document.getElementById('cafter')!.textContent).toBe('$10.00');

    // beforeunload olayı da aynı temizliği yapmalı
    const harness2 = createHarness();
    await harness2.manager.refreshState();

    const p2 = createPopupWindow('about:blank?createflags=42', 'notificationtoasts_9', '');
    p2.document.body.innerHTML = '<span id="c2">$30.00</span>';
    harness2.manager.handlePopup({ m_strName: 'notificationtoasts_9', window: p2 });
    expect(p2.document.getElementById('c2')!.textContent).toBe('1500.00 TL');

    const eng2 = harness2.manager.engines.get(p2 as unknown as Window)!;
    const calls2: string[] = [];
    const origRestore2 = eng2.restoreAll.bind(eng2);
    const origDispose2 = eng2.dispose.bind(eng2);
    eng2.restoreAll = () => {
      calls2.push('restoreAll');
      origRestore2();
    };
    eng2.dispose = () => {
      calls2.push('dispose');
      origDispose2();
    };

    harness2.mainWin.dispatchEvent(new harness2.mainWin.Event('beforeunload'));

    expect(calls2).toContain('restoreAll');
    expect(calls2).toContain('dispose');
    expect(p2.document.getElementById('c2')!.textContent).toBe('$30.00');
    expect(harness2.manager.engines.size).toBe(0);

    harness2.manager.handlePopup({ m_strName: 'Menu$after', window: pAfter });
    expect(harness2.manager.engines.size).toBe(0);
  });

  test('cross-realm targetWindow.requestAnimationFrame ve targetWindow.cancelAnimationFrame kullanılır (globalThis değil)', async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const prevGlobalRaf = g.requestAnimationFrame;
    const prevGlobalCancel = g.cancelAnimationFrame;

    let globalRafCalls = 0;
    let globalCancelCalls = 0;
    g.requestAnimationFrame = () => {
      globalRafCalls += 1;
      return 9999;
    };
    g.cancelAnimationFrame = () => {
      globalCancelCalls += 1;
    };

    try {
      const harness = createHarness();
      await harness.manager.refreshState();

      const popupWin = createPopupWindow('about:blank?createflags=50', 'Menu$raf', '');
      const cards: string[] = [];
      for (let i = 0; i < 60; i++) {
        cards.push(`<div class="item">$${(i + 1).toFixed(2)}</div>`);
      }
      popupWin.document.body.innerHTML = cards.join('');

      const targetRafCalls: Array<{ id: number; thisIsPopup: boolean }> = [];
      const targetCancelCalls: Array<{ id: number; thisIsPopup: boolean }> = [];
      let nextFrameId = 100;

      (popupWin as unknown as Record<string, unknown>).requestAnimationFrame = function (
        this: unknown,
        _cb: FrameRequestCallback,
      ): number {
        const id = ++nextFrameId;
        targetRafCalls.push({ id, thisIsPopup: this === popupWin });
        return id;
      };
      (popupWin as unknown as Record<string, unknown>).cancelAnimationFrame = function (
        this: unknown,
        id: number,
      ): void {
        targetCancelCalls.push({ id, thisIsPopup: this === popupWin });
      };

      harness.manager.handlePopup({ m_strName: 'Menu$raf', window: popupWin });

      // start() senkron bütçe sonrası syncBudgetReset rAF'ını targetWindow üzerinden planlamalı
      expect(targetRafCalls.length).toBeGreaterThanOrEqual(1);
      expect(targetRafCalls[0]!.thisIsPopup).toBe(true);
      expect(globalRafCalls).toBe(0);

      // Dinamik DOM mutasyonu syncBudget window doluyken veya ikinci eklemede tekrar rAF planlar
      const extra = popupWin.document.createElement('div');
      extra.textContent = '$9.99';
      popupWin.document.body.appendChild(extra);
      await flushMicrotasks();

      // Popup kapatılırken planlı rAF(ler) targetWindow.cancelAnimationFrame ile iptal edilmeli
      popupWin.dispatchEvent(new popupWin.Event('unload'));

      expect(targetCancelCalls.length).toBeGreaterThanOrEqual(1);
      expect(targetCancelCalls.every((c) => c.thisIsPopup)).toBe(true);
      expect(targetCancelCalls.some((c) => targetRafCalls.some((r) => r.id === c.id))).toBe(true);
      expect(globalRafCalls).toBe(0);
      expect(globalCancelCalls).toBe(0);
    } finally {
      if (prevGlobalRaf === undefined) {
        delete g.requestAnimationFrame;
      } else {
        g.requestAnimationFrame = prevGlobalRaf;
      }
      if (prevGlobalCancel === undefined) {
        delete g.cancelAnimationFrame;
      } else {
        g.cancelAnimationFrame = prevGlobalCancel;
      }
    }
  });
});
