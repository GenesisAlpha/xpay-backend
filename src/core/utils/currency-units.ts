const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA',
  'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'
]);

export function isZeroDecimalCurrency(currency: string): boolean {
  return ZERO_DECIMAL_CURRENCIES.has(String(currency ?? '').trim().toUpperCase());
}

export function currencyMinorUnitFactor(currency: string): number {
  return isZeroDecimalCurrency(currency) ? 1 : 100;
}

export function minorToMajor(amountMinor: number, currency: string): number {
  const n = Number(amountMinor);
  if (!Number.isFinite(n)) return 0;
  if (isZeroDecimalCurrency(currency)) return Math.round(n);
  return Math.round(n) / 100;
}

export function majorToMinor(amountMajor: number, currency: string): number {
  const n = Number(amountMajor);
  if (!Number.isFinite(n)) return 0;
  if (isZeroDecimalCurrency(currency)) return Math.round(n);
  return Math.round((n + Number.EPSILON) * 100);
}
