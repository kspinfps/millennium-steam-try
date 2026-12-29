import { describe, expect, test } from 'bun:test';
import {
  convertUsdText,
  formatConvertedPrice,
  isPurePriceExpression,
} from '../webview/converter';

const RATE = 34.5;

describe('convertUsdText — varsayılan sadece TL modu (showUsd: false)', () => {
  test('standart USD biçimlerini TL olarak çevirir', () => {
    expect(convertUsdText('$19.99', RATE, { showUsd: false })).toBe('689.65 TL');
    expect(convertUsdText('$0.03', RATE, { showUsd: false })).toBe('1.03 TL');
    expect(convertUsdText('$19.99 USD', RATE, { showUsd: false })).toBe('689.65 TL');
    expect(convertUsdText('$ 19.99', RATE, { showUsd: false })).toBe('689.65 TL');
    expect(convertUsdText('$\u00a019.99', RATE, { showUsd: false })).toBe('689.65 TL');
    expect(convertUsdText('US$19.99', RATE, { showUsd: false })).toBe('689.65 TL');
    expect(convertUsdText('US$ 19.99', RATE, { showUsd: false })).toBe('689.65 TL');
    expect(convertUsdText('US$ 19.99 USD', RATE, { showUsd: false })).toBe('689.65 TL');
  });

  test('binlik ayraçlı tutarları virgülü silerek doğru ayrıştırır (steam-try-chrome parseFloat regresyonu)', () => {
    expect(convertUsdText('$1,234.56', RATE, { showUsd: false })).toBe('42592.32 TL');
    expect(convertUsdText('$1,234.56 USD', RATE, { showUsd: false })).toBe('42592.32 TL');
    expect(convertUsdText('$12,345.00', 40, { showUsd: false })).toBe('493800.00 TL');
  });

  test('karma metin ve fiyat aralıklarını doğru çevirir', () => {
    expect(convertUsdText('$5.00 - $15.00', RATE, { showUsd: false })).toBe(
      '172.50 TL - 517.50 TL',
    );
    expect(convertUsdText('Starting at $9.99', RATE, { showUsd: false })).toBe(
      'Starting at 344.66 TL',
    );
    expect(
      convertUsdText('342 requests to buy at $0.03 or lower', RATE, { showUsd: false }),
    ).toBe('342 requests to buy at 1.03 TL or lower');
  });

  test('negatif ve parantez içindeki fiyatları işaretiyle korur', () => {
    expect(convertUsdText('-$5.00', RATE, { showUsd: false })).toBe('-172.50 TL');
    expect(convertUsdText('($12.34)', RATE, { showUsd: false })).toBe('(425.73 TL)');
  });

  test('showUsd: true modunda orijinal USD ve TL değerini birlikte gösterir', () => {
    expect(convertUsdText('$19.99', RATE, { showUsd: true })).toBe(
      '19.99$ (689.65 TL)',
    );
    expect(convertUsdText('Starting at $5.00 - $15.00', RATE, { showUsd: true })).toBe(
      'Starting at 5.00$ (172.50 TL) - 15.00$ (517.50 TL)',
    );
    expect(formatConvertedPrice(19.99, RATE, true)).toBe('19.99$ (689.65 TL)');
  });
});

describe('convertUsdText — yabancı para birimi RED testleri', () => {
  const foreignSamples = [
    'CA$19.99',
    'CDN$19.99',
    'A$19.99',
    'AU$19.99',
    'NZ$19.99',
    'HK$150.00',
    'R$50.00',
    'MX$299.00',
    'Mex$299.00',
    'ARS$100.00',
    'NT$400',
    'NT$400.00',
    'S$19.99',
    'U$S 10.00',
    '$19.99 CAD',
    '$19.99 AUD',
    '$19.99 MXN',
    '$19.99 NZD',
    '$19.99 HKD',
    '$19.99 SGD',
  ];

  test.each(foreignSamples)('yabancı para birimini reddeder: %s', (sample) => {
    expect(convertUsdText(sample, RATE, { showUsd: false, allowIntegerPrices: true })).toBeNull();
    expect(convertUsdText(sample, RATE, { showUsd: true, allowIntegerPrices: true })).toBeNull();
  });
});

describe('convertUsdText — kenar durumlar', () => {
  test('ücretsiz, yüzde indirimi ve geçersiz metinlere dokunmaz', () => {
    expect(convertUsdText('Free', RATE, { showUsd: false })).toBeNull();
    expect(convertUsdText('Free to Play', RATE, { showUsd: false })).toBeNull();
    expect(convertUsdText('Ücretsiz', RATE, { showUsd: false })).toBeNull();
    expect(convertUsdText('-75%', RATE, { showUsd: false })).toBeNull();
    expect(convertUsdText('', RATE, { showUsd: false })).toBeNull();
    expect(convertUsdText('$10.5', RATE, { showUsd: false })).toBeNull();
    expect(convertUsdText('$10.999', RATE, { showUsd: false })).toBeNull();
    expect(convertUsdText('$10M', RATE, { showUsd: false })).toBeNull();
  });

  test('geçersiz kur değerlerinde dönüşüm yapmaz', () => {
    expect(convertUsdText('$19.99', 0, { showUsd: false })).toBeNull();
    expect(convertUsdText('$19.99', -10, { showUsd: false })).toBeNull();
    expect(convertUsdText('$19.99', Number.NaN, { showUsd: false })).toBeNull();
    expect(convertUsdText('$19.99', Number.POSITIVE_INFINITY, { showUsd: false })).toBeNull();
  });

  test('tam sayı fiyatları bağlama göre işler', () => {
    // Tek başına saf fiyat ifadesi (ör. grafik ekseni veya fiyat etiketi)
    expect(isPurePriceExpression('$10')).toBe(true);
    expect(convertUsdText('$10', RATE, { showUsd: false })).toBe('345.00 TL');

    // allowIntegerPrices: true iken cümle içindeki tam sayı da çevrilir
    expect(
      convertUsdText('Wallet: $10', RATE, { showUsd: false, allowIntegerPrices: true }),
    ).toBe('Wallet: 345.00 TL');

    // Açık USD soneki varsa serbest metinde de çevrilir
    expect(
      convertUsdText('Add $25 USD to wallet', RATE, {
        showUsd: false,
        allowIntegerPrices: false,
      }),
    ).toBe('Add 862.50 TL to wallet');

    // Serbest metinde allowIntegerPrices: false iken $1 gibi tam sayılara dokunulmaz
    expect(
      convertUsdText('Save $1 on your next bundle', RATE, {
        showUsd: false,
        allowIntegerPrices: false,
      }),
    ).toBeNull();
    expect(
      convertUsdText('Use $10 coupon now', RATE, {
        showUsd: false,
        allowIntegerPrices: false,
      }),
    ).toBeNull();
  });
});

test('USD prefix, narrow spaces and winter sale', () => {
  const options = { showUsd: false };
  expect(convertUsdText('USD 39.99', 10, options)).toBe('399.90 TL');
  expect(convertUsdText('$49.99 $39.99 USD', 10, options)).toBe('499.90 TL 399.90 TL');
  for (const space of ['\u202f', '\u2009']) {
    expect(convertUsdText('$19.99' + space + 'USD', 10, options)).toBe('199.90 TL');
  }
});

test('foreign currencies remain unchanged even in integer price containers', () => {
  const options = { showUsd: false, allowIntegerPrices: true };
  for (const code of 'CAD AUD NZD HKD SGD TWD MXN CLP COP ARS UYU BRL BZD FJD JMD TTD XCD'.split(' ')) {
    for (const input of [code + ' $10', code + ' $10.99', '$10 ' + code, '$10.99 ' + code]) {
      expect(convertUsdText(input, 10, options)).toBeNull();
    }
  }
  for (const input of ['USDT 39.99', 'AUD 39.99', 'CA$10', 'cad $10']) {
    expect(convertUsdText(input, 10, options)).toBeNull();
  }
});
