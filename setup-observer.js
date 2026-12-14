const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
async function main() {
  try {
    // 1. Aplicar schema já foi feito via prisma db push (feito separadamente)

    // 2. Encontrar o merchant lb@xpay.expert
    const merchant = await prisma.merchant.findUnique({
      where: { email: 'lb@xpay.expert' }
    });

    if (!merchant) {
      console.error('MERCHANT lb@xpay.expert NOT FOUND');
      process.exit(1);
    }

    console.log('Merchant found:', merchant.id, merchant.email, merchant.tier);

    // 3. Verificar se já existe store LBusiness
    const existingStore = await prisma.store.findFirst({
      where: { merchantId: merchant.id, storeCode: 'LBusiness' }
    });

    if (existingStore) {
      console.log('Store LBusiness already exists:', existingStore.id);
      // Atualizar para OBSERVER se necessário
      if (existingStore.processingMode !== 'OBSERVER') {
        await prisma.store.update({
          where: { id: existingStore.id },
          data: {
            processingMode: 'OBSERVER',
            observerConfig: {
              stripeAccountId: null,
              webhookSecret: null,
              observerMerchantEmail: 'lb@xpay.expert',
              storeCode: 'LBusiness',
              processingMode: 'OBSERVER',
              settlementDays: 3,
              excludeWeekends: true,
              xpayFeeRate: 0,
              marginRate: 0.01
            }
          }
        });
        console.log('Store updated to OBSERVER mode');
      }
    } else {
      // 4. Criar store LBusiness em modo OBSERVER
      const store = await prisma.store.create({
        data: {
          merchantId: merchant.id,
          storeCode: 'LBusiness',
          name: 'LBusiness Observer Store',
          status: 'active',
          currency: 'EUR',
          processingMode: 'OBSERVER',
          observerConfig: {
            stripeAccountId: null,
            webhookSecret: null,
            observerMerchantEmail: 'lb@xpay.expert',
            storeCode: 'LBusiness',
            processingMode: 'OBSERVER',
            settlementDays: 3,
            excludeWeekends: true,
            xpayFeeRate: 0,
            marginRate: 0.01
          },
          routingRules: {}
        }
      });
      console.log('Store LBusiness created:', store.id, store.processingMode);
    }

    // 5. Verificar se já existe wallet EUR para este merchant
    const existingWallet = await prisma.wallet.findFirst({
      where: { merchantId: merchant.id, currency: 'EUR' }
    });

    if (!existingWallet) {
      const wallet = await prisma.wallet.create({
        data: {
          merchantId: merchant.id,
          currency: 'EUR',
          label: 'LBusiness Observer EUR Wallet',
          type: 'fiat'
        }
      });
      console.log('Wallet created:', wallet.id);
    } else {
      console.log('Wallet already exists:', existingWallet.id);
    }

    // 6. Verificar resultado final
    const stores = await prisma.store.findMany({
      where: { merchantId: merchant.id },
      select: { id: true, storeCode: true, name: true, status: true, processingMode: true, observerConfig: true }
    });

    console.log('Stores for lb@xpay.expert:', JSON.stringify(stores, null, 2));

  } catch (e) {
    console.error('ERROR:', e.message);
  } finally {
    await prisma.$disconnect();
    process.exit(0);
  }
}
main();