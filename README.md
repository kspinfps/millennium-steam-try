# Steam TRY (USD → TL)

A zero-jank [Millennium](https://steambrew.app/) (Starlight v2) plugin that converts **USD ($)** prices and wallet balances to **Turkish Lira (TL / TRY)** across **both** the native Steam Desktop Client UI and Steam Store/Community pages using live exchange rates.

> 🇹🇷 [Türkçe açıklama aşağıdadır](#türkçe-özet)

---

## What's New in v1.3.0

- **Hover tooltip:** converted prices now show the original USD amount and rate on hover (e.g. `$29.99 (1$ = 51.58 TL)`) via a native `title` attribute. Elements that already have their own `title` are never touched, and every tooltip we add is removed on disable/unload.
- **Faster pages:** struck-through original price detection checks static selectors first and only falls back to `getComputedStyle` for small price-sized elements; redundant CDP re-injection on same-URL / fragment-only `targetInfoChanged` events is skipped (checkout lock unchanged).
- **Settings panel:** readable rate source (`Binance Vision`, `Binance`, `Open ER-API`, `Frankfurter`), relative update time (`Just now` / `2m ago`) and a live price preview (`$19.99 → 1031.08 TL` / `19.99$ (1031.08 TL)`).
- Edge-case parity (Community Market micro prices such as `Starting at: $0.03 USD`, wallet / gift card amounts) is covered by tests for both the DOM engine and the CDP page script.

## What's New in v1.2.0

- **Millennium `v3.10.0` compatibility** on an unpatched install: Store and Community pages are converted through a CDP bridge hosted in `SharedJSContext`, so pages need no backend access of their own.
- **More price formats:** `USD 39.99` and Steam Winter Sale React cards, including CSS-drawn struck-through originals.
- **Sturdier state handling:** back/forward cache (`bfcache`) restores, system clock skew, and cross-source consensus on suspicious exchange-rate jumps.

Supported Millennium versions: `>= v3.4.0` (verified against `v3.10.0`).

---

## Features

- **Native Steam Desktop Client UI + WebViews:**
  - Converts USD amounts inside the native Steam client shell: **titlebar wallet balance**, **account menu**, **Settings → Account**, **desktop & Big Picture notification toasts**, and the **in-game Overlay shell**, plus a **live wallet conversion preview** inside Millennium Settings.
  - Converts prices across **Steam Store**, **Cart**, **Wishlist**, and **Community Market** WebViews.
- **TL-Only by Default, Optional Side-by-Side USD:**
  - Displays clean Turkish Lira prices by default (e.g. `689.65 TL`), with an optional setting to show the original USD price side by side.
- **Automatic English & Turkish Settings UI:**
  - Settings automatically match your Steam client language (English or Turkish).
- **Zero FPS Impact & React-Safe DOM Engine:**
  - **Starlight v2 LuaJIT async coroutine backend (0ms FFI lock):** `on_load()` only restores the cached rate and calls `millennium.ready()` immediately—no synchronous network I/O on startup. Rate refreshes run asynchronously via `millennium.start_coroutine`, so `@ffi` calls (`get_state`, `request_refresh`) return in-memory state in `< 1 ms`.
  - **Leaf `Text` node + `WeakMap` DOM engine:** Mutates only leaf text nodes without breaking React reconciliation, backed by a **3ms pre-paint micro-budget** and **4ms `rAF` frame cap** for zero FPS drops and flash-free navigation.
- **4-Source Exchange Rate Fallback Chain (Zero Telemetry):**
  1. `binance-vision` (`data-api.binance.vision` — `USDTTRY`)
  2. `binance` (`api.binance.com` — `USDTTRY`)
  3. `open-er-api` (`open.er-api.com` — `USD → TRY`)
  4. `frankfurter` (`api.frankfurter.app` — `USD → TRY`)
  - 30-minute (1800s) persistent cache, 3-second request timeout, 60-second failure cooldown, and completely transparent & privacy-friendly (zero telemetry or tracking).

---

## Security Note (`checkout.steampowered.com`)

By design, Millennium blocks plugin injection on payment and checkout pages (`checkout.steampowered.com`) to protect billing security. Prices on checkout screens remain in Steam's original currency—this is expected behavior.

---

## Installation

- **1-Click (Recommended):** Search for **Steam TRY (USD → TL)** in the [Millennium Plugin Store](https://steambrew.app/plugins) and click **Install**.
- **Manual:** Download the latest `.star` release from [GitHub Releases](https://github.com/kspinfps/millennium-steam-try/releases) and drop it into your Millennium plugins directory.

---

## Development

Requirements: [Bun](https://bun.sh/) and [Millennium](https://steambrew.app/).

```bash
# Install dependencies (automatically prepares Starlight LSP types)
bun install

# Build release package (.star bundle in dist/)
bun run build:release

# Type-check frontend, webview, and shared modules
bun run typecheck

# Run unit tests
bun test
```

---

## Credits & License

- Price parsing and TL display format are respectfully inspired by [ArdaGnsrn/steam-try-chrome](https://github.com/ArdaGnsrn/steam-try-chrome) and adapted for the native Steam Desktop Client and Millennium Starlight v2 architecture.
- Licensed under the [MIT License](./LICENSE). © 2026 kspinfps.

---

## Türkçe Özet

**Steam TRY (USD → TL)**, Steam'deki **USD ($)** fiyatlarını ve cüzdan bakiyelerini performans kaybı olmadan anlık döviz kuruyla **Türk Lirası'na (TL)** çeviren [Millennium](https://steambrew.app/) (Starlight v2) eklentisidir.

### `v1.3.0` Yenilikleri

- **Hover ipucu:** Çevrilen fiyatların üzerine gelince orijinal USD tutarı ve kur gösterilir (örn. `$29.99 (1$ = 51.58 TL)`). Kendi `title` özelliği olan öğelere asla dokunulmaz; eklenen tüm ipuçları kapatılınca / eklenti kaldırılınca temizlenir.
- **Daha hızlı sayfalar:** Üstü çizili eski fiyat tespiti önce statik seçicileri kontrol eder, `getComputedStyle` yalnızca küçük fiyat öğelerinde çalışır; aynı URL / yalnızca `#` değişen `targetInfoChanged` olaylarında gereksiz CDP yeniden enjeksiyonu atlanır (checkout kilidi aynı).
- **Ayarlar paneli:** Okunaklı kur kaynağı (`Binance Vision`, `Binance`, `Open ER-API`, `Frankfurter`), göreceli güncelleme zamanı (`Az önce` / `2 dk önce`) ve canlı fiyat önizlemesi (`$19.99 → 1031.08 TL` / `19.99$ (1031.08 TL)`).
- Topluluk Pazarı mikro fiyatları (`Starting at: $0.03 USD`) ve cüzdan / hediye kartı tutarları için DOM motoru ile CDP sayfa betiği arasındaki parite testlerle güvence altında.

### `v1.2.0` Yenilikleri

- **Millennium `v3.10.0` uyumluluğu:** Yamasız kurulumda Mağaza ve Topluluk sayfaları, `SharedJSContext` üzerinde çalışan CDP köprüsüyle çevrilir.
- **`USD 39.99` ve Steam Kış İndirimi React kartları** (CSS ile çizilen üstü çizili eski fiyatlar dahil) desteklenir.
- **Sağlamlaştırmalar:** `bfcache` geri dönüşleri, sistem saati kayması ve şüpheli kur sıçramalarında kaynak konsensüsü.
- Desteklenen Millennium sürümleri: `>= v3.4.0` (`v3.10.0` ile doğrulanmıştır).

### Öne Çıkan Özellikler

- **Yerel Steam Masaüstü Arayüzü + Mağaza/Topluluk:**
  - Yalnızca Steam Mağaza, Sepet, İstek Listesi ve Topluluk Pazarı sayfalarını değil; aynı zamanda **üst çubuk cüzdan bakiyesi**, **hesap menüsü**, **Ayarlar → Hesap**, **masaüstü / Big Picture bildirimleri** ve **oyun içi Overlay arayüzü** gibi yerel Steam istemci bileşenlerini de TL'ye çevirir. Millennium Ayarları içinde anlık cüzdan dönüşüm önizlemesi sunar.
- **Varsayılan Olarak Sadece TL:** Fiyatlar varsayılan olarak sade Türk Lirası biçiminde (`689.65 TL`) gösterilir; ayarlardan isteğe bağlı olarak yanında orijinal USD tutarı da açılabilir.
- **Otomatik Türkçe / İngilizce Arayüz:** Eklenti ayarları Steam istemci diline göre otomatik olarak Türkçe veya İngilizce görüntülenir.
- **Sıfır FPS Düşüşü ve React Uyumlu Motor:**
  - LuaJIT backend'i `millennium.start_coroutine` ile arka planda asenkron çalışır (`0 ms` FFI kilidi).
  - Yalnızca yaprak `Text` düğümlerini `WeakMap` ile güncelleyen motor, **3 ms boyama öncesi mikro bütçe** ve **4 ms `rAF` sınırı** ile akıcı ve titreşimsiz (flash-free) deneyim sağlar.
- **4 Kaynaklı Kur Yedekleme Zinciri (Telemetri Yok):** `data-api.binance.vision`, `api.binance.com`, `open.er-api.com` ve `api.frankfurter.app` sırasıyla sorgulanır (30 dk kalıcı önbellek, 3 sn zaman aşımı, 60 sn hata bekleme süresi, sıfır izleme/telemetri).

### Kurulum

- **Tek Tıkla:** [Millennium Eklenti Mağazası](https://steambrew.app/plugins) üzerinden **Steam TRY (USD → TL)** eklentisini arayıp kurabilirsiniz.
- **Manuel:** [GitHub Releases](https://github.com/kspinfps/millennium-steam-try/releases) sayfasından güncel `.star` paketini indirip Millennium eklenti klasörüne atabilirsiniz.

### Önemli Güvenlik Notu (`checkout.steampowered.com`)

Millennium güvenlik politikası gereği ödeme ve kasa sayfalarına (`checkout.steampowered.com`) enjeksiyon yapılması kasıtlı olarak engellenmiştir. Bu nedenle ödeme ekranındaki fiyatlar Steam'in orijinal para biriminde görünmeye devam eder; bu durum beklenen güvenlik davranışıdır.

### Esin ve Lisans

Fiyat biçimlendirme yaklaşımı [ArdaGnsrn/steam-try-chrome](https://github.com/ArdaGnsrn/steam-try-chrome) eklentisinden esinlenilerek Steam masaüstü istemcisi ve Millennium mimarisine uyarlanmıştır. Proje [MIT Lisansı](./LICENSE) ile lisanslanmıştır. © 2026 kspinfps.
