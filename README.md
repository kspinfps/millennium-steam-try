# Steam TRY (USD → TL)

Steam istemcisi içindeki **USD ($)** fiyatlarını, performans kaybı olmadan anlık döviz kuruyla **Türk Lirası'na (TL)** çeviren [Millennium](https://steambrew.app/) (Starlight v2) eklentisidir.

> **English Summary:** A zero-jank [Millennium](https://steambrew.app/) (Starlight v2) plugin that converts Steam store **USD ($)** prices to **Turkish Lira (TL / TRY)** using live exchange rates. Defaults to TRY-only display with optional USD display, powered by an async LuaJIT coroutine backend with a 4-source rate fallback chain.

---

## Özellikler / Features

- **Varsayılan Olarak Sadece TL (TRY-Only Default):** Fiyatlar doğrudan Türk Lirası (`TL`, örn. `689.65 TL`) olarak gösterilir (`enabled = true`, `show_usd = false`, `show_original_usd = false`). İsteğe bağlı olarak ayarlar üzerinden USD karşılığı da gösterilebilir.
- **Sıfır FPS Düşüşü / Sıfır Bloklama (Zero FPS Drop):**
  - LuaJIT backend'i `on_load()` sırasında yalnızca önbelleği yükler ve anında `millennium.ready()` çağırır; açılışta senkron ağ isteği yapılmaz.
  - Tüm kur sorguları `millennium.start_coroutine` ile arka planda asenkron yürütülür; `@ffi` çağrıları (`get_state`, `request_refresh`) bellek içi durumu **< 1 ms** içinde döndürür.
- **4 Kaynaklı Kur Yedekleme Zinciri (4-Source Fallback Chain):**
  1. `binance-vision` (`data-api.binance.vision` — `USDTTRY`)
  2. `binance` (`api.binance.com` — `USDTTRY`)
  3. `open-er-api` (`open.er-api.com` — `USD → TRY`)
  4. `frankfurter` (`api.frankfurter.app` — `USD → TRY`)
  - Her istek 3 saniye zaman aşımına, 30 dakikalık (1800 sn) önbellek ömrüne (TTL), başarısızlık sonrası 60 saniye yeniden deneme beklemesine (cooldown) ve kalıcı yapılandırma önbelleğine sahiptir.
- **Esin ve Uyum (`steam-try-chrome`):** Fiyat ayrıştırma ve TL biçimlendirme yaklaşımı, [ArdaGnsrn/steam-try-chrome](https://github.com/ArdaGnsrn/steam-try-chrome) eklentisinden esinlenilerek Steam masaüstü istemcisi ve Millennium mimarisine uyarlanmıştır.

---

## Önemli Güvenlik Notu (`checkout.steampowered.com`)

Millennium güvenlik politikası gereği ödeme ve kasa sayfalarına (`checkout.steampowered.com`) enjeksiyon yapılması kasıtlı olarak engellenmiştir. Bu nedenle ödeme ekranındaki fiyatlar Steam'in orijinal para biriminde görünmeye devam eder; bu durum beklenen güvenlik davranışıdır.

*(Note: By design, Millennium does not inject plugins into `checkout.steampowered.com` for payment security, so checkout pages remain unmodified.)*

---

## Kurulum ve Derleme / Build & Development

Gereksinimler: [Bun](https://bun.sh/) ve [Millennium](https://steambrew.app/).

```bash
# Bağımlılıkları yükle (LSP tiplerini otomatik hazırlar)
bun install

# Geliştirme derlemesi (Millennium eklenti klasörüne otomatik kurar)
bun run build

# Canlı geliştirme / izleme modu
bun run dev

# Dağıtım (release) paketi oluştur (dist/ içine .star paketi)
bun run build:release

# TypeScript tip kontrolü
bun run typecheck

# Testleri çalıştır
bun test
```

---

## Lisans / License

Bu proje [MIT Lisansı](./LICENSE) ile lisanslanmıştır. © 2026 kspinfps.
