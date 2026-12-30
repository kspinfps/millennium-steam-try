import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { checkHiddenTab } from './hidden-tab';
import {
  DEFAULT_SYNC_BUDGET_MS,
  STEAM_TRY_CLASS,
  STYLE_ELEMENT_ID,
  SteamTryDomEngine,
} from '../webview/converter';

const RATE = 34.5;

function waitForMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

describe('SteamTryDomEngine — happy-dom DOM ve performans testleri', () => {
  let win: Window;
  let doc: Document;
  let engine: SteamTryDomEngine | null = null;
  let prevMutationObserver: typeof globalThis.MutationObserver | undefined;
  let prevRaf: typeof globalThis.requestAnimationFrame | undefined;
  let prevCancelRaf: typeof globalThis.cancelAnimationFrame | undefined;

  beforeEach(() => {
    win = new Window({ url: 'https://store.steampowered.com/' });
    doc = win.document as unknown as Document;

    prevMutationObserver = globalThis.MutationObserver;
    prevRaf = globalThis.requestAnimationFrame;
    prevCancelRaf = globalThis.cancelAnimationFrame;

    globalThis.MutationObserver = win.MutationObserver as unknown as typeof MutationObserver;
    globalThis.requestAnimationFrame = win.requestAnimationFrame.bind(
      win,
    ) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = win.cancelAnimationFrame.bind(
      win,
    ) as unknown as typeof cancelAnimationFrame;
  });

  for (const scenario of ['drain', 'switch'] as const) {
    test('hidden tab without animation frames: ' + scenario, () => {
      checkHiddenTab(win, () => {
        engine = new SteamTryDomEngine({ doc, config: { rate: 10 } });
        engine.start();
        return engine;
      }, scenario);
    });
  }

  afterEach(() => {
    if (engine) {
      engine.dispose();
      engine = null;
    }
    if (prevMutationObserver === undefined) {
      delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
    } else {
      globalThis.MutationObserver = prevMutationObserver;
    }
    if (prevRaf === undefined) {
      delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    } else {
      globalThis.requestAnimationFrame = prevRaf;
    }
    if (prevCancelRaf === undefined) {
      delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
    } else {
      globalThis.cancelAnimationFrame = prevCancelRaf;
    }
    win.close();
  });

  test('child DOM korunumu: span, svg ve click event listener referansları bozulmaz', () => {
    doc.body.innerHTML = `
      <div id="price-box" class="discount_final_price">
        <span class="price-icon"><svg viewBox="0 0 16 16"><path d="M2 2h12v12H2z"></path></svg></span>
        <span class="price-label">$19.99</span>
      </div>
    `;

    const priceBox = doc.getElementById('price-box')!;
    const prevFirstChild = priceBox.firstElementChild;
    const labelSpan = priceBox.querySelector('.price-label')!;
    const svgEl = priceBox.querySelector('svg')!;

    let clicks = 0;
    priceBox.addEventListener('click', () => {
      clicks += 1;
    });
    labelSpan.addEventListener('click', () => {
      clicks += 10;
    });

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();
    engine.flushSync();

    expect(labelSpan.textContent).toBe('689.65 TL');
    expect(priceBox.firstElementChild).toBe(prevFirstChild);
    expect(priceBox.querySelector('svg')).toBe(svgEl);

    labelSpan.dispatchEvent(new win.MouseEvent('click', { bubbles: true }) as unknown as Event);
    expect(clicks).toBe(11);
  });

  test('hariç tutulan etiketler ve Steam topluluk/kullanıcı alanları dönüştürülmez', () => {
    doc.body.innerHTML = `
      <input id="inp" type="text" value="$19.99" />
      <textarea id="ta">$19.99</textarea>
      <script id="scr">const price = "$19.99";</script>
      <style id="sty">.x::after { content: "$19.99"; }</style>
      <code id="cd">$19.99</code>
      <pre id="pr">$19.99</pre>
      <div id="ce" contenteditable="true">$19.99</div>
      <span class="account_name">$19.99</span>
      <span class="persona_name">$19.99</span>
      <div class="commentthread_comment_text"><span>$19.99</span></div>
      <div class="review_box"><div class="content"><p>$19.99</p></div></div>
      <div class="forum_op"><span>$19.99</span></div>
      <div id="valid" class="game_purchase_price price">$19.99</div>
    `;

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();
    engine.flushSync();

    expect((doc.getElementById('inp') as HTMLInputElement).value).toBe('$19.99');
    expect((doc.getElementById('ta') as HTMLTextAreaElement).value).toBe('$19.99');
    expect(doc.getElementById('ta')!.textContent).toBe('$19.99');
    expect(doc.getElementById('scr')!.textContent).toBe('const price = "$19.99";');
    expect(doc.getElementById('sty')!.textContent).toBe('.x::after { content: "$19.99"; }');
    expect(doc.getElementById('cd')!.textContent).toBe('$19.99');
    expect(doc.getElementById('pr')!.textContent).toBe('$19.99');
    expect(doc.getElementById('ce')!.textContent).toBe('$19.99');
    expect(doc.querySelector('.account_name')!.textContent).toBe('$19.99');
    expect(doc.querySelector('.persona_name')!.textContent).toBe('$19.99');
    expect(doc.querySelector('.commentthread_comment_text span')!.textContent).toBe('$19.99');
    expect(doc.querySelector('.review_box .content p')!.textContent).toBe('$19.99');
    expect(doc.querySelector('.forum_op span')!.textContent).toBe('$19.99');
    expect(doc.getElementById('valid')!.textContent).toBe('689.65 TL');
  });

  test('showOriginalUsd false iken indirimsiz fiyatları çevirir, true iken USD ye döndürür', () => {
    doc.body.innerHTML = `
      <div class="discount_prices">
        <div class="discount_original_price">$49.99</div>
        <div class="StoreOriginalPrice_1abc">$29.99</div>
        <s id="strike-price">$19.99</s>
        <del id="del-price">$9.99</del>
        <div class="discount_final_price">$10.00</div>
      </div>
    `;

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();
    engine.flushSync();

    expect(doc.querySelector('.discount_original_price')!.textContent).toBe('1724.65 TL');
    expect(doc.querySelector('[class*="StoreOriginalPrice"]')!.textContent).toBe('1034.65 TL');
    expect(doc.getElementById('strike-price')!.textContent).toBe('689.65 TL');
    expect(doc.getElementById('del-price')!.textContent).toBe('344.66 TL');
    expect(doc.querySelector('.discount_final_price')!.textContent).toBe('345.00 TL');

    engine.updateConfig({ showOriginalUsd: true });

    expect(doc.querySelector('.discount_original_price')!.textContent).toBe('$49.99');
    expect(doc.querySelector('[class*="StoreOriginalPrice"]')!.textContent).toBe('$29.99');
    expect(doc.getElementById('strike-price')!.textContent).toBe('$19.99');
    expect(doc.getElementById('del-price')!.textContent).toBe('$9.99');
    expect(doc.querySelector('.discount_final_price')!.textContent).toBe('345.00 TL');

    engine.updateConfig({ showOriginalUsd: false });
    engine.flushSync();

    expect(doc.querySelector('.discount_original_price')!.textContent).toBe('1724.65 TL');
    expect(doc.getElementById('strike-price')!.textContent).toBe('689.65 TL');
  });

  test('showUsd açılıp kapatıldığında .steam-try sınıfı ve #millennium-steam-try-style etiketi yönetilir', () => {
    doc.body.innerHTML = `<div id="p" class="discount_final_price">$10.00</div>`;
    const priceEl = doc.getElementById('p')!;

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();
    engine.flushSync();

    expect(priceEl.textContent).toBe('345.00 TL');
    expect(priceEl.classList.contains(STEAM_TRY_CLASS)).toBe(false);
    expect(doc.getElementById(STYLE_ELEMENT_ID)).toBeNull();

    engine.updateConfig({ showUsd: true });
    expect(priceEl.textContent).toBe('10.00$ (345.00 TL)');
    expect(priceEl.classList.contains(STEAM_TRY_CLASS)).toBe(true);
    const styleEl = doc.getElementById(STYLE_ELEMENT_ID);
    expect(styleEl).not.toBeNull();
    expect(styleEl!.tagName.toUpperCase()).toBe('STYLE');

    engine.updateConfig({ showUsd: false });
    expect(priceEl.textContent).toBe('345.00 TL');
    expect(priceEl.classList.contains(STEAM_TRY_CLASS)).toBe(false);
    expect(doc.getElementById(STYLE_ELEMENT_ID)).toBeNull();
  });

  test('dinamik React metin güncellemesi çift çeviri yapmaz ve enabled: false orijinale döndürür', async () => {
    doc.body.innerHTML = `<div id="react-price" class="price">$10.00</div>`;
    const priceEl = doc.getElementById('react-price')!;
    const textNode = priceEl.firstChild as Text;

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();
    engine.flushSync();

    expect(priceEl.textContent).toBe('345.00 TL');

    // React / Steam dinamik olarak aynı Text düğümünün değerini güncelliyor
    textNode.nodeValue = '$20.00';
    await waitForMicrotasks();
    engine.flushSync();

    expect(priceEl.textContent).toBe('690.00 TL');

    // Eklenti kapatıldığında son gerçek USD değerine ($20.00) eksiksiz döner
    engine.updateConfig({ enabled: false });
    expect(priceEl.textContent).toBe('$20.00');

    // Tekrar açıldığında yeniden çevirir
    engine.updateConfig({ enabled: true });
    engine.flushSync();
    expect(priceEl.textContent).toBe('690.00 TL');
  });

  test('Sıfır-FPS kare bütçesi: 2.000 fiyat kartını bloklamadan işler ve tümünü TL ye çevirir', () => {
    const cardsHtml: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const dollars = ((i % 90) + 10).toFixed(2);
      cardsHtml.push(
        `<div class="store_card" data-idx="${i}">` +
          `<span class="title">Game #${i}</span>` +
          `<span class="discount_final_price">$${dollars}</span>` +
        `</div>`,
      );
    }
    doc.body.innerHTML = `<div id="catalog">${cardsHtml.join('')}</div>`;

    if (typeof Bun !== 'undefined' && typeof Bun.gc === 'function') {
      Bun.gc(true);
    }

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      frameBudgetMs: 4,
      syncBudgetMs: DEFAULT_SYNC_BUDGET_MS,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });

    // İlk senkron mikro-bütçe dilimi (<= 3 ms) + kalan karelerin 4 ms kare bütçesiyle akışını ölç.
    // Tek bir OS/GC duraksaması max'ı şişirebildiği için medyan ve p90 kullanılır.
    let frames = 0;
    const frameTimes: number[] = [];

    const startT0 = performance.now();
    engine.start();
    const startElapsed = performance.now() - startT0;
    frames += 1;
    frameTimes.push(startElapsed);

    while (engine.getPendingCount() > 0 && frames <= 5000) {
      const t0 = performance.now();
      const done = engine.flushBudget(4);
      const elapsed = performance.now() - t0;
      frames += 1;
      frameTimes.push(elapsed);
      if (done) {
        break;
      }
    }

    const sorted = [...frameTimes].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const p90 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] ?? 0;
    console.info(
      `[frame-budget] frames=${frames} median=${median.toFixed(3)} p90=${p90.toFixed(3)}`,
    );

    expect(frames).toBeGreaterThan(1);
    expect(median).toBeLessThan(15);
    expect(p90).toBeLessThan(25);

    const priceNodes = doc.querySelectorAll('.discount_final_price');
    expect(priceNodes.length).toBe(2000);
    for (let i = 0; i < 2000; i++) {
      const usd = Number(((i % 90) + 10).toFixed(2));
      const expected = `${(usd * RATE).toFixed(2)} TL`;
      expect(priceNodes[i]!.textContent).toBe(expected);
    }

    // Küçük kare bütçesiyle (0.2 ms, saf manuel/rAF modu) kesinlikle birden fazla kareye bölündüğünü doğrula
    engine.dispose();
    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      frameBudgetMs: 4,
      syncBudgetMs: 0,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();

    let slicedFrames = 0;
    while (!engine.flushBudget(0.2)) {
      slicedFrames += 1;
      if (slicedFrames > 5000) {
        break;
      }
    }
    slicedFrames += 1;
    expect(slicedFrames).toBeGreaterThan(1);

    for (let i = 0; i < 2000; i++) {
      const usd = Number(((i % 90) + 10).toFixed(2));
      const expected = `${(usd * RATE).toFixed(2)} TL`;
      expect(priceNodes[i]!.textContent).toBe(expected);
    }
  });

  test('kopuk activeWalker.currentNode ve kopuk walkerRoot senaryolarını hatasız işler', () => {
    const cardsHtml: string[] = [];
    for (let i = 0; i < 200; i++) {
      const dollars = ((i % 90) + 10).toFixed(2);
      cardsHtml.push(
        `<div class="price-card" data-idx="${i}"><span class="discount_final_price">$${dollars}</span></div>`,
      );
    }
    doc.body.innerHTML = `<div id="cards-container">${cardsHtml.join('')}</div>`;

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      frameBudgetMs: 4,
      syncBudgetMs: 0,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();

    const firstDone = engine.flushBudget(0.01);
    expect(firstDone).toBe(false);

    // O an işlenen (son dönüştürülen) kartı veya ilk kartı DOM'dan kaldır → activeWalker.currentNode kopuk olur
    const initialCards = Array.from(doc.querySelectorAll('#cards-container .price-card'));
    let removedCard = initialCards[0]!;
    for (let i = initialCards.length - 1; i >= 0; i--) {
      const txt = initialCards[i]!.textContent ?? '';
      if (txt.endsWith(' TL')) {
        removedCard = initialCards[i]!;
        break;
      }
    }
    removedCard.remove();

    let guard = 0;
    while (!engine.flushBudget(4)) {
      guard += 1;
      if (guard > 2000) {
        break;
      }
    }
    expect(guard).toBeLessThan(2000);
    expect(engine.getPendingCount()).toBe(0);

    const remainingCards = doc.querySelectorAll('#cards-container .price-card');
    expect(remainingCards.length).toBe(199);
    for (let i = 0; i < remainingCards.length; i++) {
      const card = remainingCards[i]!;
      const idx = Number(card.getAttribute('data-idx'));
      const usd = Number(((idx % 90) + 10).toFixed(2));
      const expected = `${(usd * RATE).toFixed(2)} TL`;
      expect(card.querySelector('.discount_final_price')!.textContent).toBe(expected);
    }

    // Kopuk walkerRoot (tüm kapsayıcının yürüyüş ortasında kaldırılması) hatasız atlanmalı
    const removableContainer = doc.createElement('div');
    removableContainer.id = 'removable-container';
    removableContainer.innerHTML = cardsHtml.join('');
    doc.body.appendChild(removableContainer);

    const rootEngine = new SteamTryDomEngine({
      document: doc,
      root: removableContainer,
      frameBudgetMs: 4,
      syncBudgetMs: 0,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    rootEngine.start();

    const rootPartial = rootEngine.flushBudget(0.01);
    expect(rootPartial).toBe(false);

    removableContainer.remove();

    let rootFinished = false;
    expect(() => {
      rootFinished = rootEngine.flushBudget(4);
    }).not.toThrow();
    expect(rootFinished).toBe(true);
    expect(rootEngine.getPendingCount()).toBe(0);
    rootEngine.dispose();
  });

  test('mükerrer WeakRef birikmesini önler ve showUsd: true kopuk öğeleri flushBudget sonrası temizler', async () => {
    doc.body.innerHTML = `
      <div id="cycle-price" class="price">$10.00</div>
      <div id="styled-parent" class="price">$10.00</div>
      <div id="removed-el" class="price">$20.00</div>
    `;

    const cycleEl = doc.getElementById('cycle-price')!;
    const cycleText = cycleEl.firstChild as Text;

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();
    engine.flushSync();

    const initialTracked = engine.getTrackedCount();
    expect(initialTracked).toBe(3);
    expect(cycleEl.textContent).toBe('345.00 TL');

    for (let i = 0; i < 4; i++) {
      cycleText.nodeValue = 'Free';
      await waitForMicrotasks();
      engine.flushSync();
      expect(cycleEl.textContent).toBe('Free');

      cycleText.nodeValue = '$10.00';
      await waitForMicrotasks();
      engine.flushSync();
      expect(cycleEl.textContent).toBe('345.00 TL');
      expect(engine.getTrackedCount()).toBe(initialTracked);
    }

    // showUsd: true modunda koparılan düğüm ve öğe flushBudget sonrası temizlenmeli
    engine.updateConfig({ showUsd: true });
    const styledParent = doc.getElementById('styled-parent')!;
    const removedEl = doc.getElementById('removed-el')!;
    expect(styledParent.classList.contains(STEAM_TRY_CLASS)).toBe(true);
    expect(removedEl.classList.contains(STEAM_TRY_CLASS)).toBe(true);
    expect(styledParent.textContent).toBe('10.00$ (345.00 TL)');
    expect(removedEl.textContent).toBe('20.00$ (690.00 TL)');

    // 1) Kapsayıcı DOM'da kalıp içindeki Text düğümü koparılınca .steam-try sınıfı kaldırılır
    styledParent.firstChild!.remove();
    // 2) Tüm öğe DOM'dan koparılınca styledElementCounts kaydı silinir
    removedEl.remove();

    expect(engine.flushBudget(4)).toBe(true);
    expect(styledParent.classList.contains(STEAM_TRY_CLASS)).toBe(false);

    const internalCounts = (
      engine as unknown as { styledElementCounts: Map<Element, Set<Text>> }
    ).styledElementCounts;
    expect(internalCounts.has(styledParent)).toBe(false);
    expect(internalCounts.has(removedEl)).toBe(false);
    expect(internalCounts.size).toBe(1); // Yalnızca hala bağlı olan #cycle-price kalmalı
  });

  test('showUsd false ve <256 kart: boşaltılan kartın bayat title i temizlenir, koparılan kartlar ownedTitles den düşer', async () => {
    doc.body.innerHTML = '<div class="c">$10.00</div><div class="c">$20.00</div><div class="c">$30.00</div>';
    const cards = Array.from(doc.querySelectorAll('.c')) as HTMLElement[];
    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();
    engine.flushSync();
    const owned = (engine as unknown as { ownedTitles: Map<Element, unknown> }).ownedTitles;
    expect(owned.size).toBe(3);
    expect(cards.every((c) => c.hasAttribute('title'))).toBe(true);

    cards[0].replaceChildren();
    await waitForMicrotasks();
    expect(cards[0].hasAttribute('title')).toBe(false);
    expect(owned.has(cards[0])).toBe(false);

    cards[1].remove();
    cards[2].remove();
    await waitForMicrotasks();
    expect(owned.size).toBe(0);
  });

  test('engine.start() sonrası rAF beklemeden normal sayfadaki fiyatları anında senkron TL ye çevirir', () => {
    doc.body.innerHTML = `
      <div class="store_page">
        <span id="p1" class="discount_final_price">$19.99</span>
        <span id="p2" class="game_purchase_price">$10.00 USD</span>
        <span id="p3" class="price">$5.00</span>
      </div>
    `;

    // rAF callback'lerini hiç çalıştırmadan kuyrukta tut (0-frame flash garantisi testi)
    const pendingRafs: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback): number => {
      pendingRafs.push(cb);
      return pendingRafs.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();

    // rAF hiç çalışmadan ve flushSync çağrılmadan fiyatlar anında TL olmalı
    expect(engine.getPendingCount()).toBe(0);
    expect(doc.getElementById('p1')!.textContent).toBe('689.65 TL');
    expect(doc.getElementById('p2')!.textContent).toBe('345.00 TL');
    expect(doc.getElementById('p3')!.textContent).toBe('172.50 TL');
  });

  test('MutationObserver ile eklenen yeni fiyat kartını rAF tetiklenmeden önce microtask sonunda anında TL ye çevirir', async () => {
    doc.body.innerHTML = `<div id="spa-feed"></div>`;
    const feed = doc.getElementById('spa-feed')!;

    // rAF callback'lerini hiç çalıştırma
    const pendingRafs: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback): number => {
      pendingRafs.push(cb);
      return pendingRafs.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

    engine = new SteamTryDomEngine({
      document: doc,
      root: doc.body,
      config: { rate: RATE, enabled: true, showUsd: false, showOriginalUsd: false },
    });
    engine.start();

    // SPA / AJAX ile yeni fiyat kartı ekleniyor
    const card = doc.createElement('div');
    card.className = 'store_card';
    card.innerHTML = `<span id="spa-price" class="discount_final_price">$10.00</span>`;
    feed.appendChild(card);

    // Yalnızca MutationObserver microtask'inin çalışmasını bekle (rAF hiç çalıştırılmadı)
    await waitForMicrotasks();

    expect(doc.getElementById('spa-price')!.textContent).toBe('345.00 TL');
    expect(engine.getPendingCount()).toBe(0);

    // Aynı düğüm üzerinde dinamik metin (characterData) güncellemesi de rAF öncesi anında dönmeli
    const priceText = doc.getElementById('spa-price')!.firstChild as Text;
    priceText.nodeValue = '$20.00';
    await waitForMicrotasks();

    expect(doc.getElementById('spa-price')!.textContent).toBe('690.00 TL');
    expect(engine.getPendingCount()).toBe(0);
  });
  for (const pseudo of ['::before', '::after']) {
    test('showOriginalUsd follows an absolute strike drawn by ' + pseudo, () => {
      doc.body.innerHTML = '<span>$10.00</span>';
      win.getComputedStyle = ((el, selector) => selector === pseudo
        ? { content: '""', position: 'absolute', borderTopWidth: '1px' } : {}) as typeof win.getComputedStyle;
      engine = new SteamTryDomEngine({ doc, targetWindow: doc.defaultView!,
        config: { rate: RATE, enabled: true, showOriginalUsd: true } });
      engine.start();
      for (const showOriginalUsd of [true, false, true]) {
        engine.updateConfig({ showOriginalUsd });
        engine.flushSync();
        expect(doc.body.textContent).toBe(showOriginalUsd ? '$10.00' : '345.00 TL');
      }
    });
  }

  describe('v1.3.0 hover title', () => {
    const start = (config: Record<string, unknown> = {}) => {
      engine = new SteamTryDomEngine({ doc, targetWindow: doc.defaultView!,
        config: { rate: RATE, enabled: true, ...config } });
      engine.start();
      engine.flushSync();
      return engine;
    };

    test('adds an original USD + rate title, with and without showUsd', () => {
      doc.body.innerHTML = '<span id="a">$29.99</span>';
      const e = start();
      const el = doc.getElementById('a')!;
      expect(el.textContent).toBe('1034.65 TL');
      expect(el.getAttribute('title')).toBe('$29.99 (1$ = 34.50 TL)');
      e.updateConfig({ showUsd: true });
      e.flushSync();
      expect(el.textContent).toBe('29.99$ (1034.65 TL)');
      expect(el.getAttribute('title')).toBe('$29.99 (1$ = 34.50 TL)');
      e.updateConfig({ rate: 40 });
      e.flushSync();
      expect(el.getAttribute('title')).toBe('$29.99 (1$ = 40.00 TL)');
    });

    test('never touches a pre-existing title, even through restoreAll and dispose', () => {
      doc.body.innerHTML = '<span id="a" title="Steam own">$29.99</span><span id="b">$5.00</span>';
      const e = start();
      const a = doc.getElementById('a')!;
      expect(a.getAttribute('title')).toBe('Steam own');
      expect(doc.getElementById('b')!.getAttribute('title')).toBe('$5.00 (1$ = 34.50 TL)');
      e.restoreAll();
      expect(a.getAttribute('title')).toBe('Steam own');
      expect(doc.getElementById('b')!.hasAttribute('title')).toBe(false);
      e.updateConfig({ rate: 20 });
      e.flushSync();
      e.dispose();
      expect(a.getAttribute('title')).toBe('Steam own');
      expect(doc.getElementById('b')!.hasAttribute('title')).toBe(false);
      engine = null;
    });

    test('restoreAll, disable and dispose remove every title we added', () => {
      doc.body.innerHTML = '<div class="price" id="a">$10.00</div><div id="b">$1.50 USD</div>';
      const e = start();
      const ids = ['a', 'b'].map((id) => doc.getElementById(id)!);
      expect(ids.every((el) => el.hasAttribute('title'))).toBe(true);
      e.updateConfig({ enabled: false });
      expect(ids.some((el) => el.hasAttribute('title'))).toBe(false);
      e.updateConfig({ enabled: true });
      e.flushSync();
      expect(ids.every((el) => el.hasAttribute('title'))).toBe(true);
      e.dispose();
      expect(ids.some((el) => el.hasAttribute('title'))).toBe(false);
      engine = null;
    });

    test('keeps a title rewritten by the page and drops ours when the price vanishes', () => {
      doc.body.innerHTML = '<span id="a">$9.99</span>';
      const e = start();
      const el = doc.getElementById('a')!;
      el.setAttribute('title', 'page rewrote');
      e.updateConfig({ rate: 20 });
      e.flushSync();
      expect(el.getAttribute('title')).toBe('page rewrote');
      e.restoreAll();
      expect(el.getAttribute('title')).toBe('page rewrote');

      doc.body.innerHTML = '<span id="c">$9.99</span>';
      engine!.reapplyAll();
      const c = doc.getElementById('c')!;
      engine!.updateConfig({ rate: 30 });
      engine!.flushSync();
      c.firstChild!.nodeValue = 'Free';
      engine!.flushSync();
      expect(c.hasAttribute('title')).toBe(false);
    });

    test('market micro prices and wallet amounts keep parity', () => {
      doc.body.innerHTML = '<span id="m">Starting at: $0.03 USD</span>' +
        '<span id="w1" class="price">$5.00 USD</span><span id="w2" class="price">$100.00</span>' +
        '<span id="w3" class="price">$100</span><span id="w4">Costs $100 now</span>';
      start({ rate: 10 });
      expect(doc.getElementById('m')!.textContent).toBe('Starting at: 0.30 TL');
      expect(doc.getElementById('w1')!.textContent).toBe('50.00 TL');
      expect(doc.getElementById('w2')!.textContent).toBe('1000.00 TL');
      expect(doc.getElementById('w3')!.textContent).toBe('1000.00 TL');
      expect(doc.getElementById('w4')!.textContent).toBe('Costs $100 now');
      expect(doc.getElementById('m')!.getAttribute('title')).toBe('$0.03 (1$ = 10.00 TL)');
    });

    test('showOriginalUsd: static selector match avoids getComputedStyle reflows', () => {
      doc.body.innerHTML = '<div class="discount_original_price" id="o">$20.00</div><span id="f">$10.00</span>' +
        '<p id="long">' + 'x'.repeat(400) + ' $7.00</p>';
      let calls = 0;
      win.getComputedStyle = (() => { calls++; return {}; }) as unknown as typeof win.getComputedStyle;
      start({ showOriginalUsd: true });
      expect(doc.getElementById('o')!.textContent).toBe('$20.00');
      expect(doc.getElementById('f')!.textContent).toBe('345.00 TL');
      expect(doc.getElementById('long')!.textContent).toContain('241.50 TL');
      // `o` matches the static selector (0 calls); `f` probes itself (<=2 per depth, no body-sized walk);
      // the oversized paragraph is never probed.
      expect(calls).toBeLessThanOrEqual(6);
    });
  });
});