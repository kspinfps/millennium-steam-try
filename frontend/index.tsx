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

interface ExchangeRateState {
  rate: number;
  updated_at: number;
  source: string;
  refreshing: boolean;
  error: string;
  rev: number;
  enabled: boolean;
  show_usd: boolean;
  show_original_usd: boolean;
}

const REFRESH_POLL_INTERVAL_MS = 400;
const REFRESH_POLL_MAX_ATTEMPTS = 25;

const SOURCE_LABELS: Record<string, string> = {
  'binance-vision': 'Binance Data',
  binance: 'Binance',
  'open-er-api': 'Open Exchange Rates',
  frankfurter: 'Frankfurter (ECB)',
  cache: 'Önbellek',
};

function formatSourceLabel(source: string): string {
  if (!source) {
    return '—';
  }
  return SOURCE_LABELS[source] ?? source;
}

function formatUpdatedAt(timestampSec: number): string {
  if (!Number.isFinite(timestampSec) || timestampSec <= 0) {
    return 'Henüz güncellenmedi';
  }
  const date = new Date(timestampSec * 1000);
  const now = new Date();
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  try {
    if (isSameDay) {
      return date.toLocaleTimeString('tr-TR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
    return date.toLocaleString('tr-TR', {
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

const FallbackTrySvg = () => (
  <svg
    viewBox="0 0 24 24"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9 4v16c5 0 8-3 8-7" />
    <path d="M6 10.5l9-2.5" />
    <path d="M6 14.5l9-2.5" />
  </svg>
);

const TryIcon = () => {
  const [iconSvg, setIconSvg] = useState<string>('');

  useEffect(() => {
    let active = true;

    if (typeof backend !== 'undefined' && typeof backend.get_icon_svg === 'function') {
      Promise.resolve(backend.get_icon_svg())
        .then((svg) => {
          if (active && typeof svg === 'string') {
            const trimmed = svg.trim();
            if (trimmed.startsWith('<svg') && !/<script|on\w+\s*=/i.test(trimmed)) {
              setIconSvg(trimmed);
            }
          }
        })
        .catch(() => {
          // Keep inline fallback SVG on error.
        });
    }

    return () => {
      active = false;
    };
  }, []);

  if (iconSvg) {
    return (
      <div
        className="SteamClientHomebrewIcon"
        style={{
          width: '16px',
          height: '16px',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginRight: '5px',
        }}
        dangerouslySetInnerHTML={{ __html: iconSvg }}
      />
    );
  }

  return (
    <div
      className="SteamClientHomebrewIcon"
      style={{
        width: '16px',
        height: '16px',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: '5px',
      }}
    >
      <FallbackTrySvg />
    </div>
  );
};

const SettingsContent = () => {
  const [enabledConfig, setEnabledConfig] = usePluginConfig<boolean>('enabled');
  const [showUsdConfig, setShowUsdConfig] = usePluginConfig<boolean>('show_usd');
  const [showOriginalUsdConfig, setShowOriginalUsdConfig] =
    usePluginConfig<boolean>('show_original_usd');

  const enabled = enabledConfig ?? true;
  const showUsd = showUsdConfig ?? false;
  const showOriginalUsd = showOriginalUsdConfig ?? false;

  const [rateState, setRateState] = useState<ExchangeRateState | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  const mountedRef = useRef<boolean>(true);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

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
              (baselineUpdatedAt !== undefined &&
                latest.updated_at !== baselineUpdatedAt));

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

  const rateText =
    rateState && Number.isFinite(rateState.rate) && rateState.rate > 0
      ? `1 USD = ${rateState.rate.toFixed(4)} TL`
      : isRefreshing
        ? 'Kur yükleniyor...'
        : 'Henüz çekilmedi';

  const rateDescriptionParts: string[] = [];
  if (rateState) {
    if (rateState.source) {
      rateDescriptionParts.push(`Kaynak: ${formatSourceLabel(rateState.source)}`);
    }
    rateDescriptionParts.push(`Son güncelleme: ${formatUpdatedAt(rateState.updated_at)}`);
    if (rateState.error) {
      rateDescriptionParts.push(`Uyarı: ${rateState.error}`);
    }
  } else {
    rateDescriptionParts.push('Kur bilgisi arka plandan okunuyor...');
  }

  return (
    <>
      <PanelSection title="Fiyat Görünümü">
        <PanelSectionRow>
          <Field
            label="Dolar → TL Çeviriciyi Etkinleştir"
            description="Steam mağaza, sepet ve topluluk pazarı fiyatlarını Türk Lirası olarak gösterir."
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
            label="Orijinal USD Fiyatını Yanında Göster"
            description="Kapalıyken dolar yazan yerlerde yalnızca Türk Lirası görünür. Açıldığında 19.99$ (689.65 TL) biçiminde gösterir."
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
            label="İndirimsiz Fiyatları USD Bırak"
            description="Açıldığında indirimli ürünlerin üstü çizili eski fiyatları dolar olarak kalır."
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

      <PanelSection title="Güncel USD/TRY Kuru">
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
              {isRefreshing ? 'Güncelleniyor...' : 'Kuru Şimdi Güncelle'}
            </DialogButton>
          </Field>
        </PanelSectionRow>
      </PanelSection>

      <PanelSection title="Bilgilendirme">
        <PanelSectionRow>
          <Field
            description="Not: Sepet dahil tüm mağaza ve pazar sayfaları TL olarak gösterilir; yalnızca son kart/ödeme ekranında (checkout.steampowered.com) Millennium güvenlik kilidi gereği Steam'in tahsil edeceği gerçek USD tutarı görünür."
            bottomSeparator="none"
          />
        </PanelSectionRow>
      </PanelSection>
    </>
  );
};

export default definePlugin(() => ({
  icon: <TryIcon />,
  content: <SettingsContent />,
}));
