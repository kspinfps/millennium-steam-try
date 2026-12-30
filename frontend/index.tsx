import {
  definePlugin,
  DialogButton,
  Field,
  PanelSection,
  PanelSectionRow,
  Toggle,
  usePluginConfig,
} from 'millennium';
import { useCallback, useEffect, useRef, useState } from 'react';
import { convertUsdText, type ExchangeRateState } from '../shared/converter';
import { createClientUiManager } from './client-ui';
import { formatPreview, formatRelativeTime, formatSource } from './panel-format';
import { createWebkitBridge } from './webkit-bridge';

const REFRESH_POLL_INTERVAL_MS = 400;
const REFRESH_POLL_MAX_ATTEMPTS = 25;
const RELATIVE_TIME_TICK_MS = 15_000;

/** Pushes states read by the settings panel to the client UI and WebViews. */
let publishState: ((state: ExchangeRateState) => void) | null = null;

function detectTurkishSync(): boolean {
  try {
    return (window as any).LocalizationManager?.m_rgLocalesToUse?.[0] === 'turkish';
  } catch {
    return false;
  }
}

function formatUpdatedAt(timestampSec: number, nowMs: number, tr: boolean): string {
  if (!Number.isFinite(timestampSec) || timestampSec <= 0) {
    return tr ? 'Henüz güncellenmedi' : 'Not updated yet';
  }
  const relative = formatRelativeTime(timestampSec, nowMs, tr);
  if (relative) {
    return relative;
  }
  const locale = tr ? 'tr-TR' : 'en-US';
  const date = new Date(timestampSec * 1000);
  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  try {
    if (isSameDay) {
      return date.toLocaleTimeString(locale, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
    return date.toLocaleString(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return date.toISOString();
  }
}

const TryIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    style={{ marginRight: '5px', flexShrink: 0 }}
  >
    <path d="M9 4v16c5 0 8-3 8-7" />
    <path d="M6 10.5l9-2.5" />
    <path d="M6 14.5l9-2.5" />
  </svg>
);

const SettingsContent = () => {
  const [enabledConfig, setEnabledConfig] = usePluginConfig<boolean>('enabled');
  const [convertClientUiConfig, setConvertClientUiConfig] =
    usePluginConfig<boolean>('convert_client_ui');
  const [showUsdConfig, setShowUsdConfig] = usePluginConfig<boolean>('show_usd');
  const [showOriginalUsdConfig, setShowOriginalUsdConfig] =
    usePluginConfig<boolean>('show_original_usd');

  const enabled = enabledConfig ?? true;
  const convertClientUi = convertClientUiConfig ?? true;
  const showUsd = showUsdConfig ?? false;
  const showOriginalUsd = showOriginalUsdConfig ?? false;

  const [isTurkish, setIsTurkish] = useState<boolean>(detectTurkishSync);
  const [rateState, setRateState] = useState<ExchangeRateState | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const mountedRef = useRef<boolean>(true);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const tr = isTurkish;

  useEffect(() => {
    let active = true;
    try {
      const pending = (globalThis as any).SteamClient?.Settings?.GetCurrentLanguage?.();
      if (pending && typeof pending.then === 'function') {
        pending
          .then((lang: string) => {
            if (active) {
              setIsTurkish(lang === 'turkish');
            }
          })
          .catch(() => {
            /* keep sync guess */
          });
      }
    } catch {
      /* keep sync guess */
    }
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), RELATIVE_TIME_TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const fetchState = useCallback(async (): Promise<ExchangeRateState | null> => {
    if (typeof backend === 'undefined' || typeof backend.get_state !== 'function') {
      return null;
    }
    try {
      const next = (await backend.get_state()) as ExchangeRateState;
      if (next && typeof next === 'object') {
        publishState?.(next);
      }
      if (mountedRef.current && next && typeof next === 'object') {
        setRateState(next);
        setIsRefreshing(Boolean(next.refreshing));
      }
      return next;
    } catch {
      return null;
    }
  }, []);

  const startRefreshPolling = useCallback(
    (baselineRev?: number, baselineUpdatedAt?: number) => {
      stopPolling();
      let attempts = 0;

      pollTimerRef.current = setInterval(() => {
        attempts += 1;
        void fetchState().then((latest) => {
          if (!mountedRef.current) {
            stopPolling();
            return;
          }
          const updated =
            latest !== null &&
            ((baselineRev !== undefined && latest.rev !== baselineRev) ||
              (baselineUpdatedAt !== undefined && latest.updated_at !== baselineUpdatedAt));

          if (
            (latest && !latest.refreshing && (updated || attempts >= 2)) ||
            attempts >= REFRESH_POLL_MAX_ATTEMPTS
          ) {
            setIsRefreshing(false);
            stopPolling();
          }
        });
      }, REFRESH_POLL_INTERVAL_MS);
    },
    [fetchState, stopPolling],
  );

  useEffect(() => {
    mountedRef.current = true;

    void fetchState().then((initial) => {
      if (mountedRef.current && initial?.refreshing) {
        startRefreshPolling(initial.rev, initial.updated_at);
      }
    });

    return () => {
      mountedRef.current = false;
      stopPolling();
    };
  }, [fetchState, startRefreshPolling, stopPolling]);

  const handleRefreshNow = useCallback(async () => {
    if (
      isRefreshing ||
      typeof backend === 'undefined' ||
      typeof backend.request_refresh !== 'function'
    ) {
      return;
    }

    const prevRev = rateState?.rev;
    const prevUpdatedAt = rateState?.updated_at;
    setIsRefreshing(true);

    try {
      const next = (await backend.request_refresh()) as ExchangeRateState;
      // Publish even if the panel was closed while the request was in flight.
      if (next && typeof next === 'object') {
        publishState?.(next);
      }
      if (!mountedRef.current) {
        return;
      }
      if (next && typeof next === 'object') {
        setRateState(next);
        if (next.refreshing) {
          startRefreshPolling(prevRev, prevUpdatedAt);
        } else {
          setIsRefreshing(false);
        }
      } else {
        startRefreshPolling(prevRev, prevUpdatedAt);
      }
    } catch {
      if (mountedRef.current) {
        setIsRefreshing(false);
      }
    }
  }, [isRefreshing, rateState, startRefreshPolling]);

  const hasRate = !!rateState && Number.isFinite(rateState.rate) && rateState.rate > 0;

  const rateText = hasRate
    ? `1 USD = ${rateState!.rate.toFixed(4)} TL`
    : isRefreshing
      ? tr
        ? 'Kur yükleniyor...'
        : 'Loading rate...'
      : tr
        ? 'Henüz çekilmedi'
        : 'Not fetched yet';

  const rateDescriptionParts: string[] = [];
  if (rateState) {
    if (rateState.source) {
      rateDescriptionParts.push(
        `${tr ? 'Kaynak' : 'Source'}: ${formatSource(rateState.source, tr)}`,
      );
    }
    rateDescriptionParts.push(
      `${tr ? 'Son güncelleme' : 'Last updated'}: ${formatUpdatedAt(rateState.updated_at, nowMs, tr)}`,
    );
    if (rateState.error) {
      rateDescriptionParts.push(`${tr ? 'Uyarı' : 'Warning'}: ${rateState.error}`);
    }
  } else {
    rateDescriptionParts.push(
      tr ? 'Kur bilgisi arka plandan okunuyor...' : 'Reading rate from the backend...',
    );
  }

  const previewText = hasRate ? formatPreview(rateState!.rate, showUsd) : null;

  let walletUsd = '';
  let walletConverted: string | null = null;
  try {
    const raw = (window as any).App?.m_CurrentUser?.strAccountBalance;
    if (typeof raw === 'string' && (raw.includes('$') || raw.includes('USD'))) {
      walletUsd = raw.trim();
      if (hasRate) {
        walletConverted = convertUsdText(walletUsd, rateState!.rate, { showUsd: false });
      }
    }
  } catch {
    /* wallet preview is optional */
  }

  return (
    <>
      <PanelSection title={tr ? 'Fiyat Görünümü' : 'Price Display'}>
        <PanelSectionRow>
          <Field
            label={tr ? 'Dolar → TL Çeviriciyi Etkinleştir' : 'Enable USD → TL Converter'}
            description={
              tr
                ? 'Steam mağaza, sepet ve topluluk pazarı fiyatlarını Türk Lirası olarak gösterir.'
                : 'Shows Steam store, cart and Community Market prices in Turkish Lira.'
            }
            childrenLayout="inline"
            bottomSeparator="standard"
          >
            <Toggle
              value={enabled}
              onChange={(checked: boolean) => {
                void setEnabledConfig(checked);
              }}
            />
          </Field>
        </PanelSectionRow>

        <PanelSectionRow>
          <Field
            label={tr ? 'Steam İstemci Arayüzünü Çevir' : 'Convert Steam Client UI'}
            description={
              tr
                ? 'Başlık çubuğu cüzdanı, Ayarlar, Bildirim Toast\'ları, Overlay ve Big Picture.'
                : 'Titlebar wallet, Settings, Notification Toasts, Overlay & Big Picture.'
            }
            childrenLayout="inline"
            bottomSeparator="standard"
            disabled={!enabled}
          >
            <Toggle
              value={convertClientUi}
              disabled={!enabled}
              onChange={(checked: boolean) => {
                void setConvertClientUiConfig(checked);
              }}
            />
          </Field>
        </PanelSectionRow>

        <PanelSectionRow>
          <Field
            label={tr ? 'Orijinal USD Fiyatını Yanında Göster' : 'Show Original USD Alongside'}
            description={
              tr
                ? 'Kapalıyken dolar yazan yerlerde yalnızca Türk Lirası görünür. Açıldığında 19.99$ (689.65 TL) biçiminde gösterir.'
                : 'When off, only Turkish Lira is shown. When on, prices appear like 19.99$ (689.65 TL).'
            }
            childrenLayout="inline"
            bottomSeparator="standard"
            disabled={!enabled}
          >
            <Toggle
              value={showUsd}
              disabled={!enabled}
              onChange={(checked: boolean) => {
                void setShowUsdConfig(checked);
              }}
            />
          </Field>
        </PanelSectionRow>

        <PanelSectionRow>
          <Field
            label={tr ? 'İndirimsiz Fiyatları USD Bırak' : 'Keep Original Struck-Through Prices in USD'}
            description={
              tr
                ? 'Açıldığında indirimli ürünlerin üstü çizili eski fiyatları dolar olarak kalır.'
                : 'When on, the struck-through pre-discount prices of items on sale stay in USD.'
            }
            childrenLayout="inline"
            bottomSeparator="none"
            disabled={!enabled}
          >
            <Toggle
              value={showOriginalUsd}
              disabled={!enabled}
              onChange={(checked: boolean) => {
                void setShowOriginalUsdConfig(checked);
              }}
            />
          </Field>
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title={tr ? 'Güncel USD/TRY Kuru' : 'Current USD/TRY Rate'}>
        {walletUsd && walletConverted ? (
          <PanelSectionRow>
            <Field
              label={tr ? 'Steam Cüzdanı' : 'Steam Wallet'}
              description={`${walletUsd} → ${walletConverted}`}
              bottomSeparator="standard"
            />
          </PanelSectionRow>
        ) : null}

        {previewText ? (
          <PanelSectionRow>
            <Field
              label={tr ? 'Canlı Önizleme' : 'Live Preview'}
              description={previewText}
              bottomSeparator="standard"
            />
          </PanelSectionRow>
        ) : null}

        <PanelSectionRow>
          <Field
            label={rateText}
            description={rateDescriptionParts.join(' · ')}
            bottomSeparator="standard"
          />
        </PanelSectionRow>

        <PanelSectionRow>
          <Field bottomSeparator="none" childrenLayout="below">
            <DialogButton
              disabled={isRefreshing}
              onClick={() => {
                void handleRefreshNow();
              }}
            >
              {isRefreshing
                ? tr
                  ? 'Güncelleniyor...'
                  : 'Refreshing...'
                : tr
                  ? 'Kuru Şimdi Güncelle'
                  : 'Refresh Rate Now'}
            </DialogButton>
          </Field>
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title={tr ? 'Bilgilendirme' : 'Notice'}>
        <PanelSectionRow>
          <Field
            description={
              tr
                ? "Not: Sepet dahil tüm mağaza ve pazar sayfaları TL olarak gösterilir; yalnızca son kart/ödeme ekranında (checkout.steampowered.com) Millennium güvenlik kilidi gereği Steam'in tahsil edeceği gerçek USD tutarı görünür."
                : 'Note: All store and market pages, including the cart, are shown in TL. Only the final card/payment screen (checkout.steampowered.com) shows the real USD amount Steam will charge, due to a Millennium security lock.'
            }
            bottomSeparator="none"
          />
        </PanelSectionRow>
      </PanelSection>
    </>
  );
};

export default definePlugin(() => {
  const webkitBridge = createWebkitBridge();
  const clientUi = createClientUiManager({
    onStateChange: (state) => {
      void webkitBridge.updateState(state);
    },
  });
  const cleanupClientUi = clientUi.start();
  void webkitBridge.start();
  publishState = clientUi.applyState;
  return {
    icon: <TryIcon />,
    content: <SettingsContent />,
    onDismount: () => {
      publishState = null;
      cleanupClientUi();
      void webkitBridge.cleanup();
    },
  };
});
