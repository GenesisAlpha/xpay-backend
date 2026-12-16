import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

const databaseUrl = process.env.XPAY_TEST_DATABASE_URL;
const databaseHost = databaseUrl && new URL(databaseUrl).hostname;
if (!databaseUrl || databaseHost !== '127.0.0.1') {
  throw new Error('Set XPAY_TEST_DATABASE_URL to a migrated PostgreSQL database on 127.0.0.1.');
}
process.env.DATABASE_URL = databaseUrl;

test('overlapping settlement releases credit only claimed payments', async () => {
  const { default: prisma } = await import('../src/core/prisma');
  const { releasePendingSettlements } = await import('../src/modules/finance/services/settlement-release.service');
  const merchantId = randomUUID();

  try {
    await prisma.merchant.create({
      data: { id: merchantId, email: `${merchantId}@example.test`, name: 'Settlement fixture', passwordHash: 'unused' }
    });
    const wallet = await prisma.wallet.create({
      data: { merchantId, currency: 'EUR', balance: '42.42', available: '0.50' }
    });
    const baseMovement = { walletId: wallet.id, merchantId, currency: 'EUR', type: 'payment', direction: 'in', status: 'pendente' };
    const first = await prisma.walletMovement.create({ data: { ...baseMovement, amount: '10.01' } });
    const overlap = await prisma.walletMovement.create({ data: { ...baseMovement, amount: '20.02' } });
    const last = await prisma.walletMovement.create({ data: { ...baseMovement, amount: '0.03' } });
    const nonPayment = await prisma.walletMovement.create({
      data: { ...baseMovement, type: 'adjustment', amount: '100.00' }
    });
    const wrongCurrency = await prisma.walletMovement.create({
      data: { ...baseMovement, currency: 'BRL', amount: '100.00' }
    });

    const results = await Promise.all([
      releasePendingSettlements({ movementIds: [first.id, overlap.id, nonPayment.id] }),
      releasePendingSettlements({ movementIds: [overlap.id, last.id, wrongCurrency.id], merchantId })
    ]);

    assert.equal(results[0].releasedCount + results[1].releasedCount, 3);
    assert.equal((results[0].releasedAmount + results[1].releasedAmount).toFixed(2), '30.06');
    assert.deepEqual(results[0].affectedWallets, [wallet.id]);
    assert.deepEqual(results[1].affectedWallets, [wallet.id]);
    assert.deepEqual(await releasePendingSettlements({ walletId: wallet.id }), {
      releasedCount: 0, releasedAmount: 0, affectedWallets: []
    });

    const updated = await prisma.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
    assert.equal(updated.available.toFixed(2), '30.56');
    assert.equal(updated.balance.toFixed(2), '42.42');
    const untouched = await prisma.walletMovement.findMany({ where: { id: { in: [nonPayment.id, wrongCurrency.id] } } });
    assert.equal(untouched.length, 2);
    assert.ok(untouched.every(movement => movement.status === 'pendente'));
  } finally {
    try {
      await prisma.merchant.deleteMany({ where: { id: merchantId } });
    } finally {
      await prisma.$disconnect();
    }
  }
});
