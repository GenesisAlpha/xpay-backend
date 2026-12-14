import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import prisma from '../src/core/prisma';
import { env } from '../src/core/env';
import { authMiddleware } from '../src/middleware/auth.middleware';
import analyticsRoutes from '../src/modules/analytics/routes/analytics.routes';
import { issueSessionToken } from '../src/modules/auth/credentials';

test('merchant analytics uses native volume and recorded fees for the selected currency', async t => {
  const database = new URL(env.databaseUrl);
  assert.match(database.hostname, /^(127\.0\.0\.1|localhost)$/);
  assert.match(database.pathname, /^\/xpay_test(?:_[a-z0-9]+)?$/);
  const merchantId = randomUUID();

  t.after(async () => {
    try {
      await prisma.transaction.deleteMany({ where: { merchantId } });
      await prisma.merchant.deleteMany({ where: { id: merchantId } });
    } finally {
      await prisma.$disconnect();
    }
  });

  await prisma.merchant.create({
    data: { id: merchantId, email: `${merchantId}@example.test`, name: 'DEMO Merchant', status: 'active', passwordHash: 'unused-demo-value' }
  });

  const recent = new Date(Date.now() - 86_400_000);
  await prisma.transaction.createMany({
    data: [
      { currency: 'brl', amount: 100, amountEur: 15, fee: null, status: 'succeeded' },
      { currency: 'BRL', amount: 50, amountEur: 8, fee: 3, status: 'succeeded' },
      { currency: 'BRL', amount: 200, amountEur: 32, fee: 20, status: 'failed' },
      { currency: 'EUR', amount: 200, amountEur: 200, fee: 10, status: 'succeeded' },
      { currency: 'USD', amount: 20, amountEur: 18, fee: null, status: 'succeeded' }
    ].map(transaction => ({ ...transaction, merchantId, reference: randomUUID(), method: 'card', createdAt: recent }))
  });

  const app = express();
  app.use('/api/v1/analytics', authMiddleware, analyticsRoutes);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const resource = `http://127.0.0.1:${address.port}/api/v1/analytics/overview`;
  const headers = { Authorization: `Bearer ${issueSessionToken(merchantId, 'MERCHANT', 'unused-demo-value')}` };
  const request = (query: string) => fetch(`${resource}${query}`, { headers });
  const overview = async (query: string) => {
    const response = await request(query);
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };

  assert.equal((await request('?currency=unknown_123')).status, 400);

  const brl = await overview('?currency=brl');
  assert.equal(brl.currency, 'BRL');
  assert.equal(brl.volume, 150);
  assert.equal(brl.revenue, 3);
  assert.equal(brl.transactions.total, 3);
  assert.equal(brl.approvalRate, 66.67);
  assert.equal(brl.volumeSeries.reduce((sum: number, point: { value: number }) => sum + point.value, 0), 150);
  assert.equal(brl.revenueSeries.reduce((sum: number, point: { value: number }) => sum + point.value, 0), 3);

  const usd = await overview('?currency=USD');
  assert.equal(usd.volume, 20);
  assert.equal(usd.revenue, 0);

  const all = await overview('');
  assert.equal(all.currency, undefined);
  assert.equal(all.transactions.total, 5);
});
