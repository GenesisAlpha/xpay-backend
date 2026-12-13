import prisma from '../prisma';
import { releasePendingSettlements } from '../../modules/finance/services/settlement-release.service';

export const processSettlements = async () => {
  const threeDaysAgo = new Date();
  threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);

  const result = await releasePendingSettlements({ createdBefore: threeDaysAgo });
  console.log(`[SETTLEMENT] Movimentos liquidados: ${result.releasedCount}.`);
};

if (require.main === module) {
  processSettlements()
    .catch(error => {
      console.error('[SETTLEMENT] Erro no processo de liquidação:', error);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
