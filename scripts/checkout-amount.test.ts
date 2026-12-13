import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Decimal } from '@prisma/client/runtime/library';
import {
  displayCheckoutAmount,
  parseCheckoutAmount,
  readCheckoutAmountMinor,
  storeCheckoutAmount
} from '../src/modules/checkout/services/checkout-amount';

test('accepts only exact safe minor-unit integer inputs', () => {
  assert.equal(parseCheckoutAmount(2510), 2510);
  assert.equal(parseCheckoutAmount(' 2510 '), 2510);
  for (const value of [49, 250.5, '25.10', '50e2', '0x500', [250], true, null, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parseCheckoutAmount(value), null);
  }
});

test('preserves the original minor amount without floating-point multiplication', () => {
  for (const amount of [50, 2510, 99999999, Number.MAX_SAFE_INTEGER]) {
    const stored = new Decimal(storeCheckoutAmount(amount));
    assert.equal(readCheckoutAmountMinor(stored), amount);
  }
});

test('shows the amount charged in both decimal and zero-decimal currencies', () => {
  const existingSessionAmount = new Decimal('25.10');
  assert.equal(displayCheckoutAmount(existingSessionAmount, 'EUR'), 25.1);
  assert.equal(displayCheckoutAmount(existingSessionAmount, 'jpy'), 2510);
  assert.equal(readCheckoutAmountMinor(existingSessionAmount), 2510);
});
