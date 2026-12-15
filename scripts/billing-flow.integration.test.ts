import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import express from 'express';
import prisma from '../src/core/prisma';
import { authMiddleware } from '../src/middleware/auth.middleware';
import { issueSessionToken } from '../src/modules/auth/credentials';
import commercialRoutes, { adminCommercialRoutes } from '../src/modules/commercial/routes/commercial.routes';
import exec001Routes from '../src/modules/commercial/exec001-commercial.routes';

const admin = randomUUID();
const merchant = randomUUID();
const store = randomUUID();
const rail = randomUUID();

const app = express();
app.use(express.json());
app.use('/commercial', authMiddleware, commercialRoutes);
app.use('/admin/commercial', authMiddleware, adminCommercialRoutes);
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
  await prisma.$executeRaw`
    INSERT INTO platform_billing_rails (id, rail, beneficiary_ref, config_json, is_active, created_at, updated_at)
    VALUES (${rail}::uuid, 'pix_brl', 'PIX_TEST_12345', '{}', true, now(), now())
  `;
  await prisma.$executeRaw`
    INSERT INTO commercial_plan_versions (code, version, name, billing_kind, feature_codes, published_at)
    VALUES ('STARTER', 1, 'Starter Plan', 'ONE_TIME', '["checkout", "card"]', now())
    ON CONFLICT (code, version) DO NOTHING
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

test('Legacy billing is disabled by default and commercial-exec001 admin routes enforce DB requireAdmin', async () => {
  const prev = process.env.XPAY_LEGACY_BILLING_ENABLED;
  delete process.env.XPAY_LEGACY_BILLING_ENABLED;
  try {
    const blocked = await request('/api/v1/commercial-exec001/merchant/billing/orders', merchant, 'POST', {
      railId: rail,
      orderReference: `ORD_DISABLED_${randomUUID()}`,
      amount: 1915,
      currency: 'EUR',
      idempotencyKey: `bill_disabled_${randomUUID()}`,
      entitlementSnapshot: { planCode: 'STARTER', planVersion: 1 }
    });
    assert.equal(blocked.status, 503);
    assert.equal(blocked.body.error.code, 'BILLING_DISABLED');

    const nonAdminLicenses = await request('/api/v1/commercial-exec001/admin/licenses', merchant, 'GET');
    assert.equal(nonAdminLicenses.status, 403);
    assert.equal(nonAdminLicenses.body.error.code, 'FORBIDDEN');

    const nonAdminOrders = await request('/api/v1/commercial-exec001/admin/billing/orders', merchant, 'GET');
    assert.equal(nonAdminOrders.status, 403);
    assert.equal(nonAdminOrders.body.error.code, 'FORBIDDEN');
  } finally {
    if (prev === undefined) delete process.env.XPAY_LEGACY_BILLING_ENABLED;
    else process.env.XPAY_LEGACY_BILLING_ENABLED = prev;
  }
});

test('Billing flow: create order -> declare payment -> confirm -> approve -> grant license (atomic)', async () => {
  const prev = process.env.XPAY_LEGACY_BILLING_ENABLED;
  process.env.XPAY_LEGACY_BILLING_ENABLED = 'true';
  try {
  const idempotencyKey = `bill_${randomUUID()}`;
  const orderRef = `ORD_${randomUUID()}`;

  /* 1. Merchant creates billing order */
  const create = await request('/api/v1/commercial-exec001/merchant/billing/orders', merchant, 'POST', {
    railId: rail,
    orderReference: orderRef,
    amount: 1915,
    currency: 'EUR',
    idempotencyKey,
    entitlementSnapshot: {
      planCode: 'STARTER',
      planVersion: 1,
      route: ['checkout'],
      methods: ['card'],
      currencies: ['EUR', 'BRL'],
      tier: 'starter',
      termsVersion: 'v1.0'
    }
  });
  assert.equal(create.status, 201, JSON.stringify(create.body));
  assert.equal(create.body.data.state, 'created');
  const orderId = create.body.data.id;

  /* Idempotency: same key should fail */
  const dup = await request('/api/v1/commercial-exec001/merchant/billing/orders', merchant, 'POST', {
    railId: rail,
    orderReference: orderRef,
    amount: 1915,
    currency: 'EUR',
    idempotencyKey,
    entitlementSnapshot: {}
  });
  assert.equal(dup.status, 400);

  /* 2. Merchant declares payment */
  const declare = await request(`/api/v1/commercial-exec001/merchant/billing/orders/${orderId}/declare-payment`, merchant, 'POST', {
    reference: `pix_${randomUUID()}`
  });
  assert.equal(declare.status, 200, JSON.stringify(declare.body));
  assert.equal(declare.body.data.state, 'payment_declared');
  assert.ok(declare.body.data.paymentDeclaredAt);

  /* Declared != confirmed: cannot grant license yet */
  const prematureGrant = await request(`/api/v1/commercial-exec001/admin/billing/orders/${orderId}/grant-license`, admin, 'POST');
  assert.equal(prematureGrant.status, 400);

  /* 3. Admin confirms payment (with evidence) */
  const confirm = await request(`/api/v1/commercial-exec001/merchant/billing/orders/${orderId}/confirm-payment`, merchant, 'POST', {
    evidenceRef: `evidence_${randomUUID()}`
  });
  assert.equal(confirm.status, 200, JSON.stringify(confirm.body));
  assert.equal(confirm.body.data.state, 'under_review');
  assert.ok(confirm.body.data.paymentConfirmedAt);

  /* 4. Admin approves (verifies) payment */
  const approve = await request(`/api/v1/commercial-exec001/admin/billing/orders/${orderId}/approve`, admin, 'POST', {
    evidenceRef: confirm.body.data.evidenceRef
  });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  assert.equal(approve.body.data.state, 'payment_verified');
  assert.ok(approve.body.data.approvedBy);
  assert.ok(approve.body.data.approvedAt);

  /* 5. Admin grants license (atomic: CommercialLicense + LicenseScope + audit + outbox) */
  const grant = await request(`/api/v1/commercial-exec001/admin/billing/orders/${orderId}/grant-license`, admin, 'POST');
  assert.equal(grant.status, 200, JSON.stringify(grant.body));
  assert.equal(grant.body.data.order.state, 'active');
  assert.ok(grant.body.data.commercialLicense.id);
  assert.ok(grant.body.data.license.id);
  assert.equal(grant.body.data.license.commercialLicenseId, grant.body.data.commercialLicense.id);
  assert.deepEqual(grant.body.data.commercialLicense.routes, ['checkout']);
  assert.deepEqual(grant.body.data.commercialLicense.methods, ['card']);
  assert.deepEqual(grant.body.data.commercialLicense.currencies, ['EUR', 'BRL']);

  /* Verify audit event exists */
  const audit = await request('/api/v1/commercial-exec001/admin/audit', admin);
  assert.equal(audit.status, 200);
  const licenseEvents = audit.body.data.filter((e: { action: string }) => e.action === 'LICENSE_GRANTED');
  assert.ok(licenseEvents.length > 0);

  /* Verify Telegram outbox entry */
  const outbox = await prisma.notificationOutbox.findFirst({
    where: { idempotencyKey: `license_granted_${orderId}` }
  });
  assert.ok(outbox);
  assert.equal(outbox.channel, 'telegram');
  assert.equal(outbox.status, 'pending');
  } finally {
    if (prev === undefined) delete process.env.XPAY_LEGACY_BILLING_ENABLED;
    else process.env.XPAY_LEGACY_BILLING_ENABLED = prev;
  }
});

test('Billing: cannot approve without evidenceRef', async () => {
  const prev = process.env.XPAY_LEGACY_BILLING_ENABLED;
  process.env.XPAY_LEGACY_BILLING_ENABLED = 'true';
  try {
  const idempotencyKey = `bill_noev_${randomUUID()}`;
  const create = await request('/api/v1/commercial-exec001/merchant/billing/orders', merchant, 'POST', {
    railId: rail,
    orderReference: `ORD_NOEV_${randomUUID()}`,
    amount: 1000,
    currency: 'EUR',
    idempotencyKey,
    entitlementSnapshot: { planCode: 'STARTER', planVersion: 1 }
  });
  assert.equal(create.status, 201);
  const orderId = create.body.data.id;

  await request(`/api/v1/commercial-exec001/merchant/billing/orders/${orderId}/declare-payment`, merchant, 'POST', {
    reference: `ref_${randomUUID()}`
  });
  await request(`/api/v1/commercial-exec001/merchant/billing/orders/${orderId}/confirm-payment`, merchant, 'POST', {
    evidenceRef: `ev_${randomUUID()}`
  });

  /* Approve without evidenceRef should fail */
  const approve = await request(`/api/v1/commercial-exec001/admin/billing/orders/${orderId}/approve`, admin, 'POST', {});
  assert.equal(approve.status, 400);
  assert.equal(approve.body.error.code, 'BAD_REQUEST');
  } finally {
    if (prev === undefined) delete process.env.XPAY_LEGACY_BILLING_ENABLED;
    else process.env.XPAY_LEGACY_BILLING_ENABLED = prev;
  }
});
