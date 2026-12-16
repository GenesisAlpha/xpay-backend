import { isZeroDecimalCurrency } from '../../../core/utils/currency-units';

type StoredCheckoutAmount = { toFixed: (decimalPlaces: number) => string };

export function parseCheckoutAmount(value: unknown): number | null {
  const amount = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  return typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 50 ? amount : null;
}

// Existing checkout rows encode minor units at a fixed scale of two,
// independently of the exponent of the currency.
export function storeCheckoutAmount(amountMinor: number): string {
  const digits = String(amountMinor).padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function readCheckoutAmountMinor(amount: StoredCheckoutAmount): number {
  return Number(amount.toFixed(2).replace('.', ''));
}

export function displayCheckoutAmount(amount: StoredCheckoutAmount, currency: string): number {
  return isZeroDecimalCurrency(currency) ? readCheckoutAmountMinor(amount) : Number(amount.toFixed(2));
}
