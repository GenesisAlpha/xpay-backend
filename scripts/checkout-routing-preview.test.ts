import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import prisma from '../src/core/prisma';
import { env } from '../src/core/env';
import { authMiddleware } from '../src/middleware/auth.middleware';
import storeControlRoutes from '../src/modules/store-control/routes/store-control.routes';
import { issueSessionToken } from '../src/modules/auth/credentials';

test('checkout routing preview respects Store ownership and existing vault precedence', async t => {
  assert.match(new URL(env.databaseUrl).hostname, /^(127\.0\.0\.1|localhost)$/);
  assert.match(new URL(env.databaseUrl).pathname, /^\/xpay_test(?:_[a-z0-9]+)?$/);
  t.after(() => prisma.$disconnect());

  const ownerId = randomUUID();
  const otherId = randomUUID();
  const platformId = randomUUID();
  const merchantIds = [ownerId, otherId, platformId];
  const storeId = randomUUID();

  await prisma.merchant.createMany({
    data: merchantIds.map(id => ({
      id,
      email: `${id}@example.test`,
      name: 'DEMO Merchant',
      status: 'active',
      passwordHash: 'unused-demo-password-hash',
      tier: id === platformId ? 'TIER_A_PLATFORM' : 'TIER_C_STANDARD'
    }))
  });
  t.after(() => prisma.merchant.deleteMany({ where: { id: { in: merchantIds } } }));

  await prisma.store.create({
    data: { id: storeId, merchantId: ownerId, name: 'DEMO Store', storeCode: storeId, status: 'active', routingRules: { card: 'stripe_platform' } }
  });

  const privateFixtureMarker = 'unused-demo-ciphertext';
  const storeVaultId = randomUUID();
  const merchantVaultId = randomUUID();
  await prisma.gatewayVault.createMany({
    data: [
      { id: storeVaultId, merchantId: ownerId, storeId, provider: 'stripe_platform', credentialsCipher: privateFixtureMarker },
      { id: merchantVaultId, merchantId: ownerId, provider: 'stripe_platform', credentialsCipher: privateFixtureMarker },
      { merchantId: platformId, provider: 'stripe_platform', credentialsCipher: privateFixtureMarker }
    ]
  });

  const app = express();
  app.use('/api/v1', authMiddleware, storeControlRoutes);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const request = (id = storeId, method = 'card', asMerchant: string | null = ownerId) => {
    const headers = asMerchant ? { Authorization: `Bearer ${issueSessionToken(asMerchant, 'MERCHANT', 'unused-demo-password-hash')}` } : {};
    return fetch(`http://127.0.0.1:${address.port}/api/v1/stores/${id}/routing-preview?method=${method}`, { headers });
  };
  const preview = async (method?: string) => {
    const response = await request(storeId, method);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.text();
    assert.doesNotMatch(body, new RegExp(privateFixtureMarker));
    return JSON.parse(body).data;
  };

  assert.equal((await request(storeId, 'card', null)).status, 401);
  assert.equal((await request('invalid')).status, 400);
  assert.equal((await request(storeId, 'bad-method')).status, 400);
  assert.equal((await request(storeId, 'card', otherId)).status, 404);
  assert.deepEqual(await preview('CARD'), {
    method: 'card', configuredProvider: 'stripe_platform', selectedProvider: 'stripe_platform',
    source: 'store', reason: 'route_configured'
  });

  await prisma.gatewayVault.update({ where: { id: storeVaultId }, data: { isActive: false } });
  assert.equal((await preview()).source, 'merchant');

  await prisma.gatewayVault.update({ where: { id: merchantVaultId }, data: { isActive: false } });
  assert.equal((await preview()).source, 'platform');
  assert.equal((await preview('pix')).reason, 'method_not_configured');

  await prisma.gatewayVault.updateMany({ where: { merchantId: platformId }, data: { isActive: false } });
  assert.equal((await preview()).reason, 'active_vault_missing');

  await prisma.store.update({ where: { id: storeId }, data: { status: 'draft' } });
  assert.equal((await preview()).reason, 'store_inactive');
  assert.equal(await prisma.transaction.count({ where: { storeId } }), 0);
});
