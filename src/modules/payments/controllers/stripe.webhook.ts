import {
  Request,
  Response
} from 'express';

import { Prisma, type Transaction } from '@prisma/client';
import prisma from '../../../core/prisma';
import Stripe from 'stripe';

import {
  dispatchMerchantWebhook
} from '../../../core/utils/webhook-dispatcher';
import { logger } from '../../../core/utils/logger';
import { tryDecryptCredentials } from '../../../core/utils/vault-crypto';

import { currencyMinorUnitFactor, isZeroDecimalCurrency } from '../../../core/utils/currency-units';
import { resolveLegacyCheckoutSession } from '../services/checkout-transaction.service';
import { Exec001CommercialService } from '../../commercial/exec001-commercial.service';

/*
 * Instance used exclusively for webhook signature verification —
 * constructEvent is local cryptography and never calls the API.
 */
const stripeCrypto = new Stripe('sk_verification_only', {
  apiVersion: '2026-06-24.dahlia' as Stripe.LatestApiVersion
});

const supportedEvents = new Set([
  'payment_intent.succeeded',
  'payment_intent.payment_failed',
  'payment_intent.processing',
  'payment_intent.canceled',
  'charge.refunded'
]);

const sanitizePaymentIntent = (
  paymentIntent: any
) => ({
  id: paymentIntent?.id ?? null,
  object:
    paymentIntent?.object ??
    'payment_intent',
  amount:
    paymentIntent?.amount ?? null,
  amountReceived:
    paymentIntent?.amount_received ??
    null,
  currency:
    paymentIntent?.currency ?? null,
  status:
    paymentIntent?.status ?? null,
  livemode:
    paymentIntent?.livemode ?? null,
  paymentMethod:
    typeof paymentIntent
      ?.payment_method === 'string'
      ? paymentIntent.payment_method
      : paymentIntent
          ?.payment_method?.id ??
        null,
  paymentMethodTypes:
    paymentIntent
      ?.payment_method_types ?? [],
  latestCharge:
    typeof paymentIntent
      ?.latest_charge === 'string'
      ? paymentIntent.latest_charge
      : paymentIntent
          ?.latest_charge?.id ??
        null,
  nextActionType:
    paymentIntent
      ?.next_action?.type ??
    null,
  failureCode:
    paymentIntent
      ?.last_payment_error?.code ??
    null,
  declineCode:
    paymentIntent
      ?.last_payment_error
      ?.decline_code ??
    null,
  failureMessage:
    paymentIntent
      ?.last_payment_error
      ?.message ??
    null,
  metadata: {
    xpayTransactionId:
      paymentIntent
        ?.metadata
        ?.xpay_transaction_id ??
      null,
    merchantReference:
      paymentIntent
        ?.metadata
        ?.merchant_reference ??
      null,
    observerStoreCode:
      paymentIntent
        ?.metadata
        ?.xpay_observer_store_code ??
      null
  }
});

const mapEventStatus = (
  eventType: string
): string => {
  switch (eventType) {
    case 'payment_intent.succeeded':
      return 'succeeded';

    case 'payment_intent.payment_failed':
      return 'failed';

    case 'payment_intent.processing':
      return 'processing';

    case 'payment_intent.canceled':
      return 'canceled';

    case 'charge.refunded':
      return 'refunded';

    default:
      return 'pending';
  }
};

/*
 * Collects every signing secret that may own this event:
 * the platform secret (env) plus the webhookSecret stored in each
 * active Stripe gateway vault (per-merchant accounts).
 */
async function collectCandidateSecrets() {
  const candidates = new Map<string, { platform: boolean; vaultIds: Set<string> }>();
  const platformSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (platformSecret) candidates.set(platformSecret, { platform: true, vaultIds: new Set() });

  const vaults = await prisma.gatewayVault.findMany({
    where: { provider: { contains: 'stripe', mode: 'insensitive' } },
    select: { id: true, credentialsCipher: true }
  });
  for (const vault of vaults) {
    const credentials = tryDecryptCredentials(vault.credentialsCipher);
    const secret = typeof credentials?.webhookSecret === 'string' ? credentials.webhookSecret.trim() : '';
    if (!secret) continue;

    const candidate = candidates.get(secret) ?? { platform: false, vaultIds: new Set<string>() };
    candidate.vaultIds.add(vault.id);
    candidates.set(secret, candidate);
  }
  return candidates;
}

export const handleStripeWebhook =
  async (
    req: Request,
    res: Response
  ) => {
    try {
      const signature = req.headers[
        'stripe-signature'
      ] as string | undefined;

      if (typeof signature !== 'string' || !Buffer.isBuffer(req.body)) {
        logger.warn(
          'stripe_webhook_rejected',
          {
            reason: 'missing_signature_header'
          }
        );

        return res.status(400).json({
          received: false,
          error: 'missing_signature_header'
        });
      }
      const rawBody = req.body;

      /*
       * Signature verification. An event is accepted only when it
       * validates against a configured secret. No unverified event
       * ever reaches financial state.
       */
      const candidateSecrets =
        await collectCandidateSecrets();

      if (
        candidateSecrets.size === 0
      ) {
        logger.error(
          'stripe_webhook_rejected',
          {
            reason:
              'no_signing_secret_configured',
            hint: 'Set STRIPE_WEBHOOK_SECRET (platform) or store webhookSecret in the Stripe gateway vault.'
          }
        );

        return res.status(400).json({
          received: false,
          error:
            'no_signing_secret_configured'
        });
      }

      let event: Stripe.Event | null =
        null;

      let signer: { platform: boolean; vaultIds: Set<string> } | undefined;
      for (const [secret, candidate] of candidateSecrets) {
        try {
          event = stripeCrypto.webhooks.constructEvent(
            rawBody,
            signature,
            secret
          );

          signer = candidate;
          break;
        } catch {
          /* try next candidate secret */
        }
      }

      if (!event || !signer) {
        logger.warn(
          'stripe_webhook_rejected',
          {
            reason: 'invalid_signature'
          }
        );

        return res.status(400).json({
          received: false,
          error: 'invalid_signature'
        });
      }

      if (
        !supportedEvents.has(
          String(event.type)
        )
      ) {
        return res.status(200).json({
          received: true,
          ignored: true
        });
      }

      const eventObject = (
        event.data as any
      )?.object;

      const paymentIntent = eventObject;

      const metaTxId =
        paymentIntent
          ?.metadata
          ?.xpay_transaction_id ??
        paymentIntent
          ?.metadata
          ?.xpayments_transaction_id ??
        null;

      const providerPiId =
        event.type === 'charge.refunded'
          ? (typeof eventObject?.payment_intent === 'string'
              ? eventObject.payment_intent
              : eventObject?.payment_intent?.id ?? null)
          : (typeof eventObject?.id === 'string' ? eventObject.id : null);

      const include = { gatewayVault: { include: { merchant: { select: { tier: true } } } } } as const;
      const validMetadataId = typeof metaTxId === 'string'
        && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(metaTxId);
      const candidates = providerPiId
        ? await prisma.transaction.findMany({
            where: {
              OR: [
                { providerId: providerPiId },
                ...(validMetadataId ? [{ id: metaTxId, providerId: null }] : [])
              ]
            },
            include
          })
        : [];
      const known = candidates.filter(candidate => candidate.providerId === providerPiId);
      const eligible = (known.length ? known : candidates).filter(candidate => {
        const vault = candidate.gatewayVault;
        if (vault) {
          if (!vault.provider.toLowerCase().startsWith('stripe')) return false;
          const matched = signer.vaultIds.has(vault.id)
            || (signer.platform && vault.provider === 'stripe_platform' && vault.merchant.tier === 'TIER_A_PLATFORM');
          if (!matched) return false;

          const key = tryDecryptCredentials(vault.credentialsCipher).secretKey;
          const mode = typeof key === 'string' ? /^(?:sk|rk)_(live|test)_/.exec(key.trim())?.[1] : null;
          return !mode || event.livemode === (mode === 'live');
        }
        return signer.platform && candidate.gateway === 'stripe_platform' && candidate.providerId === providerPiId;
      });
      let transaction: Transaction | null = eligible.length === 1 ? eligible[0] : null;

      const observerStoreCode =
        paymentIntent
          ?.metadata
          ?.xpay_observer_store_code ?? null;

      if (!transaction && observerStoreCode) {
        const observerStore = await prisma.store.findFirst({
          where: { storeCode: observerStoreCode, processingMode: 'OBSERVER' },
          include: { merchant: true }
        });

        if (observerStore) {
          transaction = await prisma.transaction.create({
            data: {
              merchantId: observerStore.merchantId,
              storeId: observerStore.id,
              reference: `obs_${paymentIntent.id}`,
              customerEmail: paymentIntent?.metadata?.customer_email ?? null,
              customer: paymentIntent?.metadata?.customer_name ?? null,
              amount: Number(((paymentIntent?.amount ?? 0) / 100).toFixed(2)),
              currency: (paymentIntent?.currency ?? 'eur').toUpperCase(),
              status: 'pending',
              method: 'card',
              gateway: 'stripe',
              providerId: paymentIntent.id,
              metadata: {
                observer: true,
                observerStoreCode: observerStoreCode,
                source: 'stripe_webhook_fallback'
              },
              rawRequest: { paymentIntentId: paymentIntent.id }
            }
          });

          logger.info('stripe_webhook_observer_fallback', {
            transactionId: transaction!.id,
            storeCode: observerStoreCode,
            merchantId: observerStore.merchantId,
            providerPiId: paymentIntent.id
          });
        }
      }

      /* Catch-all para modo Observer: pagamentos Stripe sem xpay_transaction_id
       * e sem xpay_observer_store_code sao atribuidos ao merchant observador
       * (LBusiness), pois partilham a mesma conta Stripe e todo o fluxo nao-orquestrado
       * e considerado deles nesta fase.
       *
       * GUARDA DE SEGURANCA: apenas atribui se o signer do webhook corresponder
       * a um gateway vault do merchant LBusiness. Nao atribuimos pagamentos de
       * contas Stripe desconhecidas ao LBusiness por defeito.
       */
      if (!transaction && !observerStoreCode) {
        const observerStore = await prisma.store.findFirst({
          where: { storeCode: 'LBusiness', processingMode: 'OBSERVER' },
          include: { merchant: true }
        });

        if (observerStore) {
          /* Verificar se o signer pertence a um vault do merchant LBusiness */
          const lbusinessVaults = await prisma.gatewayVault.findMany({
            where: {
              merchantId: observerStore.merchantId,
              provider: { contains: 'stripe', mode: 'insensitive' },
              isActive: true
            },
            select: { id: true }
          });

          const lbusinessVaultIds = new Set(lbusinessVaults.map(v => v.id));
          const signerMatchesLBusiness = lbusinessVaultIds.size > 0
            && Array.from(signer.vaultIds).some(vaultId => lbusinessVaultIds.has(vaultId));

          if (!signerMatchesLBusiness) {
            logger.warn('stripe_webhook_catchall_rejected', {
              reason: 'signer_not_lbusiness_vault',
              eventId: event.id,
              providerPiId: paymentIntent.id,
              signerVaultIds: Array.from(signer.vaultIds),
              lbusinessVaultIds: Array.from(lbusinessVaultIds)
            });
            return res.status(200).json({ received: true, ignored: true });
          }

          transaction = await prisma.transaction.create({
            data: {
              merchantId: observerStore.merchantId,
              storeId: observerStore.id,
              reference: `obs_${paymentIntent.id}`,
              customerEmail: paymentIntent?.metadata?.customer_email ?? null,
              customer: paymentIntent?.metadata?.customer_name ?? null,
              amount: Number(((paymentIntent?.amount ?? 0) / 100).toFixed(2)),
              currency: (paymentIntent?.currency ?? 'eur').toUpperCase(),
              status: 'pending',
              method: 'card',
              gateway: 'stripe',
              providerId: paymentIntent.id,
              metadata: {
                observer: true,
                observerStoreCode: 'LBusiness',
                source: 'stripe_webhook_catchall',
                signerVerified: true
              },
              rawRequest: { paymentIntentId: paymentIntent.id }
            }
          });

          logger.info('stripe_webhook_observer_catchall', {
            transactionId: transaction!.id,
            merchantId: observerStore.merchantId,
            providerPiId: paymentIntent.id,
            signerVerified: true
          });
        }
      }

      if (!transaction || !providerPiId) {
        logger.warn('stripe_webhook_ignored', { reason: 'transaction_or_signing_account_mismatch', eventId: event.id });
        return res.status(200).json({ received: true, ignored: true });
      }

      if (event.type !== 'charge.refunded') {
        const expectedAmount = transaction.amount.times(currencyMinorUnitFactor(transaction.currency)).toNumber();
        if (paymentIntent?.amount !== expectedAmount
          || paymentIntent?.currency?.toUpperCase() !== transaction.currency.toUpperCase()
          || (event.type === 'payment_intent.succeeded' && paymentIntent?.amount_received !== expectedAmount)) {
          logger.warn('stripe_webhook_ignored', { reason: 'amount_or_currency_mismatch', transactionId: transaction.id, eventId: event.id });
          return res.status(200).json({ received: true, ignored: true });
        }
      }

      const transactionId = transaction.id;

      /* Resolver processingMode da store para definir a taxa XPAY.
       * Modo Observer: feeRate = 0 (sem taxa XPAY, apenas margem de 1%).
       * Modo Orquestrado: feeRate = 0.02 (2% taxa XPAY).
       */
      let storeProcessingMode = 'ORCHESTRATED';
      if (transaction.storeId) {
        const store = await prisma.store.findUnique({
          where: { id: transaction.storeId },
          select: { processingMode: true }
        });
        if (store) {
          storeProcessingMode = store.processingMode;
        }
      }

      const newStatus = mapEventStatus(event.type);
      const safeResponse = sanitizePaymentIntent(paymentIntent);
      const checkoutSessionId = transaction.checkoutSessionId ?? await resolveLegacyCheckoutSession(transaction);
      const sessionWhere = checkoutSessionId && transaction.storeId ? {
        id: checkoutSessionId,
        storeId: transaction.storeId,
        merchantId: transaction.merchantId,
        status: { not: 'succeeded' }
      } : null;
      const checkoutBinding = checkoutSessionId && !transaction.checkoutSessionId ? { checkoutSessionId } : {};
      const providerMatch: Prisma.TransactionWhereInput = {
        id: transactionId,
        OR: [{ providerId: null }, { providerId: providerPiId }],
        status: { notIn: ['succeeded', 'canceled', 'refunded'] }
      };

      /*
       * Unit contract: transactions.amount is stored in MAJOR units
       * (e.g. 5.00 for €5.00) matching wallets and movements.
       */
      const amountMajor = transaction.amount;

      /* Fee Engine: Net = Gross - XPAY Fees (fees include provider cost).
       * Replaces the previous fixed 2% Orchestrator fee.
       * Observer stores: fee = 0 (no XPAY fee, only provider margin). */
      let feeResult: { data: { feeAmount: number; netAmount: number; feePolicyId: string | null; percentBps: number; fixedMinorAmount: number; commercialSnapshot: any } };
      if (storeProcessingMode === 'OBSERVER') {
        feeResult = {
          data: {
            feeAmount: 0,
            netAmount: amountMajor.toNumber(),
            feePolicyId: null,
            percentBps: 0,
            fixedMinorAmount: 0,
            commercialSnapshot: null
          }
        };
      } else {
        feeResult = await Exec001CommercialService.calculateFee({
          merchantId: transaction.merchantId,
          storeId: transaction.storeId ?? undefined,
          routeId: undefined,
          method: transaction.method,
          currency: transaction.currency,
          amount: amountMajor.toNumber(),
          flow: 'transaction'
        });
      }

      const feePolicyId = feeResult.data.feePolicyId ?? null;
      const totalFee = new Prisma.Decimal(feeResult.data.feeAmount);
      const netAmount = new Prisma.Decimal(feeResult.data.netAmount);

      /* Observer/Orchestrator separation: observer transactions are
       * external observations only. They never create wallet movements
       * or affect the Orchestrator wallet balance. */
      const isObserverTransaction =
        typeof transaction.metadata === 'object'
        && transaction.metadata !== null
        && (transaction.metadata as any).observer === true;

      let financialProcessingDone =
        false;

      if (
        newStatus === 'succeeded'
      ) {
        financialProcessingDone =
          await prisma.$transaction(
            async tx => {
              /*
               * Atomic claim: only one execution can
               * move a not-yet-succeeded transaction
               * to succeeded. Duplicate events are
               * financially inert.
               */
              const claim = await tx.transaction.updateMany({
                where: providerMatch,
                data: {
                  ...checkoutBinding,
                  status: 'succeeded',
                  providerId: providerPiId,
                  fee: totalFee,
                  rawResponse: {
                    ...safeResponse,
                    feePolicyId,
                    feeAmount: totalFee.toNumber(),
                    netAmount: netAmount.toNumber()
                  }
                }
              });
              if (claim.count === 0) return false;
              if (sessionWhere) {
                await tx.checkoutSession.updateMany({
                  where: sessionWhere,
                  data: { status: 'succeeded' }
                });
              }

              /* Observer transactions: skip wallet/movement entirely. */
              if (isObserverTransaction) {
                return true;
              }

              const currencyUpper =
                transaction.currency.toUpperCase();

              const wallet =
                await tx.wallet.upsert({
                  where: {
                    merchantId_currency: {
                      merchantId:
                        transaction
                          .merchantId,
                      currency:
                        currencyUpper
                    }
                  },
                  update: {
                    balance: {
                      increment: netAmount
                    }
                  },
                  create: {
                    merchantId:
                      transaction
                        .merchantId,
                    currency:
                      currencyUpper,
                    balance:
                      netAmount,
                    available: 0,
                    reserved: 0,
                    type: 'fiat'
                  }
                });

              await tx.walletMovement.create({
                data: {
                  walletId:
                    wallet.id,
                  merchantId:
                    transaction
                      .merchantId,
                  currency:
                    currencyUpper,
                  type: 'payment',
                  direction: 'in',
                  amount:
                    netAmount,
                  status: 'pendente',
                  reference:
                    transaction.id,
                  metadata: {
                    provider:
                      'stripe',
                    providerId:
                      paymentIntent.id,
                    eventId:
                      event.id ?? null,
                    grossAmount:
                      amountMajor.toNumber(),
                    fee:
                      totalFee.toNumber(),
                    netAmount: netAmount.toNumber(),
                    feePolicyId
                  }
                }
              });

              return true;
            }
          );
      } else {
        /*
         * Never let a late failure/canceled
         * event revert a succeeded transaction.
         */
        await prisma.$transaction(async tx => {
          const transition = await tx.transaction.updateMany({
            where: {
              ...providerMatch,
              status: { notIn: ['succeeded', 'canceled', 'refunded'] }
            },
            data: { ...checkoutBinding, status: newStatus, providerId: providerPiId, fee: 0, rawResponse: safeResponse }
          });
          if (transition.count && sessionWhere) {
            await tx.checkoutSession.updateMany({
              where: sessionWhere,
              data: { status: newStatus }
            });
          }
        });
      }

      /*
       * Merchant notification is sent even for
       * repeated events. Merchants deduplicate by
       * transaction + event type.
       */
      try {
        await dispatchMerchantWebhook(
          transaction.id,
          event.type,
          safeResponse
        );
      } catch (dispatchError) {
        logger.error(
          'merchant_webhook_dispatch_failed',
          {
            transactionId:
              transaction.id,
            error:
              dispatchError instanceof
              Error
                ? dispatchError.message
                : String(
                    dispatchError
                  )
          }
        );

        /*
         * Stripe processing already completed.
         * Never return 500 here — that would
         * duplicate financial effects.
         */
      }

      logger.info(
        'stripe_webhook_processed',
        {
          eventId: event.id ?? null,
          eventType: event.type,
          transactionId,
          providerId: providerPiId,
          status: newStatus,
          financialProcessingDone
        }
      );

      return res.status(200).json({
        received: true,
        transactionId,
        status: newStatus,
        financialProcessingDone
      });
    } catch (error) {
      logger.error(
        'stripe_webhook_fatal_error',
        {
          error:
            error instanceof Error
              ? error.message
              : String(error)
        }
      );

      return res.status(500).json({
        received: false,
        error: 'internal_server_error'
      });
    }
  };
