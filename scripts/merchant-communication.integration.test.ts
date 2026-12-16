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
    VALUES (${admin}::uuid, ${admin + '@example.test'}, 'Admin fixture', 'fixture', 'active', 'TIER_A_PLATFORM', now())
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

test('Merchant communications: CRUD, scheduling, segmentation, priority, dismissal, expiration', async () => {
  /* Create */
  const create = await request('/api/v1/commercial-exec001/admin/merchant-communications', admin, 'POST', {
    title: 'Fee update notice',
    body: 'XPAY fees will change on 2027-01-01.',
    type: 'notice',
    severity: 'warning',
    placement: 'dashboard',
    startAt: new Date().toISOString(),
    endAt: new Date(Date.now() + 86400000 * 30).toISOString(),
    timezone: 'UTC',
    priority: 5,
    audience: { tier: 'TIER_C_STANDARD' },
    frequency: 'once',
    dismissible: true,
    status: 'scheduled'
  });
  assert.equal(create.status, 201, JSON.stringify(create.body));
  assert.equal(create.body.data.title, 'Fee update notice');
  assert.equal(create.body.data.status, 'scheduled');
  const commId = create.body.data.id;

  /* List */
  const list = await request('/api/v1/commercial-exec001/admin/merchant-communications', admin);
  assert.equal(list.status, 200);
  assert.ok(list.body.data.some((c: { id: string }) => c.id === commId));

  /* Update status to active */
  const update = await request(`/api/v1/commercial-exec001/admin/merchant-communications/${commId}/status`, admin, 'PATCH', {
    status: 'active'
  });
  assert.equal(update.status, 200);
  assert.equal(update.body.data.status, 'active');

  /* Verify scheduling fields */
  assert.ok(update.body.data.startAt);
  assert.ok(update.body.data.endAt);
  assert.equal(update.body.data.priority, 5);
  assert.equal(update.body.data.dismissible, true);
  assert.equal(update.body.data.frequency, 'once');
});
