import { describe, expect, mock, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { Window } from 'happy-dom';
import { checkHiddenTab } from './hidden-tab';
import { convertUsdText } from '../shared/converter';

mock.module('millennium', () => ({
  MillenniumChromeDevToolsProtocol: class {},
  Millennium: {}, classMapList: [], subscribePluginConfig: () => () => {},
}));
const { buildInjectedScript, createWebkitBridge, isAllowedWebkitTarget } =
  await import('../frontend/webkit-bridge');
const { createClientUiManager } = await import('../frontend/client-ui');

const store = 'https://store.steampowered.com/';
const checkout = 'https://checkout.steampowered.com/';
const target = { type: 'page', targetId: 'tab', url: store };
const config = { rate: 10, enabled: true, showUsd: false, showOriginalUsd: false };
const state = { rate: 10, enabled: true, show_usd: false, show_original_usd: false,
  updated_at: 1, source: 'private', error: '', refreshing: false, rev: 1 };

for (const url of [checkout, 'https://sub.checkout.steampowered.com/', 'https://steamloopback.host/',
  'http://store.steampowered.com', 'about:blank', 'https://evilsteampowered.com/']) {
  test('reject ' + url, () => expect(isAllowedWebkitTarget({ ...target, url })).toBe(false));
}
for (const url of [store, store + 'app/123', 'https://steamcommunity.com/market/']) {
  test('allow only isolated page ' + url, () => {
    expect(isAllowedWebkitTarget({ ...target, url })).toBe(true);
    expect(isAllowedWebkitTarget({ ...target, url, canAccessOpener: true })).toBe(false);
    expect(isAllowedWebkitTarget({ ...target, url, type: 'worker' })).toBe(false);
  });
}

function mockCdp() {
  const calls: [string, any, string?][] = [];
  const listeners = new Map<string, Function>();
  const cdp = {
    on(name: string, fn: Function) {
      listeners.set(name, fn);
      return () => listeners.delete(name);
    },
    async send(method: string, params?: any, session?: string) {
      calls.push([method, params, session]);
      if (method === 'Target.getTargets') return { targetInfos: [target, { ...target, targetId: 'blocked', url: checkout }] };
      if (method === 'Target.attachToTarget') return { sessionId: 'session' };
      if (method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: 'script' };
    },
  };
  return { calls, listeners, cdp };
}

test('CDP registration and immediate checkout revocation', async () => {
  const { calls, listeners, cdp } = mockCdp();
  const bridge = createWebkitBridge({ cdp, host: {} });
  await bridge.start();
  expect(calls.map(c => c[0])).toEqual(['Target.getTargets', 'Target.attachToTarget',
    'Page.enable', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.evaluate']);
  expect(calls[2]).toEqual(['Page.enable', {}, 'session']);
  expect(calls[3][2]).toBe('session');
  listeners.get('Target.targetInfoChanged')!({ targetInfo: { ...target, url: checkout } });
  expect(calls.slice(5)).toEqual([
    ['Page.removeScriptToEvaluateOnNewDocument', { identifier: 'script' }, 'session'],
    ['Target.detachFromTarget', { sessionId: 'session' }, undefined],
  ]);
  expect(bridge.attachedTargets.size).toBe(0);
  await bridge.cleanup();
});

test('client applyState pushes only primitives and cleanup releases the session', async () => {
  const { calls, listeners, cdp } = mockCdp();
  const host = { addEventListener: mock(() => {}), removeEventListener: mock(() => {}) };
  const bridge = createWebkitBridge({ cdp, host });
  await bridge.start();
  expect(listeners.size).toBe(4);
  const client = createClientUiManager({ onStateChange: s => void bridge.updateState(s) });
  client.applyState({ ...state, show_usd: true, show_original_usd: true });
  const push = calls.at(-1)!;
  expect(push[0]).toBe('Runtime.evaluate');
  expect(push[2]).toBe('session');
  const received: unknown[] = [];
  runInNewContext(push[1].expression, { window: { __STEAM_TRY_BRIDGE__: {
    pushConfig: (value: unknown) => received.push(value),
  } } });
  expect(received).toEqual([{ ...config, showUsd: true, showOriginalUsd: true }]);
  await Bun.sleep(0);
  client.cleanup();
  await bridge.cleanup();
  expect(listeners.size).toBe(0);
  expect(host.removeEventListener.mock.calls).toEqual(host.addEventListener.mock.calls);
  expect(calls.slice(-3).map(c => c[0])).toEqual(['Runtime.evaluate',
    'Page.removeScriptToEvaluateOnNewDocument', 'Target.detachFromTarget']);
  expect(calls.at(-3)![1].expression).toContain('.dispose()');
  for (const forbidden of ['Target.setDiscoverTargets', 'Runtime.enable']) {
    expect(calls.map(c => c[0])).not.toContain(forbidden);
  }
});

function readBundle() {
  const root = join(import.meta.dir, '..');
  const bin = join(root, 'node_modules/.bin', process.platform === 'win32' ? 'starlight.exe' : 'starlight');
  const star = 'dist/com.kspinfps.steam-try.star';
  if (!existsSync(join(root, star))) {
    expect(Bun.spawnSync(['bun', 'run', 'build:release'], { cwd: root }).exitCode).toBe(0);
  }
  const result = Bun.spawnSync([bin, '-i', star, '-q', 'frontend:bundle.js'], { cwd: root });
  expect(result.exitCode).toBe(0);
  return result.stdout.toString();
}

// Run the actual release entry point and capture the script sent to CDP.
async function packedScript() {
  const bundle = readBundle();
  const { cdp, calls } = mockCdp();
  const noop = () => {};
  const window = {
    addEventListener: noop, removeEventListener: noop,
    MILLENNIUM_API: {
      ffi: () => async () => state, definePlugin: (fn: Function) => fn,
      MillenniumChromeDevToolsProtocol: class { constructor() { return cdp; } },
      Millennium: {}, classMapList: [], subscribePluginConfig: () => noop,
    },
    SP_JSX_FACTORY: { jsx: () => ({}) }, SP_REACT: {},
    MILLENNIUM_SIDEBAR_NAVIGATION_PANELS: {} as Record<string, any>,
  };
  await runInNewContext(bundle, { window, URL, setTimeout: noop, clearTimeout: noop,
    setInterval: noop, clearInterval: noop, MILLENNIUM_BACKEND_IPC: { postMessage: noop } });
  await Bun.sleep(0);
  const script = calls.findLast(c => c[0] === 'Page.addScriptToEvaluateOnNewDocument')?.[1].source;
  window.MILLENNIUM_SIDEBAR_NAVIGATION_PANELS['com.kspinfps.steam-try'].onDismount();
  expect(typeof script).toBe('string');
  return script;
}

test('release plugin config injection and CDP API', () => {
  const bundle = readBundle();
  const id = bundle.match(/const (\w+)=[`'"]com\.kspinfps\.steam-try[`'"]/)!;
  expect(id).toBeTruthy();
  for (const [name, count] of [['subscribePluginConfig', 1], ['usePluginConfig', 4]] as const) {
    expect(bundle.split('.' + name + ')(' + id[1] + ',').length - 1).toBe(count);
  }
  expect(bundle).toContain('MillenniumChromeDevToolsProtocol');
  expect(bundle).not.toMatch(/\bChromeDevToolsProtocol\b|Target\.setDiscoverTargets|Runtime\.enable/);
});

const card = '$49.99 $39.99 USD';
const samples = [card, 'USD 39.99', '$19.99\u202fUSD', '$19.99\u2009USD',
  'CAD $10', 'CA$10', 'AUD $10', 'NZD $10', 'HKD $10', 'SGD $10', 'MXN $10',
  'USDT 39.99', 'AUD 39.99', 'Free', '100%', '$10 CAD', '$10.00 AUD', 'cad $10.99',
  '$10', 'US$ 19.99', '$1,234.56', '$0.03', '$10.5', '$10.999', '$10M', 'USD 10',
  'USD 39.99 CAD', 'USD\u200939.99', 'CAD $10 and $5.00', 'Sale $10', 'R$10.00'];

for (const mode of ['source', 'release']) {
  describe(mode, () => {
    let script: string;
    const inject = async (window: Window) => {
      script ??= mode === 'source' ? buildInjectedScript(config) : await packedScript();
      runInNewContext(script, { window, document: window.document });
      return (window as any).__STEAM_TRY_BRIDGE__;
    };

    for (const scenario of ['drain', 'switch'] as const) {
      test('hidden tab without animation frames: ' + scenario, async () => {
        script ??= mode === 'source' ? buildInjectedScript(config) : await packedScript();
        const window = new Window({ url: store });
        try {
          checkHiddenTab(window, () => {
            runInNewContext(script, { window, document: window.document });
            return (window as any).__STEAM_TRY_BRIDGE__;
          }, scenario);
        } finally {
          window.close();
        }
      });
    }

    test('drained queue releases detached cards and empty price containers', async () => {
      const w = new Window({ url: store });
      try {
        const { body } = w.document;
        script ??= mode === 'source' ? buildInjectedScript(config) : await packedScript();
        // Expose closure state only in this VM, without relying on GC timing.
        const probe = script.replace('var styled = new Map();',
          'var styled = new Map(); window.counts = () => [styled.size, tracked.size];');
        runInNewContext(probe, { window: w, document: w.document });
        const bridge = (w as any).__STEAM_TRY_BRIDGE__;
        bridge.pushConfig({ ...config, showUsd: true });
        const cards = Array.from({ length: 300 }, () => {
          const el = w.document.createElement('div');
          el.textContent = '$10.00';
          return el;
        });
        body.append(...cards);
        await w.happyDOM.waitUntilComplete();
        expect((w as any).counts()).toEqual([300, 300]);
        expect(cards[0].classList.contains('steam-try')).toBe(true);

        cards[0].replaceChildren();
        for (const el of cards.slice(1)) el.remove();
        body.append(w.document.createElement('div'));
        await w.happyDOM.waitUntilComplete();
        expect((w as any).counts()).toEqual([0, 0]);
        expect(cards[0].classList.contains('steam-try')).toBe(false);
        expect(w.document.getElementById('millennium-steam-try-style')).toBeNull();

        body.append(cards[1]);
        await w.happyDOM.waitUntilComplete();
        expect((w as any).counts()).toEqual([1, 1]);
        expect(cards[1].classList.contains('steam-try')).toBe(true);
        cards[1].remove();
        bridge.pushConfig({ ...config, showUsd: true, rate: 11 });
        expect((w as any).counts()).toEqual([0, 0]);
        bridge.dispose();
      } finally { await w.happyDOM.close(); }
    });

    test('winter sale, disable, re-enable and dispose', async () => {
      const w = new Window({ url: store });
      try {
        const { body, documentElement } = w.document;
        body.textContent = card;
        const bridge = await inject(w);
        await w.happyDOM.waitUntilComplete();
        expect(documentElement.dataset.steamTryOwner).toBe('cdp-bridge');
        expect(body.textContent).toBe('499.90 TL 399.90 TL');
        bridge.pushConfig({ ...config, enabled: false });
        expect(body.textContent).toBe(card);
        bridge.pushConfig(config);
        await w.happyDOM.waitUntilComplete();
        expect(body.textContent).toBe('499.90 TL 399.90 TL');
        bridge.dispose();
        expect(body.textContent).toBe(card);
        expect(documentElement.dataset.steamTryOwner).toBeUndefined();
      } finally { await w.happyDOM.close(); }
    });

    for (const url of [checkout, store]) {
      test('no DOM mutation on ' + url + (url === store ? ' with preload' : ''), async () => {
        const w = new Window({ url });
        try {
          const root = w.document.documentElement;
          w.document.body.textContent = card;
          if (url === store) root.dataset.steamTryOwner = 'webkit-preload';
          const changed = mock(() => {});
          const observer = new w.MutationObserver(changed);
          observer.observe(root, { subtree: true, attributes: true, characterData: true, childList: true });
          expect(await inject(w)).toBeUndefined();
          await w.happyDOM.waitUntilComplete();
          expect(changed).not.toHaveBeenCalled();
          expect(observer.takeRecords()).toHaveLength(0);
        } finally { await w.happyDOM.close(); }
      });
    }

    test('converter parity with and without integer context and USD labels', async () => {
      const w = new Window({ url: store });
      try {
        const rows = [true, false].flatMap(allowIntegerPrices => samples.map(text => {
          const el = w.document.createElement('div');
          if (allowIntegerPrices) el.className = 'price';
          el.textContent = text;
          w.document.body.append(el);
          return { el, text, allowIntegerPrices };
        }));
        const bridge = await inject(w);
        for (const showUsd of [false, true]) {
          bridge.pushConfig({ ...config, showUsd });
          await w.happyDOM.waitUntilComplete();
          for (const { el, text, allowIntegerPrices } of rows) {
            expect(el.textContent).toBe(convertUsdText(text, 10, { showUsd, allowIntegerPrices }) ?? text);
          }
        }
        bridge.dispose();
      } finally { await w.happyDOM.close(); }
    });

    for (const pseudo of ['::before', '::after']) {
      test('showOriginalUsd ' + pseudo, async () => {
        const w = new Window({ url: store });
        try {
          w.document.body.textContent = '$10.00';
          w.getComputedStyle = ((el, selector) => selector === pseudo
            ? { content: '""', position: 'absolute', height: '2px' } : {}) as typeof w.getComputedStyle;
          const bridge = await inject(w);
          for (const showOriginalUsd of [true, false]) {
            bridge.pushConfig({ ...config, showOriginalUsd });
            await w.happyDOM.waitUntilComplete();
            expect(w.document.body.textContent).toBe(showOriginalUsd ? '$10.00' : '100.00 TL');
          }
          bridge.dispose();
        } finally { await w.happyDOM.close(); }
      });
    }

    test('hover title: added, never overwrites a foreign title, cleaned by disable and dispose', async () => {
      const w = new Window({ url: store });
      try {
        w.document.body.innerHTML = '<span id="a">$29.99</span><span id="b" title="Steam own">$5.00</span>' +
          '<span id="m">Starting at: $0.03 USD</span><span id="g" class="price">$100.00</span>';
        const bridge = await inject(w);
        await w.happyDOM.waitUntilComplete();
        const el = (id: string) => w.document.getElementById(id)!;
        expect(el('a').textContent).toBe('299.90 TL');
        expect(el('a').getAttribute('title')).toBe('$29.99 (1$ = 10.00 TL)');
        expect(el('b').getAttribute('title')).toBe('Steam own');
        expect(el('m').textContent).toBe('Starting at: 0.30 TL');
        expect(el('m').getAttribute('title')).toBe('$0.03 (1$ = 10.00 TL)');
        expect(el('g').textContent).toBe('1000.00 TL');
        bridge.pushConfig({ ...config, showUsd: true, rate: 20 });
        await w.happyDOM.waitUntilComplete();
        expect(el('a').textContent).toBe('29.99$ (599.80 TL)');
        expect(el('a').getAttribute('title')).toBe('$29.99 (1$ = 20.00 TL)');
        bridge.pushConfig({ ...config, rate: 20, enabled: false });
        expect(w.document.querySelectorAll('[title]').length).toBe(1);
        expect(el('b').getAttribute('title')).toBe('Steam own');
        bridge.pushConfig({ ...config, rate: 20 });
        await w.happyDOM.waitUntilComplete();
        expect(w.document.querySelectorAll('[title]').length).toBe(4);
        bridge.dispose();
        expect(w.document.querySelectorAll('[title]').length).toBe(1);
        expect(el('b').getAttribute('title')).toBe('Steam own');
        expect(el('a').textContent).toBe('$29.99');
      } finally { await w.happyDOM.close(); }
    });

    test('showUsd false with <256 cards: emptied card loses stale title, removed cards leave titled map', async () => {
      const w = new Window({ url: store });
      try {
        script ??= mode === 'source' ? buildInjectedScript(config) : await packedScript();
        const probe = script.replace('var titled = new Map();',
          'var titled = new Map(); window.titledSize = () => titled.size;');
        runInNewContext(probe, { window: w, document: w.document });
        const bridge = (w as any).__STEAM_TRY_BRIDGE__;
        bridge.pushConfig({ ...config, showUsd: false });
        const cards = Array.from({ length: 3 }, () => {
          const el = w.document.createElement('div');
          el.textContent = '$10.00';
          return el;
        });
        w.document.body.append(...cards);
        await w.happyDOM.waitUntilComplete();
        expect((w as any).titledSize()).toBe(3);
        expect(cards.every((c) => c.hasAttribute('title'))).toBe(true);

        cards[0].replaceChildren();
        await w.happyDOM.waitUntilComplete();
        expect(cards[0].hasAttribute('title')).toBe(false);
        expect((w as any).titledSize()).toBe(2);

        cards[1].remove();
        cards[2].remove();
        await w.happyDOM.waitUntilComplete();
        expect((w as any).titledSize()).toBe(0);
        bridge.dispose();
      } finally { await w.happyDOM.close(); }
    });

    test('showOriginalUsd: static selector skips getComputedStyle; oversized containers never probed', async () => {
      const w = new Window({ url: store });
      try {
        w.document.body.innerHTML = '<s id="o">$20.00</s><p id="l">' + 'x'.repeat(400) + ' $7.00</p>';
        let calls = 0;
        w.getComputedStyle = (() => { calls++; return {}; }) as unknown as typeof w.getComputedStyle;
        const bridge = await inject(w);
        bridge.pushConfig({ ...config, showOriginalUsd: true });
        await w.happyDOM.waitUntilComplete();
        expect(w.document.getElementById('o')!.textContent).toBe('$20.00');
        expect(w.document.getElementById('l')!.textContent).toContain('70.00 TL');
        expect(calls).toBe(0);
        bridge.dispose();
      } finally { await w.happyDOM.close(); }
    });
  });
}

test('same-URL targetInfoChanged is not re-injected; navigation syncs once; checkout revokes at once', async () => {
  const { calls, listeners, cdp } = mockCdp();
  const bridge = createWebkitBridge({ cdp, host: {} });
  await bridge.start();
  const changed = listeners.get('Target.targetInfoChanged')!;
  const before = calls.length;
  for (let i = 0; i < 5; i++) changed({ targetInfo: { ...target } });
  changed({ targetInfo: { ...target, url: store + '#section' } });
  await Bun.sleep(0);
  expect(calls.length).toBe(before);
  expect(bridge.attachedTargets.size).toBe(1);

  changed({ targetInfo: { ...target, url: store + 'app/123' } });
  changed({ targetInfo: { ...target, url: store + 'app/123' } });
  await Bun.sleep(0);
  const evaluates = calls.slice(before).filter(c => c[0] === 'Runtime.evaluate');
  expect(evaluates).toHaveLength(1);
  expect(calls.slice(before).filter(c => c[0] === 'Page.addScriptToEvaluateOnNewDocument')).toHaveLength(0);

  const mark = calls.length;
  changed({ targetInfo: { ...target, url: checkout } });
  expect(calls.slice(mark).map(c => c[0])).toEqual([
    'Page.removeScriptToEvaluateOnNewDocument', 'Target.detachFromTarget']);
  expect(bridge.attachedTargets.size).toBe(0);
  changed({ targetInfo: { ...target, url: checkout } });
  expect(calls.length).toBe(mark + 2);
  await bridge.cleanup();
});