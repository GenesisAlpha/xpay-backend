import { Prisma } from '@prisma/client';
import prisma from '../../../core/prisma';

type SettlementScope = {
  movementIds?: string[];
  walletId?: string;
  merchantId?: string;
  createdBefore?: Date;
};

type ReleaseResult = {
  releasedCount: number;
  releasedAmount: Prisma.Decimal;
  affectedWallets: string[];
};

export async function releasePendingSettlements({
  movementIds,
  walletId,
  merchantId,
  createdBefore
}: SettlementScope) {
  if (!movementIds?.length && !walletId && !merchantId && !createdBefore) {
    throw new Error('Settlement release requires an explicit scope.');
  }

  const movements = movementIds?.length
    ? Prisma.sql`AND movement.id IN (${Prisma.join(movementIds.map(id => Prisma.sql`${id}::uuid`))})`
    : Prisma.empty;
  const wallet = walletId ? Prisma.sql`AND movement.wallet_id = ${walletId}::uuid` : Prisma.empty;
  const merchant = merchantId ? Prisma.sql`AND movement.merchant_id = ${merchantId}::uuid` : Prisma.empty;
  const cutoff = createdBefore ? Prisma.sql`AND movement.created_at <= ${createdBefore}` : Prisma.empty;

  // Use the rows actually claimed by this statement to credit each wallet once,
  // even when a manual release overlaps a retry or the scheduled release.
  const [result] = await prisma.$queryRaw<ReleaseResult[]>`
    WITH claimed AS (
      UPDATE wallet_movements AS movement
      SET status = 'disponivel'
      FROM wallets AS owner
      WHERE movement.status = 'pendente'
        AND movement.type = 'payment'
        AND movement.direction = 'in'
        AND movement.wallet_id = owner.id
        AND movement.merchant_id = owner.merchant_id
        AND movement.currency = owner.currency
        ${movements}
        ${wallet}
        ${merchant}
        ${cutoff}
      RETURNING movement.wallet_id, movement.amount
    ), totals AS (
      SELECT wallet_id, SUM(amount) AS amount
      FROM claimed
      GROUP BY wallet_id
    ), credited AS (
      UPDATE wallets AS wallet
      SET available = wallet.available + totals.amount
      FROM totals
      WHERE wallet.id = totals.wallet_id
      RETURNING wallet.id
    )
    SELECT
      (SELECT COUNT(*)::integer FROM claimed) AS "releasedCount",
      (SELECT COALESCE(SUM(amount), 0) FROM claimed) AS "releasedAmount",
      ARRAY(SELECT id::text FROM credited ORDER BY id) AS "affectedWallets"
  `;

  return {
    releasedCount: result.releasedCount,
    releasedAmount: result.releasedAmount.toNumber(),
    affectedWallets: result.affectedWallets
  };
}
