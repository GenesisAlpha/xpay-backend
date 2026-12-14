import { z } from 'zod';
import { isZeroDecimalCurrency } from '../../../core/utils/currency-units';

const minorUnits = z.number().int().min(50).max(Number.MAX_SAFE_INTEGER);
const currencyCode = z.string().regex(/^[A-Za-z]{3}$/).transform(code => code.toUpperCase());
const instant = z.iso.datetime({ offset: true }).transform(value => new Date(value));

const base = z.object({
  storeId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  currency: currencyCode,
  externalReference: z.string().trim().max(128).optional()
});

const fixedTotal = z.object({
  amountMinor: minorUnits,
  minAmountMinor: z.never().optional(),
  maxAmountMinor: z.never().optional()
});

const variableTotal = z.object({
  amountMinor: z.never().optional(),
  minAmountMinor: minorUnits,
  maxAmountMinor: minorUnits
}).refine(input => input.minAmountMinor <= input.maxAmountMinor, { message: 'Invalid amount range' });

export const createPaymentLinkInput = z.union([
  base.extend({
    kind: z.literal('dynamic'),
    amountMinor: minorUnits,
    minAmountMinor: z.never().optional(),
    maxAmountMinor: z.never().optional(),
    maxUses: z.literal(1).optional(),
    expiresAt: instant
  }).strict(),
  base.extend({
    kind: z.literal('fixed'),
    amountMinor: fixedTotal.shape.amountMinor,
    minAmountMinor: fixedTotal.shape.minAmountMinor,
    maxAmountMinor: fixedTotal.shape.maxAmountMinor,
    maxUses: z.number().int().min(1).max(1_000_000).optional(),
    expiresAt: instant.optional()
  }).strict(),
  base.extend({
    kind: z.literal('fixed'),
    amountMinor: variableTotal.shape.amountMinor,
    minAmountMinor: variableTotal.shape.minAmountMinor,
    maxAmountMinor: variableTotal.shape.maxAmountMinor,
    maxUses: z.number().int().min(1).max(1_000_000).optional(),
    expiresAt: instant.optional()
  }).strict().refine(input => input.minAmountMinor <= input.maxAmountMinor, { message: 'Invalid amount range' })
]).refine(input => input.expiresAt === undefined || input.expiresAt.getTime() > Date.now(), {
  message: 'Expiration must be in the future'
});

export const editPaymentLinkInput = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  active: z.boolean().optional()
}).refine(input => Object.keys(input).length > 0);

export const paymentLinkCode = z.string().regex(/^[a-f0-9]{32}$/);
export const redemptionKey = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
export const redeemPaymentLinkInput = z.strictObject({ amountMinor: minorUnits.optional() });

export function resolvePaymentLinkAmount(
  fixed: bigint | null,
  min: bigint | null,
  max: bigint | null,
  requested: number | undefined
): number | null {
  if (fixed !== null) {
    return requested === undefined || BigInt(requested) === fixed ? Number(fixed) : null;
  }

  if (requested === undefined || min === null || max === null) return null;
  const provided = BigInt(requested);
  return provided >= min && provided <= max ? requested : null;
}

export function getPaymentLinkStatus(
  link: { active: boolean; expiresAt: Date | null; uses: number; maxUses: number | null },
  activeStore: boolean,
  now: Date
) {
  if (!link.active) return 'inactive';
  if (link.expiresAt && link.expiresAt <= now) return 'expired';
  if (!activeStore) return 'unavailable';
  if (link.maxUses !== null && link.uses >= link.maxUses) return 'exhausted';
  return 'active';
}

export function paymentLinkFractionDigits(currency: string): number {
  return isZeroDecimalCurrency(currency) ? 0 : 2;
}
