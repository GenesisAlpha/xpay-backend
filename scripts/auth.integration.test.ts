import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { env } from '../src/core/env';
import prisma from '../src/core/prisma';
import { authMiddleware, requireAdmin } from '../src/middleware/auth.middleware';
import authRoutes from '../src/modules/auth/routes/auth.routes';

test('XPAY account and session lifecycle in PostgreSQL', async (t) => {
  const database = new URL(env.databaseUrl);
  assert.equal(database.hostname, '127.0.0.1');
  assert.match(database.pathname, /^\/xpay_test_[a-z0-9_]+$/);

  const recipient = `auth.${randomUUID()}@example.test`;
  const password = 'TestRegistration8!';
  const replacement = 'TestPasswordChange9!';
  const recovered = 'TestRecovery10!';
  let merchantId: string;
  let activeToken: string;
  let resetToken: string;
  let deliveries = 0;

  const app = express();
  app.use(express.json());
  app.use('/auth', authRoutes);
  app.get('/private', authMiddleware, (_req, res) => res.json({ ok: true }));
  app.get('/admin', authMiddleware, requireAdmin, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await prisma.merchant.deleteMany({ where: { email: recipient } });
    await prisma.$disconnect();
  });

  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string, options?: RequestInit) => {
    if (url !== 'https://api.resend.com/emails') return realFetch(url, options);
    const content = JSON.parse(String(options?.body));
    assert.deepEqual(content.to, [recipient]);
    const link = content.text.split('\n').find((line: string) => line.includes('/reset-password'));
    assert.ok(link);
    const parsed = new URL(link);
    assert.equal(parsed.origin, 'http://127.0.0.1:3000');
    assert.equal(parsed.search, '');
    const token = new URLSearchParams(parsed.hash.slice(1)).get('token');
    assert.ok(token);
    resetToken = token;
    deliveries++;
    return Promise.resolve(new Response('{}', { status: 200 }));
  });

  async function request(path: string, data?: unknown, token?: string) {
    const headers = new Headers();
    if (data !== undefined) headers.set('Content-Type', 'application/json');
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const response = await fetch(base + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers,
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    return { status: response.status, body: await response.json() };
  }

  const login = (password: string, email = recipient) => request('/auth/login', { email, password });

  await t.test('validates details and bcrypt limits, canonicalizes email and creates the standard account', async () => {
    const profile = { name: 'Fixture Merchant', companyName: 'Fixture Shop', email: recipient, password };
    assert.equal((await request('/auth/register', { ...profile, email: 'invalid' })).status, 400);
    assert.equal((await request('/auth/register', { ...profile, password: '🧪'.repeat(19) })).body.error.code, 'INVALID_PASSWORD');
    const created = await request('/auth/register', { ...profile, email: ` ${recipient.toUpperCase()} ` });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.merchant.email, recipient);
    assert.equal(created.body.data.merchant.role, 'MERCHANT');
    merchantId = created.body.data.merchant.id;
    assert.equal(await prisma.wallet.count({ where: { merchantId, currency: 'EUR' } }), 1);
    assert.equal((await request('/auth/register', profile)).body.error.code, 'CONFLICT');
  });

  await t.test('rechecks role and suspension for existing sessions and refresh', async () => {
    const signedIn = await login(password, recipient.toUpperCase());
    assert.equal(signedIn.status, 200);
    activeToken = signedIn.body.data.token;
    assert.equal((await request('/auth/me', undefined, activeToken)).body.data.merchant.id, merchantId);
    assert.equal((await request('/private', undefined, activeToken)).status, 200);
    assert.equal((await request('/admin', undefined, activeToken)).status, 403);
    await prisma.merchant.update({ where: { id: merchantId }, data: { tier: 'TIER_A_PLATFORM' } });
    const promoted = await login(password);
    assert.equal(promoted.body.data.merchant.role, 'ADMIN');
    const adminToken = promoted.body.data.token;
    assert.equal((await request('/admin', undefined, adminToken)).status, 200);
    await prisma.merchant.update({ where: { id: merchantId }, data: { tier: 'TIER_C_STANDARD' } });
    assert.equal((await request('/admin', undefined, adminToken)).status, 403);
    await prisma.merchant.update({ where: { id: merchantId }, data: { status: 'suspended' } });
    assert.equal((await login(password)).status, 401);
    assert.equal((await request('/private', undefined, activeToken)).status, 401);
    assert.equal((await request('/auth/refresh', { refreshToken: activeToken })).status, 401);
    await prisma.merchant.update({ where: { id: merchantId }, data: { status: 'active' } });
  });

  await t.test('enforces first-password change on private endpoints and rotates issued sessions', async () => {
    await prisma.merchant.update({ where: { id: merchantId }, data: { mustChangePassword: true } });
    const pending = await request('/auth/me', undefined, activeToken);
    assert.equal(pending.body.data.merchant.mustChangePassword, true);
    assert.equal((await request('/private', undefined, activeToken)).body.error.code, 'PASSWORD_CHANGE_REQUIRED');
    const bad = await request('/auth/change-password', { currentPassword: password, newPassword: 'short' }, activeToken);
    assert.equal(bad.body.error.code, 'INVALID_PASSWORD');
    const changed = await request('/auth/change-password', { currentPassword: password, newPassword: replacement }, activeToken);
    assert.equal(changed.status, 200);
    assert.equal(changed.body.data.merchant.mustChangePassword, false);
    assert.equal((await request('/private', undefined, activeToken)).status, 401);
    assert.equal((await request('/auth/refresh', { refreshToken: activeToken })).status, 401);
    activeToken = changed.body.data.token;
    assert.equal((await request('/private', undefined, activeToken)).status, 200);
  });

  await t.test('keeps recovery responses neutral, consumes the link once and invalidates existing sessions', async () => {
    process.env.RESEND_API_KEY = 'local-test-sentinel';
    process.env.XPAYMENTS_MAIL_FROM = 'Fixture <no-reply@example.test>';
    process.env.XPAYMENTS_APP_URL = 'http://127.0.0.1:3000';
    const unknown = await request('/auth/forgot', { email: 'missing@example.test' });
    const existing = await request('/auth/forgot', { email: recipient });
    assert.equal(existing.status, 202);
    assert.deepEqual(existing, unknown);
    assert.equal(deliveries, 1);
    assert(resetToken);
    const reusedToken = resetToken;
    const results = await Promise.all([
      request('/auth/reset', { token: reusedToken, password: recovered }),
      request('/auth/reset', { token: reusedToken, password: recovered }),
    ]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 400]);
    assert.equal((await request('/auth/reset', { token: reusedToken, password: recovered })).body.error.code,
      'RESET_TOKEN_INVALID_OR_EXPIRED');
    assert.equal((await request('/private', undefined, activeToken)).status, 401);
    assert.equal((await login(recovered)).status, 200);
  });
});
