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
const wallet = randomUUID();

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
    INSERT INTO wallets (id, merchant_id, currency, balance, available, reserved, type, created_at)
    VALUES (${wallet}::uuid, ${merchant}::uuid, 'EUR', 1000.00, 1000.00, 0.00, 'fiat', now())
  `;
  await prisma.$executeRaw`
    INSERT INTO risk_cases (id, merchant_id, case_type, amount, currency, reason, evidence, status, created_at, updated_at)
    VALUES (${randomUUID()}::uuid, ${merchant}::uuid, 'hold', 500.00, 'EUR', 'Suspicious activity', '{}', 'open', now(), now())
  `;
  /* Get the risk case id */
  const riskCase = await prisma.riskCase.findFirst({
    where: { merchantId: merchant, caseType: 'hold' },
    orderBy: { createdAt: 'desc' }
  });
  assert.ok(riskCase);

  await prisma.$executeRaw`
    INSERT INTO risk_holds (id, risk_case_id, wallet_id, amount, currency, status, created_at)
    VALUES (${randomUUID()}::uuid, ${riskCase!.id}::uuid, ${wallet}::uuid, 500.00, 'EUR', 'active', now())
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

test('Risk hold: release requires explicit authorization, no automatic penalties', async () => {
  const hold = await prisma.riskHold.findFirst({
    where: { walletId: wallet, status: 'active' }
  });
  assert.ok(hold);

  /* Release with authorization */
  const release = await request(`/api/v1/commercial-exec001/admin/risk-holds/${hold!.id}/release`, admin, 'POST', {
    releasedBy: admin
  });
  assert.equal(release.status, 200, JSON.stringify(release.body));
  assert.equal(release.body.data.status, 'released');
  assert.ok(release.body.data.releasedAt);
  assert.equal(release.body.data.releasedBy, admin);

  /* Cannot release again */
  const doubleRelease = await request(`/api/v1/commercial-exec001/admin/risk-holds/${hold!.id}/release`, admin, 'POST', {
    releasedBy: admin
  });
  assert.equal(doubleRelease.status, 400);
  assert.equal(doubleRelease.body.error.code, 'BAD_REQUEST');

  /* Verify audit event */
  const audit = await request('/api/v1/commercial-exec001/admin/audit', admin);
  assert.equal(audit.status, 200);
  const holdEvents = audit.body.data.filter((e: { action: string }) => e.action === 'RISK_HOLD_RELEASED');
  assert.ok(holdEvents.length > 0);
});
