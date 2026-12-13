import crypto from 'crypto';
import { Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';
import { calculateDPlus3ReleaseDate } from '../../../core/utils/business-days';
import { currencyMinorUnitFactor } from '../../../core/utils/currency-units';

const activeStatuses = new Set(['draft', 'pendente', 'pending_manager']);
const reservationKind = 'available_to_reserved';
const validUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

class PayoutRequestConflict extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function parsePayoutAmount(value: unknown, currency: string): Prisma.Decimal | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  if (!/^\d{1,16}(?:\.\d{1,2})?$/.test(text)) return null;
  const amount = new Prisma.Decimal(text);
  return amount.greaterThan(0) && amount.times(currencyMinorUnitFactor(currency)).isInteger() ? amount : null;
}

async function lockPayoutRequest(tx: Prisma.TransactionClient, id: string, merchantId: string) {
  if (!validUuid.test(id)) return null;
  const [locked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM wallet_movements
    WHERE id = ${id}::uuid AND merchant_id = ${merchantId}::uuid
      AND type = 'payout_request' AND direction = 'out'
    FOR UPDATE
  `;
  return locked ? tx.walletMovement.findUnique({ where: { id: locked.id } }) : null;
}

function payoutError(res: Response, error: unknown) {
  if (error instanceof PayoutRequestConflict) {
    return res.status(409).json({ success: false, error: { code: error.code, message: error.message } });
  }
  console.error('[PAYOUT_REQUEST_STATE_ERROR]', error);
  return res.status(500).json({
    success: false,
    error: { code: 'PAYOUT_REQUEST_STATE_ERROR', message: 'Erro ao atualizar pedido de payout.' }
  });
}

const toNumber = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
};

const getMerchantId = (req: AuthRequest): string | null =>
  req.merchantId || req.user?.id || null;

const formatPayoutRequest = (m: any, store?: { id: string; storeCode: string; name: string } | null) => {
  const meta = (m.metadata && typeof m.metadata === 'object' ? m.metadata : {}) as Record<string, unknown>;
  const allocations = Array.isArray(meta.allocations) ? meta.allocations : [];
  const rawStatus = String(m.status ?? 'pendente').toLowerCase();
  const status =
    rawStatus === 'paid' || rawStatus === 'disponivel'
      ? 'CONFIRMED'
      : rawStatus === 'cancelled' || rawStatus === 'canceled'
        ? 'CANCELLED'
        : rawStatus === 'pending_manager'
          ? 'PENDING_MANAGER'
          : 'DRAFT';

  return {
    id: m.id,
    requestCode: m.reference || `PR-${m.id.slice(0, 8).toUpperCase()}`,
    storeId: store?.id ?? (typeof meta.storeId === 'string' ? meta.storeId : ''),
    store: store
      ? { id: store.id, code: store.storeCode, name: store.name }
      : { id: '', code: 'main', name: 'Main Store' },
    walletId: m.walletId,
    currency: m.currency,
    status,
    requestedAmount: toNumber(m.amount),
    externalReference: typeof meta.externalReference === 'string' ? meta.externalReference : null,
    notes: typeof meta.notes === 'string' ? meta.notes : null,
    snapshotHash: typeof meta.snapshotHash === 'string' ? meta.snapshotHash : m.id,
    version: Number(meta.version ?? 1),
    requestedAt: typeof meta.requestedAt === 'string' ? meta.requestedAt : null,
    confirmedAt: typeof meta.confirmedAt === 'string' ? meta.confirmedAt : null,
    confirmedPayoutStatementId: status === 'CONFIRMED' ? m.id : null,
    expectedReleaseOn:
      typeof meta.expectedReleaseOn === 'string'
        ? meta.expectedReleaseOn
        : calculateDPlus3ReleaseDate(m.createdAt),
    allocations,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.createdAt.toISOString()
  };
};

export const getFundingOptions = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Não autenticado.' } });
  }

  const currency = typeof req.query.currency === 'string' && req.query.currency.trim()
    ? req.query.currency.trim().toUpperCase()
    : 'EUR';
  const requestedStoreId = typeof req.query.storeId === 'string' ? req.query.storeId.trim() : '';

  try {
    const [stores, wallet, pendingIn] = await Promise.all([
      prisma.store.findMany({
        where: { merchantId, status: 'active' },
        orderBy: { createdAt: 'asc' },
        select: { id: true, storeCode: true, name: true, currency: true }
      }),
      prisma.wallet.findUnique({
        where: { merchantId_currency: { merchantId, currency } },
        select: { id: true, balance: true, available: true, reserved: true }
      }),
      prisma.walletMovement.findMany({
        where: { merchantId, currency, direction: 'in', type: 'payment', status: 'pendente' },
        select: { id: true, amount: true, createdAt: true, metadata: true }
      })
    ]);

    const targetStore = requestedStoreId ? stores.find(s => s.id === requestedStoreId) : stores[0];
    if (requestedStoreId && !targetStore) {
      return res.status(404).json({ success: false, error: { code: 'STORE_NOT_FOUND', message: 'Loja não encontrada.' } });
    }
    const available = toNumber(wallet?.available ?? 0);
    const pendingAmount = toNumber(pendingIn.reduce((acc, m) => acc + Number(m.amount), 0));

    return res.json({
      success: true,
      data: {
        currency,
        settlementRule: 'D+3_BUSINESS_DAYS_EU_BR',
        nextBusinessReleaseOn: calculateDPlus3ReleaseDate(new Date()),
        walletId: wallet?.id ?? null,
        availableBalance: available,
        pendingBalance: pendingAmount,
        items: targetStore
          ? [
              {
                storeId: targetStore.id,
                storeCode: targetStore.storeCode,
                storeName: targetStore.name,
                currency,
                availableAmount: available,
                pendingAmount,
                movementCount: pendingIn.length,
                nextReleaseOn: calculateDPlus3ReleaseDate(new Date())
              }
            ]
          : []
      }
    });
  } catch (error) {
    console.error('[PAYOUT_FUNDING_OPTIONS_ERROR]', error);
    return res.status(500).json({ success: false, error: { code: 'PAYOUT_FUNDING_ERROR', message: 'Erro ao carregar opções de financiamento.' } });
  }
};

export const listPayoutRequests = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Não autenticado.' } });
  }

  try {
    const [movements, stores] = await Promise.all([
      prisma.walletMovement.findMany({
        where: { merchantId, direction: 'out', type: 'payout_request' },
        orderBy: { createdAt: 'desc' },
        take: 50
      }),
      prisma.store.findMany({
        where: { merchantId },
        select: { id: true, storeCode: true, name: true }
      })
    ]);

    const storeMap = new Map(stores.map(s => [s.id, s]));

    return res.json({
      success: true,
      data: {
        items: movements.map(m => {
          const meta = (m.metadata && typeof m.metadata === 'object' ? m.metadata : {}) as Record<string, unknown>;
          const sId = typeof meta.storeId === 'string' ? meta.storeId : '';
          return formatPayoutRequest(m, storeMap.get(sId) ?? stores[0] ?? null);
        })
      }
    });
  } catch (error) {
    console.error('[PAYOUT_REQUESTS_LIST_ERROR]', error);
    return res.status(500).json({ success: false, error: { code: 'PAYOUT_REQUESTS_ERROR', message: 'Erro ao listar pedidos de payout.' } });
  }
};

export const createPayoutRequest = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Não autenticado.' } });
  }

  try {
    const storeId = String(req.body?.storeId ?? '').trim();
    const currency = String(req.body?.currency ?? 'EUR').trim().toUpperCase();
    const allocations: Prisma.InputJsonArray = Array.isArray(req.body?.allocations) ? req.body.allocations : [];
    const amounts = allocations.length
      ? allocations.map(allocation => parsePayoutAmount(
        allocation && typeof allocation === 'object' && 'amount' in allocation ? allocation.amount : null,
        currency
      ))
      : [parsePayoutAmount(req.body?.amount, currency)];
    const totalAmount = amounts.reduce<Prisma.Decimal>((sum, amount) => sum.plus(amount ?? 0), new Prisma.Decimal(0));
    if (!/^[A-Z]{3}$/.test(currency) || amounts.some(amount => !amount) || totalAmount.gte('10000000000000000')) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_AMOUNT', message: 'Montante de payout inválido.' } });
    }

    if (storeId && !validUuid.test(storeId)) {
      return res.status(404).json({ success: false, error: { code: 'STORE_NOT_FOUND', message: 'Loja não encontrada.' } });
    }
    const [store, wallet] = await Promise.all([
      storeId
        ? prisma.store.findFirst({ where: { id: storeId, merchantId, status: 'active' }, select: { id: true, storeCode: true, name: true } })
        : prisma.store.findFirst({ where: { merchantId, status: 'active' }, select: { id: true, storeCode: true, name: true } }),
      prisma.wallet.findUnique({ where: { merchantId_currency: { merchantId, currency } } })
    ]);
    if (storeId && !store) {
      return res.status(404).json({ success: false, error: { code: 'STORE_NOT_FOUND', message: 'Loja não encontrada.' } });
    }

    if (!wallet) {
      return res.status(404).json({ success: false, error: { code: 'WALLET_NOT_FOUND', message: `Carteira ${currency} não encontrada.` } });
    }

    if (totalAmount.greaterThan(wallet.available)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INSUFFICIENT_AVAILABLE_BALANCE', message: 'Saldo disponível insuficiente para este payout manual.' }
      });
    }

    const requestCode = `PR-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const movement = await prisma.walletMovement.create({
      data: {
        walletId: wallet.id,
        merchantId,
        currency,
        type: 'payout_request',
        direction: 'out',
        amount: totalAmount,
        status: 'draft',
        reference: requestCode,
        metadata: {
          storeId: store?.id ?? null,
          allocations,
          externalReference: req.body?.externalReference ?? null,
          notes: req.body?.notes ?? null,
          expectedReleaseOn: calculateDPlus3ReleaseDate(new Date()),
          manualApprovalRequired: true,
          version: 1
        }
      }
    });

    return res.status(201).json({
      success: true,
      data: formatPayoutRequest(movement, store)
    });
  } catch (error) {
    console.error('[PAYOUT_REQUEST_CREATE_ERROR]', error);
    return res.status(500).json({ success: false, error: { code: 'PAYOUT_REQUEST_CREATE_ERROR', message: 'Erro ao criar pedido de payout.' } });
  }
};

export const cancelPayoutRequest = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Não autenticado.' } });
  }

  const id = String(req.params.id ?? '');
  try {
    const updated = await prisma.$transaction(async tx => {
      const movement = await lockPayoutRequest(tx, id, merchantId);
      if (!movement) return null;
      if (['cancelled', 'canceled'].includes(movement.status)) return movement;
      if (!activeStatuses.has(movement.status)) {
        throw new PayoutRequestConflict('PAYOUT_STATE_CONFLICT', 'Este pedido já foi finalizado.');
      }

      const meta = movement.metadata as Prisma.JsonObject | null;
      if (meta?.reservationKind === reservationKind) {
        const wallet = await tx.wallet.updateMany({
          where: { id: movement.walletId, merchantId, currency: movement.currency, reserved: { gte: movement.amount } },
          data: { reserved: { decrement: movement.amount }, available: { increment: movement.amount } }
        });
        if (!wallet.count) throw new PayoutRequestConflict('PAYOUT_RECONCILIATION_REQUIRED', 'A reserva do pedido precisa ser reconciliada.');
      }

      return tx.walletMovement.update({ where: { id }, data: { status: 'cancelled' } });
    });
    if (!updated) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Pedido de payout não encontrado.' } });
    }
    return res.json({ success: true, data: { ok: true } });
  } catch (error) {
    return payoutError(res, error);
  }
};

export const requestManagerApproval = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHENTICATED', message: 'Não autenticado.' } });
  }

  const id = String(req.params.id ?? '');
  try {
    const updated = await prisma.$transaction(async tx => {
      const movement = await lockPayoutRequest(tx, id, merchantId);
      if (!movement) return null;
      if (!activeStatuses.has(movement.status)) {
        throw new PayoutRequestConflict('PAYOUT_STATE_CONFLICT', 'Este pedido já foi finalizado.');
      }

      const meta = (movement.metadata ?? {}) as Prisma.JsonObject;
      if (movement.status === 'pending_manager' && meta.reservationKind === reservationKind) return movement;
      const version = Number(meta.version ?? 1);
      if (req.body?.expectedVersion !== undefined && req.body.expectedVersion !== version) {
        throw new PayoutRequestConflict('PAYOUT_VERSION_CONFLICT', 'Este pedido foi atualizado. Recarregue e tente novamente.');
      }
      if (!movement.amount.greaterThan(0)
        || !movement.amount.times(currencyMinorUnitFactor(movement.currency)).isInteger()) {
        throw new PayoutRequestConflict('PAYOUT_RECONCILIATION_REQUIRED', 'O valor do pedido precisa ser reconciliado.');
      }

      const wallet = await tx.wallet.updateMany({
        where: { id: movement.walletId, merchantId, currency: movement.currency, available: { gte: movement.amount } },
        data: { available: { decrement: movement.amount }, reserved: { increment: movement.amount } }
      });
      if (!wallet.count) {
        throw new PayoutRequestConflict('INSUFFICIENT_AVAILABLE_BALANCE', 'Saldo disponível insuficiente para reservar este payout.');
      }

      return tx.walletMovement.update({
        where: { id },
        data: {
          status: 'pending_manager',
          metadata: { ...meta, reservationKind, requestedAt: new Date().toISOString(), version: version + 1 }
        }
      });
    });
    if (!updated) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Pedido de payout não encontrado.' } });
    }
    return res.json({ success: true, data: formatPayoutRequest(updated, null) });
  } catch (error) {
    return payoutError(res, error);
  }
};
