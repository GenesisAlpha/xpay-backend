import { randomBytes, randomUUID } from 'node:crypto';
import type { PaymentLink, Prisma } from '@prisma/client';
import type { z } from 'zod';
import prisma from '../../../core/prisma';
import { storeCheckoutAmount, readCheckoutAmountMinor } from '../../checkout/services/checkout-amount';
import {
  getPaymentLinkStatus,
  paymentLinkFractionDigits,
  resolvePaymentLinkAmount,
  type createPaymentLinkInput
} from './payment-link-policy';

type LinkWithStore = PaymentLink & {
  store: { name: string; status: string; merchant: { status: string } };
};

const storeDetails = {
  select: { name: true, status: true, merchant: { select: { status: true } } }
} as const;

function storeCanRedeem(link: LinkWithStore) {
  return link.store.status === 'active' && link.store.merchant.status === 'active';
}

function presentAmounts(link: PaymentLink) {
  return {
    currency: link.currency,
    fractionDigits: paymentLinkFractionDigits(link.currency),
    amountMinor: link.amountMinor === null ? null : Number(link.amountMinor),
    minAmountMinor: link.minAmountMinor === null ? null : Number(link.minAmountMinor),
    maxAmountMinor: link.maxAmountMinor === null ? null : Number(link.maxAmountMinor)
  };
}

export function presentManagedLink(
  link: LinkWithStore & { _count?: { sessions: number } },
  checkoutBase: string
) {
  return {
    id: link.id,
    storeId: link.storeId,
    storeName: link.store.name,
    name: link.name,
    description: link.description,
    externalReference: link.externalReference,
    kind: link.kind,
    ...presentAmounts(link),
    url: `${checkoutBase}/l/${link.code}`,
    status: getPaymentLinkStatus(link, storeCanRedeem(link), new Date()),
    active: link.active,
    maxUses: link.maxUses,
    uses: link.uses,
    conversions: link._count?.sessions ?? 0,
    expiresAt: link.expiresAt?.toISOString() ?? null,
    createdAt: link.createdAt.toISOString()
  };
}

const managedLinkIncludes = {
  store: storeDetails,
  _count: { select: { sessions: { where: { status: 'succeeded' } } } }
} as const;

export function listPaymentLinks(merchantId: string, page: number, limit: number) {
  return Promise.all([
    prisma.paymentLink.findMany({
      where: { merchantId },
      include: managedLinkIncludes,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit
    }),
    prisma.paymentLink.count({ where: { merchantId } })
  ]);
}

export function createPaymentLink(merchantId: string, input: z.infer<typeof createPaymentLinkInput>) {
  return prisma.$transaction(async tx => {
    const authorized = await tx.store.findFirst({
      where: { id: input.storeId, merchantId, status: 'active', merchant: { status: 'active' } },
      select: { id: true, currency: true }
    });
    if (!authorized) return null;
    if (authorized.currency.toUpperCase() !== input.currency) return 'currency_mismatch' as const;

    return tx.paymentLink.create({
      data: {
        merchantId,
        storeId: authorized.id,
        code: randomBytes(16).toString('hex'),
        kind: input.kind,
        name: input.name,
        description: input.description || null,
        externalReference: input.externalReference || null,
        currency: input.currency,
        amountMinor: input.amountMinor === undefined ? null : BigInt(input.amountMinor),
        minAmountMinor: input.minAmountMinor === undefined ? null : BigInt(input.minAmountMinor),
        maxAmountMinor: input.maxAmountMinor === undefined ? null : BigInt(input.maxAmountMinor),
        maxUses: input.kind === 'dynamic' ? 1 : input.maxUses,
        expiresAt: input.expiresAt
      },
      include: managedLinkIncludes
    });
  });
}

export async function editPaymentLink(
  merchantId: string,
  id: string,
  input: { name?: string; description?: string | null; active?: boolean }
) {
  return prisma.$transaction(async tx => {
    const change = await tx.paymentLink.updateMany({
      where: { id, merchantId, merchant: { status: 'active' } },
      data: input
    });
    return change.count === 0 ? null : tx.paymentLink.findUnique({
      where: { id },
      include: managedLinkIncludes
    });
  });
}

export async function describePublicPaymentLink(code: string) {
  const link = await prisma.paymentLink.findUnique({ where: { code }, include: { store: storeDetails } });
  if (!link || getPaymentLinkStatus(link, storeCanRedeem(link), new Date()) !== 'active') return null;

  return {
    name: link.name,
    description: link.description,
    merchantName: link.store.name,
    kind: link.kind,
    ...presentAmounts(link),
    expiresAt: link.expiresAt?.toISOString() ?? null
  };
}

export function redeemPaymentLink(
  code: string,
  requestKey: string,
  requestedAmount: number | undefined,
  checkoutBase: string
) {
  return prisma.$transaction(async tx => {
    // Serializes redemption with limit checks and management updates. The shared
    // store and merchant locks order redemption against concurrent suspensions.
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT link.id
        FROM payment_links AS link
        JOIN stores AS store ON store.id = link.store_id AND store.merchant_id = link.merchant_id
        JOIN merchants AS merchant ON merchant.id = link.merchant_id
       WHERE link.code = ${code}
       FOR UPDATE OF link FOR SHARE OF store, merchant
    `;
    const id = rows[0]?.id;
    if (!id) return { status: 'unavailable' } as const;
    const link = await tx.paymentLink.findUniqueOrThrow({ where: { id }, include: { store: storeDetails } });
    const now = new Date();
    const status = getPaymentLinkStatus(link, storeCanRedeem(link), now);

    if (status !== 'active' && status !== 'exhausted') return { status: 'unavailable' } as const;
    const existing = await tx.checkoutSession.findUnique({
      where: { paymentLinkId_paymentLinkRequestKey: { paymentLinkId: id, paymentLinkRequestKey: requestKey } }
    });
    const amountMinor = resolvePaymentLinkAmount(link.amountMinor, link.minAmountMinor, link.maxAmountMinor, requestedAmount);
    if (existing) {
      if (existing.expiresAt <= now) return { status: 'unavailable' } as const;
      if (amountMinor !== readCheckoutAmountMinor(existing.amount)) return { status: 'conflict' } as const;
      return { status: 'replayed', session: existing } as const;
    }

    if (status === 'exhausted') return { status: 'unavailable' } as const;
    if (amountMinor === null) return { status: 'bad_amount' } as const;

    const sessionId = randomUUID();
    const deadline = Math.min(now.getTime() + 30 * 60_000, link.expiresAt?.getTime() ?? Infinity);
    const metadata: Prisma.InputJsonObject = { description: link.description || link.name };

    const session = await tx.checkoutSession.create({
      data: {
        id: sessionId,
        merchantId: link.merchantId,
        storeId: link.storeId,
        paymentLinkId: id,
        paymentLinkRequestKey: requestKey,
        amount: storeCheckoutAmount(amountMinor),
        currency: link.currency,
        reference: `LINK-${sessionId}`,
        status: 'pending',
        metadata,
        checkoutUrl: `${checkoutBase}/pay/${sessionId}`,
        expiresAt: new Date(deadline)
      }
    });
    await tx.paymentLink.update({ where: { id }, data: { uses: { increment: 1 } } });
    return { status: 'created', session } as const;
  });
}
