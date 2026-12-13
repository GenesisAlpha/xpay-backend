import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Response } from 'express';
import type { AuthRequest } from '../src/middleware/auth.middleware';

const databaseUrl = process.env.XPAY_TEST_DATABASE_URL;
if (!databaseUrl || new URL(databaseUrl).hostname !== '127.0.0.1') {
  throw new Error('Set XPAY_TEST_DATABASE_URL to a migrated PostgreSQL test database on 127.0.0.1.');
}
process.env.DATABASE_URL = databaseUrl;

type PayoutHandler = (req: AuthRequest, res: Response) => Promise<unknown>;

async function call(handler: PayoutHandler, request: Partial<AuthRequest>) {
  let status = 200;
  let body: any;
  const response = {
    status(code: number) { status = code; return this; },
    json(value: unknown) { body = value; return this; }
  } as Response;
  await handler(request as AuthRequest, response);
  return { status, body };
}

test('manager approval requests reserve funds once and cancellation returns only the matching reservation', async () => {
  const { default: prisma } = await import('../src/core/prisma');
  const { createPayoutRequest, requestManagerApproval, cancelPayoutRequest } =
    await import('../src/modules/payout-requests/controllers/payout-requests.controller');
  const { listPayoutStatements } =
    await import('../src/modules/payout-statements/controllers/payout-statements.controller');
  const merchantId = randomUUID();

  try {
    await prisma.merchant.create({
      data: { id: merchantId, email: `${merchantId}@example.test`, name: 'Payout fixture', passwordHash: 'unused' }
    });
    const store = await prisma.store.create({
      data: { merchantId, storeCode: randomUUID(), name: 'Payout fixture', status: 'active' }
    });
    const wallet = await prisma.wallet.create({
      data: { merchantId, currency: 'EUR', balance: '100.00', available: '100.00' }
    });
    const makeDraft = () => call(createPayoutRequest, {
      merchantId, body: { storeId: store.id, currency: 'EUR', allocations: [{ amount: 20.11 }, { amount: '60.01' }] }
    });

    const [one, two] = await Promise.all([makeDraft(), makeDraft()]);
    assert.equal(one.status, 201);
    assert.equal(two.status, 201);
    const ids = [one.body.data.id, two.body.data.id] as string[];
    const approve = (id: string) => call(requestManagerApproval, { merchantId, params: { id }, body: { expectedVersion: 1 } });

    const approvals = await Promise.all(ids.map(approve));
    assert.deepEqual(approvals.map(result => result.status).sort(), [200, 409]);
    const winner = ids[approvals.findIndex(result => result.status === 200)];
    const rejected = approvals.find(result => result.status === 409);
    assert.equal(rejected?.body.error.code, 'INSUFFICIENT_AVAILABLE_BALANCE');

    const balances = async () => {
      const fresh = await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
      return [fresh.available.toFixed(2), fresh.reserved.toFixed(2), fresh.balance.toFixed(2)];
    };
    assert.deepEqual(await balances(), ['19.88', '80.12', '100.00']);
    const statements = await call(listPayoutStatements, { merchantId, query: { currency: 'EUR' } });
    assert.equal(statements.body.data.summary.scheduledAmount, 0);
    assert.equal(statements.body.data.items.find((row: { id: string }) => row.id === winner)?.status, 'draft');
    assert.equal((await approve(winner)).body.data.version, 2);
    assert.deepEqual(await balances(), ['19.88', '80.12', '100.00']);

    const cancel = (id: string) => call(cancelPayoutRequest, { merchantId, params: { id } });
    const cancels = await Promise.all([cancel(winner), cancel(winner)]);
    assert.ok(cancels.every(result => result.status === 200));
    assert.deepEqual(await balances(), ['100.00', '0.00', '100.00']);
    assert.equal((await approve(winner)).status, 409);

    const old = await prisma.walletMovement.create({
      data: {
        walletId: wallet.id, merchantId, currency: 'EUR', amount: '12.34',
        status: 'pending_manager', type: 'payout_request', direction: 'out'
      }
    });
    assert.equal((await cancel(old.id)).status, 200);
    assert.deepEqual(await balances(), ['100.00', '0.00', '100.00']);
  } finally {
    try {
      await prisma.merchant.deleteMany({ where: { id: merchantId } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
