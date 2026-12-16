import { Router, type ErrorRequestHandler } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import prisma from '../../core/prisma';
import { requireAdmin, type AuthRequest } from '../../middleware/auth.middleware';
import {
  observerBindingsListSchema,
  reconcileStripeObserverPayments
} from './stripe-observer-binding.service';

const router = Router();
router.use(requireAdmin);

function redactObserverConfig(cfg: unknown) {
  if (!cfg || typeof cfg !== 'object') return {};
  const copy = { ...(cfg as Record<string, unknown>) };
  delete copy.webhookSecret;
  delete copy.secretKey;
  delete copy.apiKey;
  return copy;
}

router.get('/bindings', async (_req, res) => {
  const stores = await prisma.store.findMany({
    where: { processingMode: 'OBSERVER' },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      storeCode: true,
      name: true,
      status: true,
      merchantId: true,
      merchant: { select: { email: true, name: true } },
      observerConfig: true
    }
  });

  return res.json({
    success: true,
    data: stores.map(s => ({
      id: s.id,
      storeCode: s.storeCode,
      name: s.name,
      status: s.status,
      merchantId: s.merchantId,
      merchantEmail: s.merchant.email,
      observerConfig: redactObserverConfig(s.observerConfig)
    }))
  });
});

router.put('/bindings/:storeId', async (req: AuthRequest, res) => {
  const storeId = z.uuid().parse(req.params.storeId);
  const { bindings } = z.strictObject({ bindings: observerBindingsListSchema }).parse(req.body);

  const store = await prisma.store.findFirst({
    where: { id: storeId, processingMode: 'OBSERVER' },
    select: { id: true, storeCode: true, observerConfig: true }
  });
  if (!store) {
    return res.status(404).json({ success: false, error: { code: 'OBSERVER_STORE_NOT_FOUND' } });
  }

  const currentCfg =
    store.observerConfig && typeof store.observerConfig === 'object'
      ? { ...(store.observerConfig as Record<string, unknown>) }
      : {};

  const stampedBindings = bindings.map(b => ({
    ...b,
    authorizedBy: b.authorizedBy ?? req.merchantId ?? 'admin',
    authorizedAt: b.authorizedAt ?? new Date().toISOString()
  }));

  currentCfg.observerBindings = stampedBindings;

  const updated = await prisma.store.update({
    where: { id: store.id },
    data: { observerConfig: currentCfg as Prisma.InputJsonValue },
    select: { id: true, storeCode: true, observerConfig: true }
  });

  return res.json({
    success: true,
    data: {
      id: updated.id,
      storeCode: updated.storeCode,
      observerConfig: redactObserverConfig(updated.observerConfig)
    }
  });
});

router.get('/unmatched', async (_req, res) => {
  const cases = await prisma.reconciliationCase.findMany({
    where: { status: 'open' },
    orderBy: { createdAt: 'desc' },
    take: 100,
    include: {
      eventInbox: {
        select: {
          id: true,
          eventId: true,
          eventType: true,
          processingStatus: true,
          payload: true,
          receivedAt: true
        }
      }
    }
  });

  return res.json({ success: true, data: cases });
});

router.post('/reconcile', async (req, res) => {
  const input = z
    .strictObject({
      paymentIntentIds: z.array(z.string().trim().min(5).max(120)).max(50).optional(),
      lookbackHours: z.number().int().min(1).max(168).optional()
    })
    .parse(req.body ?? {});

  const result = await reconcileStripeObserverPayments(input);
  return res.json({ success: true, data: result });
});

const onError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_REQUEST' } });
  }
  return res.status(500).json({ success: false, error: { code: 'OBSERVER_ADMIN_ERROR' } });
};
router.use(onError);

export default router;
