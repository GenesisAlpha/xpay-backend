import type { Transaction } from '@prisma/client';
import prisma from '../../../core/prisma';
import { currencyMinorUnitFactor } from '../../../core/utils/currency-units';

export class PaymentReconciliationRequired extends Error {
  constructor() {
    super('Esta tentativa precisa ser reconciliada antes de iniciar outro pagamento.');
    this.name = 'PaymentReconciliationRequired';
  }
}

export const isStripeRetryExpired = (createdAt: Date): boolean =>
  Date.now() - createdAt.getTime() >= 23 * 60 * 60 * 1000;

export function jsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export async function resolveLegacyCheckoutSession(transaction: Transaction) {
  const stripeResponse = jsonRecord(transaction.rawResponse);
  const stripeMetadata = jsonRecord(stripeResponse.metadata);
  if (!transaction.storeId || !transaction.providerId
    || stripeResponse.id !== transaction.providerId
    || stripeMetadata.xpay_reference !== transaction.reference
    || stripeMetadata.xpay_transaction_id !== transaction.id) {
    return null;
  }

  const reference = transaction.reference;
  const inferredSessionId = /^CHK-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(reference)?.[1];
  const sessions = await prisma.checkoutSession.findMany({
    where: {
      merchantId: transaction.merchantId,
      storeId: transaction.storeId,
      createdAt: { lte: transaction.createdAt },
      OR: [
        { reference },
        ...(inferredSessionId ? [{ id: inferredSessionId, reference: null }] : [])
      ]
    },
    select: { id: true, amount: true, currency: true },
    take: 2
  });
  // Check the same durable identity and amount even when the session was priced in minor units.
  const session = sessions.length === 1 ? sessions[0] : null;
  if (!session || session.currency.toUpperCase() !== transaction.currency.toUpperCase()) return null;
  return session.amount.times(100).div(currencyMinorUnitFactor(session.currency)).equals(transaction.amount)
    ? session.id
    : null;
}
