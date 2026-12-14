import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { env } from '../src/core/env';
import prisma from '../src/core/prisma';
import { authMiddleware } from '../src/middleware/auth.middleware';
import { issueSessionToken } from '../src/modules/auth/credentials';
import commerceRoutes from '../src/modules/commerce/routes/commerce.routes';
import publicPaymentLinkRoutes from '../src/modules/commerce/routes/public-payment-links.routes';

test('payment links create, redeem and count independent sessions in PostgreSQL', async t => {
  const testDatabase = new URL(env.databaseUrl).pathname.slice(1);
  assert.match(testDatabase, /^xpay_test_[a-z0-9_]+$/, 'Use a dedicated xpay_test_* database');
  const app = express();
  app.use(express.json());
  app.use('/api/v1/payment-links', publicPaymentLinkRoutes);
  app.use('/api/v1', authMiddleware, commerceRoutes);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const api = `http://127.0.0.1:${address.port}/api/v1/payment-links`;

  const fixtures: string[] = [];
  t.after(async () => {
    await prisma.merchant.deleteMany({ where: { id: { in: fixtures } } });
    await prisma.$disconnect();
  });

  async function merchant(name: string) {
    const fixture = await prisma.merchant.create({
      data: { name, email: `${randomUUID()}@example.invalid`, passwordHash: 'test fixture', status: 'active' }
    });
    fixtures.push(fixture.id);
    const store = await prisma.store.create({
      data: { merchantId: fixture.id, name, storeCode: randomUUID(), status: 'active', currency: 'EUR' }
    });
    return { ...fixture, store, token: issueSessionToken(fixture.id, 'MERCHANT', fixture.passwordHash) };
  }

  const shop = await merchant('Payment link fixture');
  const other = await merchant('Another merchant');

  async function request(path: string, method = 'GET', body?: unknown, token?: string, key?: string) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (key) headers['Idempotency-Key'] = key;
    const response = await fetch(api + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, response: await response.json() };
  }

  const create = (body: unknown) => request('', 'POST', body, shop.token);
  const fixedInput = { name: 'Reusable', kind: 'fixed', currency: 'EUR', storeId: shop.store.id, amountMinor: 1234 };
  const codeFrom = (url: string) => new URL(url).pathname.split('/').at(-1);
  const createLink = async (fields: unknown) => {
    const result = await create(fields);
    assert.equal(result.status, 201, JSON.stringify(result.response));
    const link = result.response.data;
    return { ...link, code: codeFrom(link.url) };
  };
  const redeem = (code: string, key: string = randomUUID(), body: unknown = {}) =>
    request(`/${code}/redeem`, 'POST', body, undefined, key);

  await t.test('management keeps stores and links isolated by merchant', async () => {
    assert.equal((await request('')).status, 401);
    assert.equal((await create({ ...fixedInput, storeId: other.store.id })).status, 404);
    assert.equal((await create({ ...fixedInput, currency: 'GBP' })).status, 409);
    const link = await createLink({ ...fixedInput, externalReference: 'private-order-ref' });
    assert.equal((await request(`/${link.id}`, 'PATCH', { active: false }, other.token)).status, 404);
    assert.equal((await request('', 'GET', undefined, other.token)).response.data.total, 0);
    const publicLink = await request(`/${link.code}`);
    assert.equal(publicLink.status, 200);
    assert.equal(publicLink.response.data.amountMinor, 1234);
    assert.equal(publicLink.response.data.externalReference, undefined);
    assert.equal(publicLink.response.data.storeId, undefined);
    const deactivate = await request(`/${link.id}`, 'PATCH', { name: 'Renamed', active: false }, shop.token);
    assert.equal(deactivate.status, 200);
    assert.equal(deactivate.response.data.name, 'Renamed');
    assert.equal((await redeem(link.code)).status, 404);
    assert.equal((await request(`/${link.id}`, 'PATCH', { amountMinor: 1 }, shop.token)).status, 400);
    assert.equal((await request(`/${link.id}`, 'PATCH', { active: true }, shop.token)).status, 200);
    assert.equal((await request(`/${link.code}`)).status, 200);
  });

  await t.test('fixed reusable links never share sessions and cannot change the price', async () => {
    const link = await createLink(fixedInput);
    const key = randomUUID();
    assert.equal((await redeem(link.code, key, { amountMinor: 9999 })).status, 400);
    const [first, second] = await Promise.all([redeem(link.code, key), redeem(link.code)]);
    assert.deepEqual([first.status, second.status], [201, 201]);
    const ids = [first.response.data.sessionId, second.response.data.sessionId];
    assert.notEqual(ids[0], ids[1]);
    const sessions = await prisma.checkoutSession.findMany({ where: { id: { in: ids } } });
    assert.equal(new Set(sessions.map(session => session.reference)).size, 2);
    assert.deepEqual(sessions.map(session => session.amount.toFixed(2)), ['12.34', '12.34']);
    const replay = await redeem(link.code, key, { amountMinor: 1234 });
    assert.equal(replay.status, 200);
    assert.equal(replay.response.data.sessionId, ids[0]);
    assert.equal((await redeem(link.code, key, { amountMinor: 2345 })).status, 409);
  });

  await t.test('concurrent replays count once and dynamic link reserves a single slot', async () => {
    assert.equal((await create({ ...fixedInput, kind: 'dynamic' })).status, 400);
    const expiresAt = new Date(Date.now() + 120_000).toISOString();
    const link = await createLink({ ...fixedInput, kind: 'dynamic', expiresAt });
    const key = randomUUID();
    const responses = await Promise.all([redeem(link.code, key), redeem(link.code, key)]);
    assert.deepEqual(responses.map(item => item.status).sort(), [200, 201]);
    assert.equal(responses[0].response.data.sessionId, responses[1].response.data.sessionId);
    assert.equal(responses[0].response.data.expiresAt, expiresAt);
    assert.equal((await redeem(link.code)).status, 404);
    const record = await prisma.paymentLink.findUniqueOrThrow({ where: { id: link.id } });
    assert.equal(record.uses, 1);
    await prisma.store.update({ where: { id: shop.store.id }, data: { status: 'paused' } });
    try {
      assert.equal((await redeem(link.code, key)).status, 404);
    } finally {
      await prisma.store.update({ where: { id: shop.store.id }, data: { status: 'active' } });
    }
  });

  await t.test('enforces variable bounds, session limits, expiration and suspended stores', async () => {
    const variableInput = { ...fixedInput, amountMinor: undefined, minAmountMinor: 510, maxAmountMinor: 800, maxUses: 1 };
    const link = await createLink(variableInput);
    for (const amount of [509, 801]) {
      assert.equal((await redeem(link.code, randomUUID(), { amountMinor: amount })).status, 400);
    }
    assert.equal((await redeem(link.code)).status, 400);
    const [first, second] = await Promise.all([
      redeem(link.code, randomUUID(), { amountMinor: 510 }),
      redeem(link.code, randomUUID(), { amountMinor: 800 })
    ]);
    assert.deepEqual([first.status, second.status].sort(), [201, 404]);
    const success = first.status === 201 ? first : second;
    const session = await prisma.checkoutSession.findUniqueOrThrow({ where: { id: success.response.data.sessionId } });
    assert.ok(['5.10', '8.00'].includes(session.amount.toFixed(2)));
    const active = await createLink(fixedInput);
    await prisma.store.update({ where: { id: shop.store.id }, data: { status: 'paused' } });
    assert.equal((await redeem(active.code)).status, 404);
    await prisma.store.update({ where: { id: shop.store.id }, data: { status: 'active' } });
    await prisma.paymentLink.update({ where: { id: active.id }, data: { expiresAt: new Date(0) } });
    assert.equal((await redeem(active.code)).status, 404);
    await prisma.checkoutSession.update({ where: { id: session.id }, data: { status: 'succeeded' } });
    const managed = await request('', 'GET', undefined, shop.token);
    assert.equal(managed.response.data.items.find((row: { id: string }) => row.id === link.id).conversions, 1);
  });
});
