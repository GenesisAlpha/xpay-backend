import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import express from 'express';
import prisma from '../src/core/prisma';
import { authMiddleware } from '../src/middleware/auth.middleware';
import { issueSessionToken } from '../src/modules/auth/credentials';
import commercialRoutes, { adminCommercialRoutes } from '../src/modules/commercial/routes/commercial.routes';

const admin = randomUUID();
const merchant = randomUUID();
const otherMerchant = randomUUID();
const store = randomUUID();
const secondStore = randomUUID();
const otherStore = randomUUID();
const product = randomUUID();
const otherProduct = randomUUID();
const planCode = `PLAN_${randomUUID().replaceAll('-', '').toUpperCase()}`;
const app = express();
app.use(express.json());
app.use('/commercial', authMiddleware, commercialRoutes);
app.use('/admin/commercial', authMiddleware, adminCommercialRoutes);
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
      (${merchant}::uuid, ${merchant + '@example.test'}, 'Merchant fixture', 'fixture', 'active', 'TIER_C_STANDARD', now()),
      (${otherMerchant}::uuid, ${otherMerchant + '@example.test'}, 'Other fixture', 'fixture', 'active', 'TIER_C_STANDARD', now())
  `;
  await prisma.$executeRaw`
    INSERT INTO stores (id, merchant_id, store_code, name, status)
    VALUES
      (${store}::uuid, ${merchant}::uuid, ${store}, 'Store fixture', 'active'),
      (${secondStore}::uuid, ${merchant}::uuid, ${secondStore}, 'Second store fixture', 'active'),
      (${otherStore}::uuid, ${otherMerchant}::uuid, ${otherStore}, 'Foreign store fixture', 'active')
  `;
  await prisma.$executeRaw`
    INSERT INTO products (id, merchant_id, name, price)
    VALUES
      (${product}::uuid, ${merchant}::uuid, 'Merchant product', 19.25),
      (${otherProduct}::uuid, ${otherMerchant}::uuid, 'Foreign product', 123.45)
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
    // The signed role is deliberately identical for every fixture. The admin guard must check the DB.
    headers.set('Authorization', `Bearer ${issueSessionToken(actor, 'ADMIN', 'fixture')}`);
  }
  if (body) headers.set('Content-Type', 'application/json');
  const res = await fetch(baseUrl + path, { method, headers, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

async function grant(planVersion: number, extras: object = {}) {
  const res = await request('/admin/commercial/licenses', admin, 'POST', {
    merchantId: merchant, planCode, planVersion, ...extras
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.id as string;
}

test('Free includes exploration and demo while checking signed identity and live admin role', async () => {
  assert.equal((await request('/commercial/entitlements')).status, 401);
  const res = await request('/commercial/entitlements', merchant);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(res.body.data.featureCodes.includes('platform.explore'));
  assert.ok(res.body.data.featureCodes.includes('demo.payment-intelligence'));
  assert.equal(res.body.data.sources[0].planCode, 'FREE');
  assert.equal((await request('/commercial/catalog-export', merchant)).status, 403);
  assert.equal((await request('/commercial/entitlements?storeId=' + otherStore, merchant)).status, 404);
  assert.equal((await request('/admin/commercial/plans', merchant)).status, 403);
  assert.equal((await request('/admin/commercial/plans', admin)).status, 200);
});

test('versioned licenses enforce scope and validity, gates export, and audit history is immutable', async () => {
  const publish = (features: string[]) => request('/admin/commercial/plans', admin, 'POST', {
    code: planCode,
    name: 'Commerce test',
    billingKind: 'TRIAL',
    featureCodes: features
  });
  const v1 = await publish(['commerce.catalog-export']);
  assert.equal(v1.status, 201, JSON.stringify(v1.body));
  assert.equal(v1.body.data.version, 1);
  const results = await Promise.all([publish(['platform.explore']), publish(['platform.explore'])]);
  for (const res of results) assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.deepEqual(results.map(res => res.body.data.version).sort(), [2, 3]);

  const wrongOwner = await request('/admin/commercial/licenses', admin, 'POST', {
    merchantId: merchant, storeId: otherStore, planCode, planVersion: 1
  });
  assert.equal(wrongOwner.status, 404);

  const trialWithoutEnd = await request('/admin/commercial/licenses', admin, 'POST', {
    merchantId: merchant, planCode, planVersion: 1
  });
  assert.equal(trialWithoutEnd.status, 400);
  assert.equal(trialWithoutEnd.body.error.code, 'TRIAL_EXPIRY_REQUIRED');

  const scoped = await grant(1, { storeId: store, validUntil: '2099-01-01T00:00:00Z' });
  const gate = '/commercial/entitlements/commerce.catalog-export';
  assert.equal((await request(gate + '?storeId=' + store, merchant)).status, 200);
  assert.equal((await request(gate + '?storeId=' + secondStore, merchant)).status, 403);
  assert.equal((await request(gate, merchant)).status, 403);

  const expired = await grant(1, {
    validFrom: '2020-01-01T00:00:00Z', validUntil: '2021-01-01T00:00:00Z'
  });
  const scheduled = await grant(1, {
    validFrom: '2099-01-01T00:00:00Z', validUntil: '2099-02-01T00:00:00Z'
  });
  const merchantWide = await grant(1, { validUntil: '2099-01-01T00:00:00Z' });
  const current = await request('/commercial/entitlements', merchant);
  assert.equal(current.status, 200, JSON.stringify(current.body));
  assert.ok(current.body.data.sources.some((source: { licenseId?: string }) => source.licenseId === merchantWide));
  for (const invisible of [expired, scheduled, scoped]) {
    assert.equal(current.body.data.sources.some((source: { licenseId?: string }) => source.licenseId === invisible), false);
  }
  const combined = await request('/commercial/entitlements?storeId=' + store, merchant);
  assert.equal(combined.status, 200, JSON.stringify(combined.body));
  assert.deepEqual(combined.body.data.sources.map((source: { licenseId: string | null }) => source.licenseId)
    .filter(Boolean).sort(), [merchantWide, scoped].sort());
  const exported = await request('/commercial/catalog-export', merchant);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  assert.deepEqual(exported.body.data.map((row: { id: string }) => row.id), [product]);
  assert.equal(exported.body.data[0].price, '19.25');
  assert.equal((await request('/commercial/catalog-export', otherMerchant)).status, 403);

  await prisma.$executeRaw`UPDATE stores SET status = 'suspended' WHERE id = ${store}::uuid`;
  assert.equal((await request(gate + '?storeId=' + store, merchant)).status, 403);
  const update = (status: string) =>
    request(`/admin/commercial/licenses/${merchantWide}/status`, admin, 'PATCH', { status });
  assert.equal((await update('SUSPENDED')).status, 200);
  assert.equal((await request('/commercial/catalog-export', merchant)).status, 403);
  await prisma.$executeRaw`UPDATE merchants SET status = 'suspended' WHERE id = ${otherMerchant}::uuid`;
  assert.equal((await request('/commercial/entitlements', otherMerchant)).status, 401);
  assert.equal((await update('ACTIVE')).status, 200);
  assert.equal((await request('/commercial/catalog-export', merchant)).status, 200);
  assert.equal((await update('REVOKED')).status, 200);
  assert.equal((await update('REVOKED')).status, 200);
  assert.equal((await update('ACTIVE')).status, 409);
  assert.equal((await request('/commercial/catalog-export', merchant)).status, 403);

  const audit = await request('/admin/commercial/audit', admin);
  assert.equal(audit.status, 200, JSON.stringify(audit.body));
  const changes = audit.body.data.filter((event: { action: string; targetId: string }) =>
    event.action === 'LICENSE_STATUS_CHANGED' && event.targetId === merchantWide
  );
  assert.deepEqual(changes.map((event: { details: { status: string } }) => event.details.status),
    ['REVOKED', 'ACTIVE', 'SUSPENDED']);
  await assert.rejects(prisma.$executeRaw`
    UPDATE commercial_audit_events SET target_id = target_id WHERE false
  `);
  await assert.rejects(prisma.$executeRaw`
    UPDATE commercial_plan_versions SET name = name WHERE false
  `);
});
