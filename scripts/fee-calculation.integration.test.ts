import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import express from 'express';
import prisma from '../src/core/prisma';
import { authMiddleware } from '../src/middleware/auth.middleware';
import { issueSessionToken } from '../src/modules/auth/credentials';
import exec001Routes from '../src/modules/commercial/exec001-commercial.routes';

const admin = randomUUID();
const merchant = randomUUID();
const store = randomUUID();

const app = express();
app.use(express.json());
app.use('/api/v1/commercial-exec001', authMiddleware, exec001Routes);

let server: ReturnType<typeof app.listen>;
let baseUrl: string;

before(async () => {
  const db = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(db.hostname, '127.0.0.1');
  assert.match(db.pathname, /^\/xpay_test_[a-z0-9]+$/);

  await prisma.$executeRaw`
    INSERT INTO merchants (id, email, name, password_hash, status, tier, updated_at)
    VALUES
      (${admin}::uuid, ${admin + '@example.test'}, 'Admin fixture', 'fixture', 'active', 'TIER_A_PLATFORM', now()),
      (${merchant}::uuid, ${merchant + '@example.test'}, 'Merchant fixture', 'fixture', 'active', 'TIER_C_STANDARD', now())
  `;
  await prisma.$executeRaw`
    INSERT INTO stores (id, merchant_id, store_code, name, status)
    VALUES (${store}::uuid, ${merchant}::uuid, 'TEST-STORE', 'Test Store', 'active')
  `;

  /* Insert a fee policy: 2% (200 bps) + fixed 30 cents */
  await prisma.$executeRaw`
    INSERT INTO fee_policies (id, merchant_id, store_id, route_id, method, currency, flow, percent_bps, fixed_minor_amount, min_fee_minor_amount, max_fee_minor_amount, volume_tiers, country, effective_from, effective_until, fee_payer, created_at)
    VALUES
      (${randomUUID()}::uuid, ${merchant}::uuid, ${store}::uuid, NULL, 'card', 'EUR', 'transaction', 200, 30, 100, 5000, '{}', NULL, now(), NULL, 'merchant', now())
  `;

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  await prisma.$disconnect();
});

async function request(path: string, actor?: string, method = 'GET', body?: object) {
  const headers = new Headers();
  if (actor) {
    headers.set('Authorization', `Bearer ${issueSessionToken(actor, 'ADMIN', 'fixture')}`);
  }
  if (body) headers.set('Content-Type', 'application/json');
  const res = await fetch(baseUrl + path, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

test('Fee Engine: Net = Gross - XPAY Fees, fees include provider cost', async () => {
  /* 100.00 EUR with 2% (2.00) + fixed 0.30 = 2.30 fee, net 97.70 */
  const res = await request(`/api/v1/commercial-exec001/admin/fee/calculate?merchantId=${merchant}&storeId=${store}&method=card&currency=EUR&amount=100&flow=transaction`, admin);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.feeAmount, 2.30);
  assert.equal(res.body.data.netAmount, 97.70);
  assert.ok(res.body.data.feePolicyId);

  /* Minimum fee: 10.00 EUR with 2% (0.20) + fixed 0.30 = 0.50, but min is 1.00 */
  const minRes = await request(`/api/v1/commercial-exec001/admin/fee/calculate?merchantId=${merchant}&storeId=${store}&method=card&currency=EUR&amount=10&flow=transaction`, admin);
  assert.equal(minRes.status, 200);
  assert.equal(minRes.body.data.feeAmount, 1.00);
  assert.equal(minRes.body.data.netAmount, 9.00);

  /* Maximum fee: 10000.00 EUR with 2% (200.00) + fixed 0.30 = 200.30, but max is 50.00 */
  const maxRes = await request(`/api/v1/commercial-exec001/admin/fee/calculate?merchantId=${merchant}&storeId=${store}&method=card&currency=EUR&amount=10000&flow=transaction`, admin);
  assert.equal(maxRes.status, 200);
  assert.equal(maxRes.body.data.feeAmount, 50.00);
  assert.equal(maxRes.body.data.netAmount, 9950.00);

  /* No matching policy: zero fee */
  const noPolicy = await request(`/api/v1/commercial-exec001/admin/fee/calculate?merchantId=${merchant}&storeId=${store}&method=pix&currency=BRL&amount=100&flow=transaction`, admin);
  assert.equal(noPolicy.status, 200);
  assert.equal(noPolicy.body.data.feeAmount, 0);
  assert.equal(noPolicy.body.data.netAmount, 100);
  assert.equal(noPolicy.body.data.feePolicyId, null);
});
