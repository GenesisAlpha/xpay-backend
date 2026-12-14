import { Router, type Response } from 'express';
import { z } from 'zod';
import prisma from '../../core/prisma';
import { env } from '../../core/env';
import type { AuthRequest } from '../../middleware/auth.middleware';
import { fixtureIdentity, fixtureImportSchema, readFixtureCsv, sameObservation, type FixtureRow } from './fixture-csv';

const router = Router();

function fail(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ success: false, error: { code, message } });
}

router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const enabled = process.env.XPAYMENTS_OBSERVER_DEMO_ENABLED ?? (env.isProduction ? 'false' : 'true');
  if (enabled !== 'true') {
    return fail(res, 503, 'OBSERVER_DEMO_UNAVAILABLE', 'The demo Observer is unavailable.');
  }
  return next();
});

router.get('/observations', async (req: AuthRequest, res) => {
  const merchantId = req.merchantId;
  if (!merchantId) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required.');
  const storeId = z.uuid().safeParse(req.query.storeId);
  if (!storeId.success) return fail(res, 400, 'INVALID_STORE', 'Choose a valid store.');

  const store = await prisma.store.findFirst({
    where: { id: storeId.data, merchantId },
    select: { id: true }
  });
  if (!store) return fail(res, 404, 'STORE_UNAVAILABLE', 'Store unavailable.');

  const observations = await prisma.observedPaymentFixture.findMany({
    where: { storeId: store.id, store: { merchantId } },
    orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
    take: 100,
    select: {
      id: true, provider: true, externalId: true, source: true, status: true,
      amountMinor: true, currency: true, occurredAt: true, importedAt: true
    }
  });
  return res.json({ success: true, data: observations });
});

router.post('/import', async (req: AuthRequest, res) => {
  const merchantId = req.merchantId;
  if (!merchantId) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required.');
  const input = fixtureImportSchema.safeParse(req.body);
  if (!input.success) return fail(res, 400, 'INVALID_IMPORT', 'Provide a store and a demo CSV of at most 16 KB.');

  const result = readFixtureCsv(input.data.csv);
  if (!result.rows) return fail(res, 400, 'INVALID_CSV', result.error);
  const uniqueRows = new Map<string, FixtureRow>();
  for (const row of result.rows) {
    const key = fixtureIdentity(row);
    const existing = uniqueRows.get(key);
    if (existing && !sameObservation(row, existing)) {
      return fail(res, 409, 'OBSERVATION_CONFLICT', 'The same demo identifier has different values.');
    }
    uniqueRows.set(key, row);
  }

  const storeId = input.data.storeId;
  const outcome = await prisma.$transaction(async tx => {
    // The store lock orders imports and suspension for this one store.
    const stores = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT store.id FROM stores AS store
      JOIN merchants AS merchant ON merchant.id = store.merchant_id
      WHERE store.id = ${storeId}::uuid AND merchant.id = ${merchantId}::uuid
        AND store.status = 'active' AND merchant.status = 'active'
      FOR UPDATE OF store FOR SHARE OF merchant
    `;
    if (!stores.length) return { status: 'store_unavailable' } as const;

    const existing = await tx.observedPaymentFixture.findMany({
      where: { storeId, externalId: { in: [...uniqueRows.values()].map(row => row.externalId) } }
    });
    const persisted = new Map(existing.map(row => [fixtureIdentity(row), row]));
    const newRows = [];
    for (const [key, row] of uniqueRows) {
      const previous = persisted.get(key);
      if (previous && !sameObservation(row, previous)) return { status: 'conflict' } as const;
      if (!previous) newRows.push({ ...row, storeId });
    }

    if (newRows.length) {
      const count = await tx.observedPaymentFixture.count({ where: { storeId } });
      if (count + newRows.length > 1_000) return { status: 'capacity' } as const;
      await tx.observedPaymentFixture.createMany({ data: newRows });
    }
    return { status: 'imported', inserted: newRows.length, duplicates: result.rows.length - newRows.length } as const;
  });

  if (outcome.status === 'store_unavailable') return fail(res, 404, 'STORE_UNAVAILABLE', 'Store unavailable.');
  if (outcome.status === 'conflict') {
    return fail(res, 409, 'OBSERVATION_CONFLICT', 'The same demo identifier has different values.');
  }
  if (outcome.status === 'capacity') {
    return fail(res, 409, 'OBSERVER_DEMO_LIMIT', 'The store already has the maximum number of demo observations.');
  }
  return res.status(outcome.inserted ? 201 : 200).json({
    success: true,
    data: { inserted: outcome.inserted, duplicates: outcome.duplicates }
  });
});

/* ---------------------------------------------------------------
 * Real observations (from Provider Event Inbox processing)
 * --------------------------------------------------------------- */

router.get('/observations/real', async (req: AuthRequest, res) => {
  const merchantId = req.merchantId;
  if (!merchantId) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required.');
  const storeId = z.uuid().safeParse(req.query.storeId);
  if (!storeId.success) return fail(res, 400, 'INVALID_STORE', 'Choose a valid store.');

  const store = await prisma.store.findFirst({
    where: { id: storeId.data, merchantId },
    select: { id: true }
  });
  if (!store) return fail(res, 404, 'STORE_UNAVAILABLE', 'Store unavailable.');

  const observations = await prisma.observation.findMany({
    where: { storeId: store.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 100,
    select: {
      id: true, externalReference: true, eventType: true, amount: true,
      currency: true, ownershipProven: true, provenance: true, metadata: true,
      createdAt: true, providerAccountId: true
    }
  });
  return res.json({ success: true, data: observations });
});

router.post('/observations/real/:id/claim-ownership', async (req: AuthRequest, res) => {
  const merchantId = req.merchantId;
  if (!merchantId) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required.');
  const observationId = Array.isArray(req.params.id) ? req.params.id[0] : String(req.params.id ?? '');
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(observationId)) {
    return fail(res, 400, 'INVALID_OBSERVATION', 'Invalid observation id.');
  }

  const observation = await prisma.observation.findFirst({
    where: { id: observationId },
    select: {
      id: true, storeId: true, externalReference: true, eventType: true,
      amount: true, currency: true, ownershipProven: true
    }
  });
  if (!observation) return fail(res, 404, 'NOT_FOUND', 'Observation not found.');

  const store = await prisma.store.findFirst({
    where: { id: observation.storeId, merchantId },
    select: { id: true }
  });
  if (!store) return fail(res, 403, 'FORBIDDEN', 'Observation does not belong to this merchant.');

  const updated = await prisma.observation.update({
    where: { id: observationId },
    data: { ownershipProven: true },
    select: {
      id: true, externalReference: true, eventType: true, amount: true,
      currency: true, ownershipProven: true
    }
  });
  return res.json({ success: true, data: updated });
});

export default router;
