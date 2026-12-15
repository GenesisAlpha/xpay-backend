import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import express from 'express';
import prisma from '../src/core/prisma';
import { authMiddleware } from '../src/middleware/auth.middleware';
import { issueSessionToken } from '../src/modules/auth/credentials';
import marketplaceRoutes from '../src/modules/marketplace/marketplace.routes';
import exec001Routes from '../src/modules/commercial/exec001-commercial.routes';
import { ControlPlaneService } from '../src/modules/control-plane/control-plane.service';

const adminId = randomUUID();
const merchantAId = randomUUID();
const merchantBId = randomUUID();
const railEurId = randomUUID();

const app = express();
app.use(express.json());
app.use('/api/v1/marketplace', marketplaceRoutes);
app.use('/api/v1/commercial-exec001', authMiddleware, exec001Routes);

let server: ReturnType<typeof app.listen>;
let baseUrl: string;
const prevEnv = {
  mkt: process.env.XPAY_MARKETPLACE_ENABLED,
  pay: process.env.XPAY_MARKETPLACE_PAYMENT_ENABLED,
  legacy: process.env.XPAY_LEGACY_BILLING_ENABLED
};

before(async () => {
  const db = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(db.hostname, '127.0.0.1');
  assert.match(db.pathname, /^\/xpay_test_[a-z0-9_]+$/);

  await prisma.$executeRaw`
    INSERT INTO merchants (id, email, name, password_hash, status, tier, updated_at)
    VALUES
      (${adminId}::uuid, ${`mkt-admin-${adminId}@example.test`}, 'Mkt Admin', 'fixture', 'active', 'TIER_A_PLATFORM', now()),
      (${merchantAId}::uuid, ${`mkt-a-${merchantAId}@example.test`}, 'Mkt Merchant A', 'fixture', 'active', 'TIER_C_STANDARD', now()),
      (${merchantBId}::uuid, ${`mkt-b-${merchantBId}@example.test`}, 'Mkt Merchant B', 'fixture', 'active', 'TIER_C_STANDARD', now())
  `;
  await prisma.$executeRaw`
    INSERT INTO wallets (id, merchant_id, currency, balance, available_balance, reserved_balance, updated_at)
    VALUES (${randomUUID()}::uuid, ${merchantAId}::uuid, 'EUR', 0, 0, 0, now())
    ON CONFLICT DO NOTHING
  `;
  await prisma.$executeRaw`
    INSERT INTO platform_billing_rails (id, rail, beneficiary_ref, config_json, is_active, created_at, updated_at)
    VALUES (${railEurId}::uuid, 'eur_iban', 'UNAPPROVED_PLACEHOLDER', '{"secret":"do-not-leak"}'::jsonb, true, now(), now())
    ON CONFLICT (rail) DO UPDATE
      SET beneficiary_ref = 'UNAPPROVED_PLACEHOLDER',
          config_json = '{"secret":"do-not-leak"}'::jsonb,
          is_active = true,
          updated_at = now()
  `;

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (prevEnv.mkt === undefined) delete process.env.XPAY_MARKETPLACE_ENABLED;
  else process.env.XPAY_MARKETPLACE_ENABLED = prevEnv.mkt;
  if (prevEnv.pay === undefined) delete process.env.XPAY_MARKETPLACE_PAYMENT_ENABLED;
  else process.env.XPAY_MARKETPLACE_PAYMENT_ENABLED = prevEnv.pay;
  if (prevEnv.legacy === undefined) delete process.env.XPAY_LEGACY_BILLING_ENABLED;
  else process.env.XPAY_LEGACY_BILLING_ENABLED = prevEnv.legacy;

  if (server) {
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  }
  await prisma.$disconnect();
});

async function req(path: string, actorId?: string, method = 'GET', body?: object, claimedRole = 'ADMIN') {
  const headers = new Headers();
  if (actorId) {
    headers.set('Authorization', `Bearer ${issueSessionToken(actorId, claimedRole, 'fixture')}`);
  }
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

test('Marketplace feature flags default to disabled (503) and enforce DB-verified requireAdmin', async () => {
  delete process.env.XPAY_MARKETPLACE_ENABLED;
  delete process.env.XPAY_MARKETPLACE_PAYMENT_ENABLED;

  const offCatalog = await req('/api/v1/marketplace/catalog');
  assert.equal(offCatalog.status, 503);
  assert.equal(offCatalog.body.error.code, 'MARKETPLACE_DISABLED');

  process.env.XPAY_MARKETPLACE_ENABLED = 'true';

  // Even when a non-admin JWT claims role='ADMIN', DB-verified requireAdmin MUST reject with 403
  const nonAdminCatalog = await req('/api/v1/marketplace/admin/catalog', merchantAId, 'GET', undefined, 'ADMIN');
  assert.equal(nonAdminCatalog.status, 403);
  assert.equal(nonAdminCatalog.body.error.code, 'FORBIDDEN');

  const nonAdminReqs = await req('/api/v1/marketplace/admin/requests', merchantAId, 'GET', undefined, 'ADMIN');
  assert.equal(nonAdminReqs.status, 403);

  const nonAdminExec001 = await req('/api/v1/commercial-exec001/admin/licenses', merchantAId, 'GET', undefined, 'ADMIN');
  assert.equal(nonAdminExec001.status, 403);

  // Admin can access admin catalog (sees PUBLISHED + DRAFT)
  const adminCatalog = await req('/api/v1/marketplace/admin/catalog', adminId);
  assert.equal(adminCatalog.status, 200);
  const slugs = adminCatalog.body.data.map((o: { slug: string }) => o.slug);
  assert.ok(slugs.includes('uk'));
  assert.ok(slugs.includes('d0-limited'));
});

test('Marketplace catalog hides drafts, rejects price tampering, enforces idempotency and tenant isolation', async () => {
  process.env.XPAY_MARKETPLACE_ENABLED = 'true';
  delete process.env.XPAY_MARKETPLACE_PAYMENT_ENABLED;

  const pubCatalog = await req('/api/v1/marketplace/catalog');
  assert.equal(pubCatalog.status, 200);
  const pubSlugs = pubCatalog.body.data.map((o: { slug: string }) => o.slug);
  assert.ok(pubSlugs.includes('uk'));
  assert.ok(!pubSlugs.includes('d0-limited'), 'DRAFT license offer must not appear in public catalog');

  // Draft offer rejected
  const draftReq = await req('/api/v1/marketplace/requests', merchantAId, 'POST', {
    offerSlug: 'd0-limited',
    currency: 'EUR',
    idempotencyKey: randomUUID()
  });
  assert.equal(draftReq.status, 404);
  assert.equal(draftReq.body.error.code, 'OFFER_UNAVAILABLE');

  // Price tampering (extra field rejected by strictObject)
  const tamper = await req('/api/v1/marketplace/requests', merchantAId, 'POST', {
    offerSlug: 'uk',
    currency: 'EUR',
    amountMinor: 1,
    idempotencyKey: randomUUID()
  });
  assert.equal(tamper.status, 400);
  assert.equal(tamper.body.error.code, 'INVALID_REQUEST');

  // Valid request uses server-authoritative price (50000 minor EUR for uk)
  const idemKey = randomUUID();
  const created = await req('/api/v1/marketplace/requests', merchantAId, 'POST', {
    offerSlug: 'uk',
    currency: 'EUR',
    idempotencyKey: idemKey
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.amountMinor, 50000);
  assert.equal(created.body.data.currency, 'EUR');
  assert.equal(created.body.data.status, 'REQUESTED');
  const reqId = created.body.data.id;

  // Idempotent replay returns same request
  const replay = await req('/api/v1/marketplace/requests', merchantAId, 'POST', {
    offerSlug: 'uk',
    currency: 'EUR',
    idempotencyKey: idemKey
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.data.id, reqId);

  // Idempotency mismatch (different currency/offer) returns 409
  const mismatch = await req('/api/v1/marketplace/requests', merchantAId, 'POST', {
    offerSlug: 'fr',
    currency: 'EUR',
    idempotencyKey: idemKey
  });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error.code, 'IDEMPOTENCY_MISMATCH');

  // Tenant isolation: merchantB cannot view merchantA payment status or list merchantA request
  const otherPay = await req(`/api/v1/marketplace/requests/${reqId}/payment`, merchantBId);
  assert.equal(otherPay.status, 404);
  assert.equal(otherPay.body.error.code, 'REQUEST_NOT_FOUND');

  const listB = await req('/api/v1/marketplace/requests', merchantBId);
  assert.equal(listB.status, 200);
  assert.ok(!listB.body.data.some((r: { id: string }) => r.id === reqId));
});

test('Marketplace manual checkout: approved rail required, expired quote, unique receipt, legacy bypass blocked, zero wallet/license side effects', async () => {
  process.env.XPAY_MARKETPLACE_ENABLED = 'true';
  delete process.env.XPAY_MARKETPLACE_PAYMENT_ENABLED;

  const r1 = await req('/api/v1/marketplace/requests', merchantAId, 'POST', {
    offerSlug: 'uk',
    currency: 'EUR',
    idempotencyKey: randomUUID()
  });
  assert.equal(r1.status, 201);
  const req1Id = r1.body.data.id;

  // Payment flag OFF blocks admin issuing payment
  const issueOff = await req(`/api/v1/marketplace/admin/requests/${req1Id}/payment`, adminId, 'POST', {});
  assert.equal(issueOff.status, 503);
  assert.equal(issueOff.body.error.code, 'PAYMENT_DISABLED');

  // Enable payment flag for staging verification
  process.env.XPAY_MARKETPLACE_PAYMENT_ENABLED = 'true';

  // Cannot issue before APPROVED
  const issueBeforeApprove = await req(`/api/v1/marketplace/admin/requests/${req1Id}/payment`, adminId, 'POST', {});
  assert.equal(issueBeforeApprove.status, 409);
  assert.equal(issueBeforeApprove.body.error.code, 'REVIEW_REQUIRED');

  // Admin approves request
  const approved = await req(`/api/v1/marketplace/admin/requests/${req1Id}`, adminId, 'PATCH', { status: 'APPROVED' });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.status, 'APPROVED');

  // Unapproved rail config is rejected and never leaks secret
  const unapprovedRail = await req(`/api/v1/marketplace/admin/requests/${req1Id}/payment`, adminId, 'POST', {});
  assert.equal(unapprovedRail.status, 409);
  assert.equal(unapprovedRail.body.error.code, 'BENEFICIARY_NOT_APPROVED');
  assert.ok(!JSON.stringify(unapprovedRail.body).includes('do-not-leak'));

  // Configure approved public beneficiary on eur_iban rail
  await prisma.$executeRaw`
    UPDATE platform_billing_rails
    SET config_json = '{"secret":"still-hidden","marketplacePayment":{"rail":"eur_iban","approved":true,"beneficiary":"XPAY Staging Test Ltd","iban":"PT50000201231234567890154"}}'::jsonb
    WHERE rail = 'eur_iban'
  `;

  // Issue billing order
  const issued = await req(`/api/v1/marketplace/admin/requests/${req1Id}/payment`, adminId, 'POST', {});
  assert.equal(issued.status, 201, JSON.stringify(issued.body));
  const orderId = issued.body.data.id;
  assert.equal(issued.body.data.orderReference, `XPAY-MKT-${req1Id}`);

  // Merchant sees sanitized payment instructions (no secret, no approved flag)
  const payView = await req(`/api/v1/marketplace/requests/${req1Id}/payment`, merchantAId);
  assert.equal(payView.status, 200);
  assert.equal(payView.body.data.payable, true);
  assert.equal(payView.body.data.paymentInstructions.iban, 'PT50000201231234567890154');
  assert.equal(payView.body.data.paymentInstructions.approved, undefined);
  assert.ok(!JSON.stringify(payView.body).includes('still-hidden'));

  // Legacy billing endpoints & ControlPlaneService reject marketplace orders even if legacy flag is forced on
  process.env.XPAY_LEGACY_BILLING_ENABLED = 'true';
  const legacyApprove = await req(`/api/v1/commercial-exec001/admin/billing/orders/${orderId}/approve`, adminId, 'POST', { evidenceRef: 'bypass' });
  assert.equal(legacyApprove.status, 409);
  assert.equal(legacyApprove.body.error.code, 'MARKETPLACE_ORDER_USE_MARKETPLACE_API');
  const legacyGrant = await req(`/api/v1/commercial-exec001/admin/billing/orders/${orderId}/grant-license`, adminId, 'POST');
  assert.equal(legacyGrant.status, 409);
  assert.equal(legacyGrant.body.error.code, 'MARKETPLACE_ORDER_USE_MARKETPLACE_API');
  const cpBypass = await ControlPlaneService.approvePlatformBillingOrder({ merchantId: adminId } as any, orderId, { evidenceRef: 'bypass' });
  assert.equal(cpBypass.success, false);
  assert.equal((cpBypass as any).error.code, 'MARKETPLACE_ORDER_USE_MARKETPLACE_API');
  delete process.env.XPAY_LEGACY_BILLING_ENABLED;

  // Expired quote hides instructions and blocks declare-payment
  await prisma.platformBillingOrder.update({
    where: { id: orderId },
    data: { quoteExpiry: new Date(Date.now() - 60000) }
  });
  const expiredView = await req(`/api/v1/marketplace/requests/${req1Id}/payment`, merchantAId);
  assert.equal(expiredView.body.data.payable, false);
  assert.equal(expiredView.body.data.paymentInstructions, null);
  const expiredDeclare = await req(`/api/v1/marketplace/requests/${req1Id}/declare-payment`, merchantAId, 'POST', { reference: 'TX-EXPIRED' });
  assert.equal(expiredDeclare.status, 409);
  assert.equal(expiredDeclare.body.error.code, 'ORDER_NOT_PAYABLE');

  // Restore valid expiry and declare payment
  await prisma.platformBillingOrder.update({
    where: { id: orderId },
    data: { quoteExpiry: new Date(Date.now() + 86400000) }
  });
  const declared = await req(`/api/v1/marketplace/requests/${req1Id}/declare-payment`, merchantAId, 'POST', { reference: 'SEPA-REF-001' });
  assert.equal(declared.status, 200);
  assert.equal(declared.body.data.state, 'payment_declared');

  // Telegram outbox row created; fulfill still blocked until verified
  const outbox = await prisma.notificationOutbox.findUnique({ where: { idempotencyKey: `marketplace-declared:${req1Id}` } });
  assert.ok(outbox);
  assert.equal(outbox.channel, 'telegram');
  const prematureFulfill = await req(`/api/v1/marketplace/admin/requests/${req1Id}/fulfill`, adminId, 'POST');
  assert.equal(prematureFulfill.status, 409);
  assert.equal(prematureFulfill.body.error.code, 'PAYMENT_REQUIRED');

  // Wrong amount rejected on verify-payment
  const sharedReceipt = `BANK-RCPT-${randomUUID()}`;
  const wrongAmt = await req(`/api/v1/marketplace/admin/requests/${req1Id}/verify-payment`, adminId, 'POST', {
    externalReceiptId: sharedReceipt,
    evidenceRef: 'statement-line-1',
    amountMinor: 49999,
    currency: 'EUR',
    confirmedReceived: true
  });
  assert.equal(wrongAmt.status, 409);
  assert.equal(wrongAmt.body.error.code, 'RECEIPT_MISMATCH');

  // Exact verification succeeds
  const verified = await req(`/api/v1/marketplace/admin/requests/${req1Id}/verify-payment`, adminId, 'POST', {
    externalReceiptId: sharedReceipt,
    evidenceRef: 'statement-line-1',
    amountMinor: 50000,
    currency: 'EUR',
    confirmedReceived: true
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.body.data.state, 'payment_verified');

  // Manual fulfillment succeeds and leaves wallet & license_scopes untouched
  const fulfilled = await req(`/api/v1/marketplace/admin/requests/${req1Id}/fulfill`, adminId, 'POST');
  assert.equal(fulfilled.status, 200);
  assert.equal(fulfilled.body.data.state, 'fulfilled');

  const wallet = await prisma.wallet.findFirst({ where: { merchantId: merchantAId, currency: 'EUR' } });
  assert.equal(Number(wallet?.balance ?? 0), 0);
  const licenses = await prisma.licenseScope.count({ where: { merchantId: merchantAId } });
  assert.equal(licenses, 0);

  // Second request attempting to reuse the exact same externalReceiptId on same rail MUST fail with 409 RECEIPT_ALREADY_USED
  const r2 = await req('/api/v1/marketplace/requests', merchantAId, 'POST', {
    offerSlug: 'uk',
    currency: 'EUR',
    idempotencyKey: randomUUID()
  });
  const req2Id = r2.body.data.id;
  await req(`/api/v1/marketplace/admin/requests/${req2Id}`, adminId, 'PATCH', { status: 'APPROVED' });
  await req(`/api/v1/marketplace/admin/requests/${req2Id}/payment`, adminId, 'POST', {});
  await req(`/api/v1/marketplace/requests/${req2Id}/declare-payment`, merchantAId, 'POST', { reference: 'SEPA-REF-002' });

  const dupReceipt = await req(`/api/v1/marketplace/admin/requests/${req2Id}/verify-payment`, adminId, 'POST', {
    externalReceiptId: sharedReceipt,
    evidenceRef: 'statement-line-2',
    amountMinor: 50000,
    currency: 'EUR',
    confirmedReceived: true
  });
  assert.equal(dupReceipt.status, 409);
  assert.equal(dupReceipt.body.error.code, 'RECEIPT_ALREADY_USED');
});
