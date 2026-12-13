import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { env } from '../src/core/env';
import prisma from '../src/core/prisma';
import { authMiddleware } from '../src/middleware/auth.middleware';
import { issueSessionToken } from '../src/modules/auth/credentials';
import observerRoutes from '../src/modules/observer/observer.routes';

test('Observer CSV imports are deduplicated, scoped and isolated from finance', async t => {
  const db = new URL(env.databaseUrl);
  assert.equal(db.hostname, '127.0.0.1');
  assert.match(db.pathname, /^\/xpay_test_[a-z0-9]+$/);

  const owner = randomUUID(), other = randomUUID(), passwordHash = 'observer-fixture';
  t.after(async () => {
    try {
      await prisma.merchant.deleteMany({ where: { id: { in: [owner, other] } } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.merchant.createMany({
    data: [owner, other].map(id => ({ id, email: id + '@example.test', name: 'Demo fixture', status: 'active', passwordHash }))
  });
  const store = await prisma.store.create({
    data: { merchantId: owner, name: 'Demo fixture', storeCode: randomUUID(), status: 'active' }
  });

  const app = express();
  app.use(express.json());
  app.use('/observer', authMiddleware, observerRoutes);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port + '/observer';
  const csv = [
    'provider,external_id,status,amount_minor,currency,occurred_at',
    'demo_card,DEMO-042,succeeded,4200,EUR,2026-12-13T14:30:00Z'
  ].join('\n');
  const headers = (id: string) => ({
    'Content-Type': 'application/json', Authorization: 'Bearer ' + issueSessionToken(id, 'MERCHANT', passwordHash)
  });
  const post = (id: string, text: string) => fetch(base + '/import', {
    method: 'POST', headers: headers(id), body: JSON.stringify({ storeId: store.id, csv: text })
  });
  process.env.XPAYMENTS_OBSERVER_DEMO_ENABLED = 'false';
  assert.equal((await post(owner, csv)).status, 503);
  process.env.XPAYMENTS_OBSERVER_DEMO_ENABLED = 'true';
  assert.equal((await post(other, csv)).status, 404);
  assert.equal((await post(owner, csv.replace('DEMO-042', 'unapproved-id'))).status, 400);
  const replies = await Promise.all([post(owner, csv), post(owner, csv)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 201]);
  assert.equal((await post(owner, csv.replace('4200', '5000'))).status, 409);
  const list = await fetch(base + '/observations?storeId=' + store.id, { headers: headers(owner) });
  assert.equal(list.status, 200);
  const response = await list.json();
  assert.equal(response.data.length, 1);
  assert.equal(response.data[0].source, 'manual_demo_csv');
  assert.equal(await prisma.transaction.count({ where: { merchantId: owner } }), 0);
  assert.equal(await prisma.wallet.count({ where: { merchantId: owner } }), 0);
  assert.equal(await prisma.checkoutSession.count({ where: { merchantId: owner } }), 0);
});
