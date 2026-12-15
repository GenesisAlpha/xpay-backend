import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import express from 'express';
import prisma from '../src/core/prisma';
import { authMiddleware } from '../src/middleware/auth.middleware';
import { issueSessionToken } from '../src/modules/auth/credentials';
import observerAdminRoutes from '../src/modules/observer/observer-admin.routes';
import {
  getMerchantObserverAnalyticalSummary,
  handleUntaggedStripeObserverEvent,
  reconcileStripeObserverPayments
} from '../src/modules/observer/stripe-observer-binding.service';

const adminId = randomUUID();
const luanId = randomUUID();
const otherMerchantId = randomUUID();
const lbusinessStoreId = randomUUID();

const app = express();
app.use(express.json());
app.use('/api/v1/admin/observer', authMiddleware, observerAdminRoutes);
app.get('/api/v1/observer/live-summary', authMiddleware, async (req: any, res) => {
  res.json({ success: true, data: await getMerchantObserverAnalyticalSummary(req.merchantId) });
});

let server: ReturnType<typeof app.listen>;
let baseUrl: string;

before(async () => {
  const db = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(db.hostname, '127.0.0.1');
  assert.match(db.pathname, /^\/xpay_test_[a-z0-9_]+$/);

  await prisma.$executeRaw`
    INSERT INTO merchants (id, email, name, password_hash, status, tier, updated_at)
    VALUES
      (${adminId}::uuid, ${`obs-adm-${adminId}@example.test`}, 'Obs Admin', 'fixture', 'active', 'TIER_A_PLATFORM', now()),
      (${luanId}::uuid, ${`obs-luan-${luanId}@example.test`}, 'LuanBusiness', 'fixture', 'active', 'TIER_C_STANDARD', now()),
      (${otherMerchantId}::uuid, ${`obs-other-${otherMerchantId}@example.test`}, 'Other Merchant', 'fixture', 'active', 'TIER_C_STANDARD', now())
  `;
  await prisma.wallet.create({
    data: { merchantId: luanId, currency: 'EUR', balance: 19.15, available: 0, reserved: 0 }
  });
  await prisma.$executeRaw`
    INSERT INTO stores (id, merchant_id, store_code, name, processing_mode, status, observer_config)
    VALUES (
      ${lbusinessStoreId}::uuid,
      ${luanId}::uuid,
      ${`LB-${lbusinessStoreId.slice(0, 8)}`},
      'LBusiness Observer Test',
      'OBSERVER',
      'active',
      '{"webhookSecret":"test-redacted-signing-value","observerMerchantEmail":"lb@xpay.expert"}'::jsonb
    )
  `;

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  }
  await prisma.$disconnect();
});

async function req(path: string, actorId: string, method = 'GET', body?: object) {
  const headers = new Headers();
  headers.set('Authorization', `Bearer ${issueSessionToken(actorId, 'ADMIN', 'fixture')}`);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const res = await fetch(baseUrl + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json() };
}

function makeFakeStripe(sessionsByPi: Record<string, any>, chargesById: Record<string, any>, pis: any[]) {
  return {
    checkout: {
      sessions: {
        list: async ({ payment_intent }: { payment_intent: string }) => ({
          data: sessionsByPi[payment_intent] ? [sessionsByPi[payment_intent]] : []
        })
      }
    },
    charges: {
      retrieve: async (id: string) => chargesById[id] ?? null
    },
    paymentIntents: {
      retrieve: async (id: string) => pis.find(p => p.id === id),
      list: async () => ({ data: pis })
    }
  } as any;
}

test('Observer Admin enforces requireAdmin, redacts secrets, and binds campaign to LBusiness', async () => {
  // Non-admin rejected with 403
  const nonAdmin = await req('/api/v1/admin/observer/bindings', luanId);
  assert.equal(nonAdmin.status, 403);

  // Admin reads bindings with webhookSecret redacted
  const list = await req('/api/v1/admin/observer/bindings', adminId);
  assert.equal(list.status, 200);
  assert.ok(!JSON.stringify(list.body).includes('test-redacted-signing-value'));

  // Admin binds gabriel campaign origin to LBusiness
  const put = await req(`/api/v1/admin/observer/bindings/${lbusinessStoreId}`, adminId, 'PUT', {
    bindings: [
      {
        id: 'gabriel-campaign-live',
        provider: 'stripe',
        signerScope: 'platform',
        livemode: true,
        campaignSlug: 'gabriel',
        urlOrigins: ['https://giveside-gabriel-campaign.vercel.app'],
        enabled: true
      }
    ]
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.data.observerConfig.observerBindings.length, 1);
});

test('Authorized campaign matches idempotently without crediting Orchestrator wallet; unknown origin & test mode are unmatched and persisted', async () => {
  const pi1 = `pi_gabriel_1000_${randomUUID().slice(0, 8)}`;
  const pi2 = `pi_gabriel_500_${randomUUID().slice(0, 8)}`;
  const piUnknown = `pi_other_campaign_${randomUUID().slice(0, 8)}`;
  const piTestMode = `pi_gabriel_test_${randomUUID().slice(0, 8)}`;

  const availFuture = Math.floor(Date.now() / 1000) + 86400 * 3;
  const fakeStripe = makeFakeStripe(
    {
      [pi1]: {
        id: 'cs_live_1',
        success_url: 'https://giveside-gabriel-campaign.vercel.app/obrigado?session_id={CHECKOUT_SESSION_ID}',
        cancel_url: 'https://giveside-gabriel-campaign.vercel.app/',
        customer_details: { email: 'donor1@example.test', name: 'Donor 1' },
        metadata: {}
      },
      [pi2]: {
        id: 'cs_live_2',
        success_url: 'https://giveside-gabriel-campaign.vercel.app/obrigado',
        cancel_url: 'https://giveside-gabriel-campaign.vercel.app/',
        customer_details: { email: 'donor2@example.test', name: 'Donor 2' },
        metadata: {}
      },
      [piUnknown]: {
        id: 'cs_live_unknown',
        success_url: 'https://unrelated-merchant.example.com/done',
        cancel_url: 'https://unrelated-merchant.example.com/',
        metadata: {}
      },
      [piTestMode]: {
        id: 'cs_test_1',
        success_url: 'https://giveside-gabriel-campaign.vercel.app/obrigado',
        metadata: {}
      }
    },
    {
      ch_1: {
        id: 'ch_1',
        balance_transaction: { currency: 'eur', fee: 40, net: 960, available_on: availFuture }
      },
      ch_2: {
        id: 'ch_2',
        balance_transaction: { currency: 'eur', fee: 32, net: 468, available_on: availFuture }
      }
    },
    [
      { id: pi1, amount: 1000, currency: 'eur', status: 'succeeded', livemode: true, latest_charge: 'ch_1', metadata: {}, created: Math.floor(Date.now() / 1000) },
      { id: pi2, amount: 500, currency: 'eur', status: 'succeeded', livemode: true, latest_charge: 'ch_2', metadata: {}, created: Math.floor(Date.now() / 1000) },
      { id: piUnknown, amount: 2500, currency: 'eur', status: 'succeeded', livemode: true, latest_charge: null, metadata: {}, created: Math.floor(Date.now() / 1000) }
    ]
  );

  // 1. Live webhook matches pi1 (EUR 10.00)
  const r1 = await handleUntaggedStripeObserverEvent({
    eventId: `evt_${pi1}`,
    eventType: 'payment_intent.succeeded',
    livemode: true,
    paymentIntent: { id: pi1, amount: 1000, currency: 'eur', status: 'succeeded', livemode: true, latest_charge: 'ch_1', metadata: {} },
    signer: { platform: true, vaultIds: new Set() },
    stripeClient: fakeStripe
  });
  assert.equal(r1.matched, true);
  assert.equal(r1.store?.id, lbusinessStoreId);
  assert.equal(r1.context.externalNetMajor, 9.6);

  // 2. Replay of pi1 is 100% idempotent (no duplicate transaction or observation)
  const r1Replay = await handleUntaggedStripeObserverEvent({
    eventId: `evt_${pi1}`,
    eventType: 'payment_intent.succeeded',
    livemode: true,
    paymentIntent: { id: pi1, amount: 1000, currency: 'eur', status: 'succeeded', livemode: true, latest_charge: 'ch_1', metadata: {} },
    signer: { platform: true, vaultIds: new Set() },
    stripeClient: fakeStripe
  });
  assert.equal(r1Replay.matched, true);
  assert.equal(await prisma.transaction.count({ where: { providerId: pi1 } }), 1);
  assert.equal(await prisma.observation.count({ where: { storeId: lbusinessStoreId, externalReference: pi1 } }), 1);

  // 3. Test-mode event with same origin MUST NOT match live binding
  const rTest = await handleUntaggedStripeObserverEvent({
    eventId: `evt_${piTestMode}`,
    eventType: 'payment_intent.succeeded',
    livemode: false,
    paymentIntent: { id: piTestMode, amount: 1000, currency: 'eur', status: 'succeeded', livemode: false, metadata: {} },
    signer: { platform: true, vaultIds: new Set() },
    stripeClient: fakeStripe
  });
  assert.equal(rTest.matched, false);
  assert.ok(rTest.reconciliationCaseId);

  // 4. Reconciliation backfills pi2 (EUR 5.00), skips already-present pi1, and persists piUnknown as unmatched!
  const rec = await reconcileStripeObserverPayments({
    paymentIntentIds: [pi1, pi2, piUnknown],
    stripeClient: fakeStripe
  });
  assert.equal(rec.ok, true);
  assert.equal(rec.alreadyPresent, 1);
  assert.equal(rec.recorded, 1);
  assert.equal(rec.unmatched, 1);
  assert.equal(await prisma.transaction.count({ where: { providerId: piUnknown } }), 0);

  // 5. Orchestrator wallet balance for LuanBusiness MUST remain untouched (19.15)!
  const wallet = await prisma.wallet.findFirst({ where: { merchantId: luanId, currency: 'EUR' } });
  assert.equal(Number(wallet?.balance), 19.15);

  // 6. Observer analytical summary shows EUR 15.00 gross, 0.72 external fees, 14.28 external net, isolated per merchant
  const summaryLuan = await req('/api/v1/observer/live-summary', luanId);
  assert.equal(summaryLuan.status, 200);
  assert.equal(summaryLuan.body.data.byCurrency[0].grossVolume, 15);
  assert.equal(summaryLuan.body.data.byCurrency[0].externalFees, 0.72);
  assert.equal(summaryLuan.body.data.byCurrency[0].externalNetVolume, 14.28);

  const summaryOther = await req('/api/v1/observer/live-summary', otherMerchantId);
  assert.equal(summaryOther.status, 200);
  assert.equal(summaryOther.body.data.byCurrency.length, 0);

  // 7. Admin unmatched endpoint lists the open reconciliation cases
  const unmatchedRes = await req('/api/v1/admin/observer/unmatched', adminId);
  assert.equal(unmatchedRes.status, 200);
  assert.ok(unmatchedRes.body.data.length >= 2);
});
