import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { test } from 'node:test';
import type { Request, Response } from 'express';
import Stripe from 'stripe';

const databaseUrl = process.env.XPAY_TEST_DATABASE_URL;
if (!databaseUrl || new URL(databaseUrl).hostname !== '127.0.0.1') {
  throw new Error('Set XPAY_TEST_DATABASE_URL to a migrated PostgreSQL test database on 127.0.0.1.');
}
process.env.DATABASE_URL = databaseUrl;
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.ENCRYPTION_MASTER_KEY = randomBytes(32).toString('hex');
process.env.STRIPE_WEBHOOK_SECRET = '';

function createResponse() {
  let status = 200;
  let body: any;
  const res = {
    status(code: number) { status = code; return this; },
    json(value: unknown) { body = value; return this; }
  } as Response;
  return { res, result: () => ({ status, body }) };
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return address.port;
}

test('checkout sessions stay independent and direct replays preserve the original amount', async () => {
  const { hashApiKey } = await import('../src/core/utils/api-key');
  const { encryptCredentials } = await import('../src/core/utils/vault-crypto');
  const { default: prisma } = await import('../src/core/prisma');
  const { executePayment } = await import('../src/modules/payments/services/payment.service');
  const { processDirectCharge } = await import('../src/modules/payments/controllers/direct.controller');
  const { handleStripeWebhook } = await import('../src/modules/payments/controllers/stripe.webhook');
  const { storeCheckoutAmount } = await import('../src/modules/checkout/services/checkout-amount');
  const owner = randomUUID();
  const accountSecret = 'sk_test_local_only';
  const webhookSecret = 'whsec_local_only';
  const providerCreates = new Map<string, {
    id: string; currency: string; amount: number; client_secret: string;
    status: string; metadata: Record<string, string>
  }>();
  let requestsToCreate = 0;
  let loseNextCreateResponse = false;
  const provider = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const payload = new URLSearchParams(data);
    let intent;
    if (req.method === 'POST' && req.url === '/v1/payment_intents') {
      requestsToCreate++;
      const key = String(req.headers['idempotency-key']);
      intent = providerCreates.get(key);
      if (!intent) {
        const id = `pi_local_${providerCreates.size + 1}`;
        intent = {
          id,
          currency: String(payload.get('currency')),
          amount: Number(payload.get('amount')),
          client_secret: `${id}_secret_local`,
          status: 'requires_action',
          metadata: { xpay_transaction_id: String(payload.get('metadata[xpay_transaction_id]')) }
        };
        providerCreates.set(key, intent);
      }
      if (loseNextCreateResponse) {
        loseNextCreateResponse = false;
        res.writeHead(500, { 'content-type': 'application/json', 'stripe-should-retry': 'false', connection: 'close' });
        res.end(JSON.stringify({ error: { type: 'api_error', message: 'Response lost after acceptance' } }));
        return;
      }
    } else if (req.method === 'GET') {
      intent = Array.from(providerCreates.values()).find(value => req.url === `/v1/payment_intents/${value.id}`);
    }
    res.writeHead(intent ? 200 : 404, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(intent ?? { error: { type: 'invalid_request_error', message: 'Unknown fixture' } }));
  });

  try {
    process.env.STRIPE_API_BASE = `http://127.0.0.1:${await listen(provider)}`;
    await prisma.merchant.create({
      data: { id: owner, email: `${owner}@example.test`, name: 'Provider fixture', passwordHash: 'unused' }
    });
    const store = await prisma.store.create({
      data: { merchantId: owner, storeCode: randomUUID(), name: 'Store A', status: 'active', routingRules: { card: 'stripe' } }
    });
    const otherStore = await prisma.store.create({
      data: { merchantId: owner, storeCode: randomUUID(), name: 'Store B', status: 'active', routingRules: { card: 'stripe' } }
    });
    await prisma.gatewayVault.create({
      data: { merchantId: owner, provider: 'stripe', isActive: true, credentialsCipher: encryptCredentials({
        secretKey: accountSecret, publicKey: 'pk_test_local_only', webhookSecret
      }) }
    });

    const makeSession = () => prisma.checkoutSession.create({
      data: {
        merchantId: owner, storeId: store.id, reference: 'SAME-CHECKOUT-REFERENCE',
        amount: storeCheckoutAmount(500), currency: 'EUR', expiresAt: new Date(Date.now() + 60_000)
      }
    });
    const [first, second] = await Promise.all([makeSession(), makeSession()]);
    const request = {
      amount: 500, currency: 'EUR', paymentMethod: 'card', merchantReference: first.reference!,
      storeId: store.id, metadata: {}
    };
    const [one, two] = await Promise.all([
      executePayment({ ...request, checkoutSessionId: first.id }),
      executePayment({ ...request, checkoutSessionId: second.id })
    ]);
    assert.notEqual(one.transactionId, two.transactionId);
    assert.notEqual(one.checkoutData.providerTxId, two.checkoutData.providerTxId);
    assert.equal((await executePayment({ ...request, checkoutSessionId: first.id })).transactionId, one.transactionId);
    assert.equal(requestsToCreate, 2);

    const eventBody = JSON.stringify({
      id: 'evt_checkout_fixture', type: 'payment_intent.succeeded', livemode: false,
      data: { object: {
        id: one.checkoutData.providerTxId, amount: 500, amount_received: 500, currency: 'eur',
        status: 'succeeded', metadata: { xpay_transaction_id: one.transactionId }
      } }
    });
    const signature = new Stripe(accountSecret).webhooks.generateTestHeaderString({ payload: eventBody, secret: webhookSecret });
    const notify = async () => {
      const response = createResponse();
      await handleStripeWebhook({ body: Buffer.from(eventBody), headers: { 'stripe-signature': signature } } as Request, response.res);
      assert.equal(response.result().status, 200);
    };
    await notify();
    await notify();

    const [firstState, secondState] = await Promise.all([
      prisma.checkoutSession.findUniqueOrThrow({ where: { id: first.id } }),
      prisma.checkoutSession.findUniqueOrThrow({ where: { id: second.id } })
    ]);
    assert.equal(firstState.status, 'succeeded');
    assert.equal(secondState.status, 'pending');
    assert.equal(await prisma.walletMovement.count({ where: { merchantId: owner, reference: one.transactionId } }), 1);

    const directKey = randomUUID();
    const otherKey = randomUUID();
    await prisma.apiKey.createMany({
      data: [
        { storeId: store.id, name: 'Fixture A', scopes: [], keyHash: hashApiKey(directKey), keyPrefix: directKey.slice(0, 8), environment: 'test' },
        { storeId: otherStore.id, name: 'Fixture B', scopes: [], keyHash: hashApiKey(otherKey), keyPrefix: otherKey.slice(0, 8), environment: 'test' }
      ]
    });
    const direct = async (key: string, amount: number, reference = 'DIRECT-ORDER-FIXTURE') => {
      const response = createResponse();
      await processDirectCharge({
        headers: { 'x-api-key': key },
        body: { amount, currency: 'JPY', reference }
      } as unknown as Request, response.res);
      return response.result();
    };
    const charge = await direct(directKey, 500);
    assert.equal(charge.status, 200);
    const transaction = await prisma.transaction.findUniqueOrThrow({ where: { id: charge.body.transactionId } });
    assert.equal(transaction.amount.toNumber(), 500);
    assert.equal((await direct(directKey, 500)).body.transactionId, transaction.id);
    assert.equal((await direct(directKey, 501)).status, 409);
    assert.equal((await direct(otherKey, 500)).status, 409);
    assert.equal(requestsToCreate, 3);

    loseNextCreateResponse = true;
    const uncertainReference = 'DIRECT-ORDER-UNCERTAIN';
    assert.equal((await direct(directKey, 200, uncertainReference)).status, 500);
    const uncertainTransaction = await prisma.transaction.findUniqueOrThrow({ where: { reference: uncertainReference } });
    assert.equal(uncertainTransaction.providerId, null);
    assert.ok(providerCreates.has(`xpay_direct_${uncertainTransaction.id}`));
    const replay = await direct(directKey, 200, uncertainReference);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.providerId, providerCreates.get(`xpay_direct_${uncertainTransaction.id}`)?.id);
    assert.equal(requestsToCreate, 5);
    assert.equal(providerCreates.size, 4);
  } finally {
    delete process.env.STRIPE_API_BASE;
    try {
      await prisma.merchant.deleteMany({ where: { id: owner } });
    } finally {
      await Promise.all([
        prisma.$disconnect(),
        new Promise<void>(resolve => provider.close(() => resolve()))
      ]);
    }
  }
});
