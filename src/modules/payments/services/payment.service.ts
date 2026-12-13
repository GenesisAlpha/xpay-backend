import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma from '../../../core/prisma';
import { decryptCredentials } from '../../../core/utils/vault-crypto';
import { createStripeClient } from '../../../core/utils/stripe-client';
import { currencyMinorUnitFactor } from '../../../core/utils/currency-units';
import { readCheckoutAmountMinor } from '../../checkout/services/checkout-amount';
import { findCheckoutVault, getCheckoutProvider, isCheckoutMethodSupported, isCheckoutProviderSupported } from '../../routing/services/checkout-routing.service';
import {
  isStripeRetryExpired,
  jsonRecord,
  PaymentReconciliationRequired,
  resolveLegacyCheckoutSession
} from './checkout-transaction.service';

export { PaymentReconciliationRequired };

function checkEnvironment(environment: string | null, secret: string) {
  // API-created sessions have an immutable environment. Legacy and link sessions
  // still use the Store vault configured for that route.
  if (environment && /^(?:sk|rk)_(test|live)_/.exec(secret)?.[1] !== environment) {
    throw new Error('A chave da sessão e o gateway pertencem a ambientes diferentes.');
  }
}

function getCustomerMetadata(metadata: unknown) {
  return Object.fromEntries(
    Object.entries(jsonRecord(metadata))
      .filter(([key, value]) => key.length <= 40 && !/[\[\]]/.test(key)
        && !key.startsWith('xpay_') && !key.startsWith('xpayments_')
        && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'))
      .slice(0, 46)
      .map(([key, value]) => [key, String(value).slice(0, 500)])
  );
}

export const executePayment = async (data: {
  checkoutSessionId: string;
  amount: number;
  currency: string;
  paymentMethod: string;
  storeId: string;
  metadata: unknown;
  merchantReference: string;
}) => {
  const normalizedMethod = data.paymentMethod.trim().toLowerCase();
  const currency = data.currency.toUpperCase();
  if (!Number.isSafeInteger(data.amount) || data.amount <= 0) {
    throw new Error('Montante de checkout inválido.');
  }

  const store = await prisma.store.findUnique({ where: { id: data.storeId } });
  if (!store || store.status !== 'active') throw new Error('Loja inativa.');

  const configuredProvider = getCheckoutProvider(store.routingRules, normalizedMethod);
  if (!configuredProvider || !isCheckoutMethodSupported(normalizedMethod)) {
    throw new Error('Método de pagamento indisponível para esta loja.');
  }

  const scope = { merchantId: store.merchantId, storeId: store.id };
  const session = await prisma.checkoutSession.findFirst({
    where: { id: data.checkoutSessionId, ...scope },
    select: { apiEnvironment: true, amount: true, currency: true, expiresAt: true, status: true, reference: true }
  });
  if (!session || readCheckoutAmountMinor(session.amount) !== data.amount || session.currency.toUpperCase() !== currency
    || (session.reference || `CHK-${data.checkoutSessionId}`) !== data.merchantReference
    || session.expiresAt.getTime() <= Date.now() || session.status === 'succeeded') {
    throw new PaymentReconciliationRequired();
  }

  const amount = new Prisma.Decimal(data.amount).div(currencyMinorUnitFactor(currency));
  const binding = { checkoutSessionId: data.checkoutSessionId };
  let transaction = await prisma.transaction.findUnique({ where: binding });
  if (!transaction) {
    const legacy = await prisma.transaction.findFirst({
      where: { ...scope, reference: data.merchantReference, checkoutSessionId: null, metadata: { equals: Prisma.DbNull }, rawRequest: { equals: Prisma.DbNull } }
    });

    const legacySessionId = legacy ? await resolveLegacyCheckoutSession(legacy) : null;
    if (legacy && !legacySessionId) throw new PaymentReconciliationRequired();
    if (legacy && legacySessionId === data.checkoutSessionId) {
      try {
        await prisma.transaction.updateMany({
          where: { id: legacy.id, checkoutSessionId: null },
          data: binding
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      }
      transaction = await prisma.transaction.findUnique({ where: binding });
      if (transaction?.id !== legacy.id) throw new PaymentReconciliationRequired();
    } else {
      const selected = await findCheckoutVault(store, configuredProvider, true);
      if (!selected || !isCheckoutProviderSupported(selected.vault.provider)) {
        throw new Error('Gateway compatível de checkout indisponível.');
      }

      const customer = jsonRecord(data.metadata);
      const providerMetadata = {
        ...getCustomerMetadata(data.metadata),
        xpay_reference: data.merchantReference.slice(0, 500),
        xpay_method: normalizedMethod,
        xpay_store_code: store.storeCode.slice(0, 500)
      };
      const secretKey = String(decryptCredentials(selected.vault.credentialsCipher).secretKey ?? '').trim();
      if (!secretKey) throw new Error('Credenciais de checkout indisponíveis.');
      checkEnvironment(session.apiEnvironment, secretKey);

      try {
        transaction = await prisma.transaction.create({
          data: {
            ...scope,
            ...binding,
            reference: `CHK-${data.checkoutSessionId}`,
            gatewayVaultId: selected.vault.id,
            gateway: selected.vault.provider,
            customerEmail: typeof customer.customerEmail === 'string' ? customer.customerEmail
              : typeof customer.email === 'string' ? customer.email : null,
            customer: typeof customer.name === 'string' ? customer.name : null,
            currency,
            amount,
            status: 'pending',
            method: normalizedMethod,
            metadata: {
              providerMetadata,
              credentialFingerprint: createHash('sha256').update(selected.vault.credentialsCipher).digest('hex')
            }
          }
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
        transaction = await prisma.transaction.findUnique({ where: binding });
      }
    }
  }

  if (!transaction || transaction.merchantId !== scope.merchantId || transaction.storeId !== scope.storeId
    || transaction.currency !== currency || !transaction.amount.equals(amount) || transaction.method !== normalizedMethod
    || !transaction.gatewayVaultId || transaction.status === 'succeeded') {
    throw new PaymentReconciliationRequired();
  }

  const gatewayVault = await prisma.gatewayVault.findFirst({
    where: {
      id: transaction.gatewayVaultId,
      isActive: true,
      OR: [
        { merchantId: scope.merchantId, OR: [{ storeId: scope.storeId }, { storeId: null }] },
        { provider: 'stripe_platform', merchant: { tier: 'TIER_A_PLATFORM', status: 'active' } }
      ]
    }
  });
  if (!gatewayVault || !isCheckoutProviderSupported(gatewayVault.provider)) throw new PaymentReconciliationRequired();

  const credentials = decryptCredentials(gatewayVault.credentialsCipher);
  const secretKey = String(credentials.secretKey ?? '').trim();
  if (!secretKey) throw new PaymentReconciliationRequired();

  checkEnvironment(session.apiEnvironment, secretKey);
  const stripe = createStripeClient(secretKey);
  const operation = jsonRecord(transaction.metadata);
  let paymentIntent;
  if (transaction.providerId) {
    paymentIntent = await stripe.paymentIntents.retrieve(transaction.providerId);
  } else {
    const fingerprint = createHash('sha256').update(gatewayVault.credentialsCipher).digest('hex');
    if (isStripeRetryExpired(transaction.createdAt) || operation.credentialFingerprint !== fingerprint) {
      throw new PaymentReconciliationRequired();
    }
    const idempotencyKey = `xpay_pi_${transaction.id}_${normalizedMethod}`;
    paymentIntent = await stripe.paymentIntents.create({
      amount: data.amount,
      currency: currency.toLowerCase(),
      metadata: { ...(operation.providerMetadata as Record<string, string>), xpay_transaction_id: transaction.id }
    }, { idempotencyKey });
  }

  if (paymentIntent.amount !== data.amount || paymentIntent.currency.toUpperCase() !== currency
    || paymentIntent.metadata?.xpay_transaction_id !== transaction.id) {
    throw new PaymentReconciliationRequired();
  }

  const bound = await prisma.transaction.updateMany({
    where: { id: transaction.id, OR: [{ providerId: null }, { providerId: paymentIntent.id }] },
    data: { providerId: paymentIntent.id }
  });
  if (bound.count !== 1) throw new PaymentReconciliationRequired();

  const details = paymentIntent.next_action?.multibanco_display_details;
  return {
    transactionId: transaction.id,
    reference: data.merchantReference,
    gateway: 'STRIPE',
    checkoutData: {
      clientSecret: paymentIntent.client_secret,
      providerTxId: paymentIntent.id,
      publicKey: credentials.publicKey,
      paymentMethod: normalizedMethod,
      multibancoDetails: details ? {
        entity: details.entity ?? null,
        reference: details.reference ?? null,
        expiresAt: details.expires_at ? new Date(details.expires_at * 1000).toISOString() : null,
        hostedVoucherUrl: details.hosted_voucher_url ?? null
      } : null
    }
  };
};
