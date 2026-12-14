import { Response } from 'express';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';
import { calculateDPlus3ReleaseDate } from '../../../core/utils/business-days';

const toNumber = (value: unknown): number => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.round((parsed + Number.EPSILON) * 100) / 100 : 0;
};

const getMerchantId = (req: AuthRequest): string | null =>
  req.merchantId || req.user?.id || null;

const mapStatementStatus = (raw: string): 'paid' | 'scheduled' | 'processing' | 'draft' | 'cancelled' | 'failed' => {
  const s = raw.toLowerCase();
  if (['paid', 'disponivel', 'completed', 'concluido'].includes(s)) return 'paid';
  if (['processing', 'em_transito'].includes(s)) return 'processing';
  if (['cancelled', 'canceled', 'cancelado'].includes(s)) return 'cancelled';
  if (['failed', 'falhou'].includes(s)) return 'failed';
  if (s === 'draft') return 'draft';
  return 'scheduled';
};

export const listPayoutStatements = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHENTICATED', message: 'Merchant não autenticado.' }
    });
  }

  const currencyCandidate =
    typeof req.query.currency === 'string' ? req.query.currency.trim().toUpperCase() : 'EUR';
  const currency = /^[A-Z]{3,5}$/.test(currencyCandidate) ? currencyCandidate : 'EUR';
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : null;

  try {
    const [outMovements, stores] = await Promise.all([
      prisma.walletMovement.findMany({
        where: {
          merchantId,
          currency,
          direction: 'out'
        },
        orderBy: { createdAt: 'desc' },
        take: 100
      }),
      prisma.store.findMany({
        where: { merchantId },
        select: { id: true, storeCode: true, name: true }
      })
    ]);

    const storeMap = new Map(stores.map(s => [s.id, s]));
    const fallbackStore = stores[0] ?? null;

    let items = outMovements.map(m => {
      const meta = (m.metadata && typeof m.metadata === 'object' ? m.metadata : {}) as Record<string, unknown>;
      const awaitingApproval = m.type === 'payout_request' && ['draft', 'pendente', 'pending_manager'].includes(m.status);
      const mappedStatus = awaitingApproval ? 'draft' : mapStatementStatus(m.status);
      const storeId = typeof meta.storeId === 'string' ? meta.storeId : fallbackStore?.id ?? null;
      const store = storeId ? storeMap.get(storeId) : fallbackStore;
      const amount = toNumber(m.amount);

      return {
        id: m.id,
        statementCode: m.reference || `PO-${m.id.slice(0, 8).toUpperCase()}`,
        currency: m.currency,
        amount,
        status: mappedStatus,
        scheduledFor:
          typeof meta.expectedReleaseOn === 'string'
            ? meta.expectedReleaseOn
            : calculateDPlus3ReleaseDate(m.createdAt),
        paidOn: mappedStatus === 'paid' ? m.createdAt.toISOString().slice(0, 10) : undefined,
        paidAt: mappedStatus === 'paid' ? m.createdAt.toISOString() : undefined,
        externalReference: typeof meta.externalReference === 'string' ? meta.externalReference : undefined,
        description: typeof meta.notes === 'string' ? meta.notes : 'Liquidação manual D+3',
        allocations: store
          ? [{ storeId: store.id, storeCode: store.storeCode, storeName: store.name, amount }]
          : [],
        createdAt: m.createdAt.toISOString()
      };
    });

    if (statusFilter) {
      items = items.filter(i => i.status === statusFilter);
    }

    const paidItems = items.filter(i => i.status === 'paid');
    const scheduledItems = items.filter(i => i.status === 'scheduled');
    const processingItems = items.filter(i => i.status === 'processing');
    const draftItems = items.filter(i => i.status === 'draft');

    return res.json({
      success: true,
      data: {
        currency,
        generatedAt: new Date().toISOString(),
        items,
        summary: {
          paidAmount: toNumber(paidItems.reduce((acc, i) => acc + i.amount, 0)),
          scheduledAmount: toNumber(
            [...scheduledItems, ...processingItems].reduce((acc, i) => acc + i.amount, 0)
          ),
          paidCount: paidItems.length,
          scheduledCount: scheduledItems.length,
          processingCount: processingItems.length,
          draftCount: draftItems.length
        }
      }
    });
  } catch (error) {
    console.error('[PAYOUT_STATEMENTS_ERROR]', error);
    return res.status(500).json({
      success: false,
      error: { code: 'PAYOUT_STATEMENTS_FAILED', message: 'Erro ao carregar saídas e payouts.' }
    });
  }
};
