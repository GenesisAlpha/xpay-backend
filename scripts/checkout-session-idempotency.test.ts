import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import prisma from '../src/core/prisma';
import { env } from '../src/core/env';
import { hashApiKey } from '../src/core/utils/api-key';
import { encryptCredentials } from '../src/core/utils/vault-crypto';
import checkoutRoutes from '../src/modules/checkout/routes/checkout.routes';

test('checkout creation deduplicates concurrent requests by Store and environment', async t => {
  const db = new URL(env.databaseUrl);
  assert.equal(db.hostname, '127.0.0.1');
  assert.match(db.pathname, /^\/xpay_test_[a-z0-9]+$/);

  const owner = randomUUID();
  t.after(async () => {
    try {
      await prisma.merchant.deleteMany({ where: { id: owner } });
    } finally {
      await prisma.$disconnect();
    }
  });
  await prisma.merchant.create({
    data: { id: owner, email: owner + '@example.test', name: 'Fixture merchant', passwordHash: 'unused', status: 'active' }
  });
  const createStore = () => prisma.store.create({
    data: { name: 'Fixture Store', merchantId: owner, storeCode: randomUUID(), status: 'active', routingRules: { card: 'stripe' } }
  });
  const [store, otherStore] = await Promise.all([createStore(), createStore()]);
  const createKey = async (storeId: string, environment: string, scopes: string[]) => {
    const key = randomUUID();
    await prisma.apiKey.create({
      data: { storeId, environment, scopes, name: 'Fixture key', keyHash: hashApiKey(key), keyPrefix: 'fixture' }
    });
    return key;
  };
  const [key, readKey, liveKey, otherKey] = await Promise.all([
    createKey(store.id, 'test', ['payments_write']),
    createKey(store.id, 'test', ['payments:read']),
    createKey(store.id, 'live', ['payments:write']),
    createKey(otherStore.id, 'test', ['payments_write'])
  ]);
  await prisma.gatewayVault.create({
    data: { merchantId: owner, storeId: store.id, provider: 'stripe', isActive: true,
      credentialsCipher: encryptCredentials({ secretKey: 'sk_test_fixture_only' }) }
  });

  const app = express();
  app.use(express.json());
  app.use('/checkout', checkoutRoutes);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/checkout';
  const idempotencyKey = randomUUID();
  const payload = { amount: 4200, currency: 'EUR', reference: 'DEMO-ORDER', metadata: { a: 1, b: 'ok' } };
  const create = (apiKey: string, body = payload) => fetch(base + '/session', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'idempotency-key': idempotencyKey, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

  assert.equal((await create(readKey)).status, 403);
  const replies = await Promise.all([create(key), create(key), create(key)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 200, 201]);
  const sessions = await Promise.all(replies.map(r => r.json()));
  const sessionId = sessions[0].data.sessionId;
  assert.equal(new Set(sessions.map(r => r.data.sessionId)).size, 1);
  assert.equal((await create(key, { ...payload, metadata: { b: 'ok', a: 1 } })).status, 200);
  assert.equal((await create(key, { ...payload, amount: 4201 })).status, 409);
  assert.equal((await create(key, { ...payload, reference: 'DEMO-OTHER' })).status, 409);
  await prisma.checkoutSession.update({ where: { id: sessionId }, data: { expiresAt: new Date(0) } });
  const expiredReplay = await create(key);
  assert.equal(expiredReplay.status, 200);
  assert.equal((await expiredReplay.json()).data.sessionId, sessionId);

  assert.equal((await create(otherKey)).status, 201);
  const liveReply = await create(liveKey);
  assert.equal(liveReply.status, 201);
  const liveSessionId = (await liveReply.json()).data.sessionId;
  assert.notEqual(liveSessionId, sessionId);
  const mismatch = await fetch(base + '/initiate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: liveSessionId, paymentMethod: 'card' })
  });
  assert.equal(mismatch.status, 400);
  assert.equal(await prisma.transaction.count({ where: { merchantId: owner } }), 0);
  assert.equal(await prisma.checkoutSession.count({ where: { merchantId: owner } }), 3);
});
