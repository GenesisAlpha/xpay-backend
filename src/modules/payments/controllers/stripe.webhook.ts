import {
  Request,
  Response
} from 'express';

import {
  PrismaClient
} from '@prisma/client';
import Stripe from 'stripe';

import {
  dispatchMerchantWebhook
} from '../../../core/utils/webhook-dispatcher';
import { logger } from '../../../core/utils/logger';
import { tryDecryptCredentials } from '../../../core/utils/vault-crypto';

const prisma = new PrismaClient();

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
async function collectCandidateSecrets(): Promise<
  string[]
> {
  const secrets: string[] = [];

  const platformSecret =
    process.env.STRIPE_WEBHOOK_SECRET;

  if (
    platformSecret &&
    platformSecret.trim()
  ) {
    secrets.push(platformSecret.trim());
  }

  const vaults = await prisma.gatewayVault.findMany(
    {
      where: {
        isActive: true,
        provider: {
          contains: 'stripe',
          mode: 'insensitive'
        }
      },
      select: {
        credentialsCipher: true
      }
    }
  );

  for (const vault of vaults) {
    const credentials =
      tryDecryptCredentials(
        vault.credentialsCipher
      );

    const secret = credentials
      ?.webhookSecret;

    if (
      typeof secret === 'string' &&
      secret.trim()
    ) {
      secrets.push(secret.trim());
    }
  }

  return [...new Set(secrets)];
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

      const rawBody = Buffer.isBuffer(
        req.body
      )
        ? (req.body as Buffer)
        : Buffer.from(
            JSON.stringify(req.body ?? {})
          );

      if (!signature) {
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

      /*
       * Signature verification. An event is accepted only when it
       * validates against a configured secret. No unverified event
       * ever reaches financial state.
       */
      const candidateSecrets =
        await collectCandidateSecrets();

      if (
        candidateSecrets.length === 0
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

      for (const secret of candidateSecrets) {
        try {
          event = stripeCrypto.webhooks.constructEvent(
            rawBody,
            signature,
            secret
          );

          break;
        } catch {
          /* try next candidate secret */
        }
      }

      if (!event) {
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

      const observerStoreCode =
        paymentIntent
          ?.metadata
          ?.xpay_observer_store_code ?? null;

      let transaction = metaTxId
        ? await prisma.transaction.findUnique({ where: { id: String(metaTxId) } })
        : providerPiId
          ? await prisma.transaction.findFirst({ where: { providerId: String(providerPiId) } })
          : null;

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
            transactionId: transaction.id,
            storeCode: observerStoreCode,
            merchantId: observerStore.merchantId,
            providerPiId: paymentIntent.id
          });
        }
      }

      /* Catch-all para modo Observer: pagamentos Stripe sem xpay_transaction_id
       * e sem xpay_observer_store_code ainda sao atribuidos ao merchant observador
       * (LBusiness), pois partilham a mesma conta Stripe e todo o fluxo nao-orquestrado
       * e considerado deles nesta fase.
       */
      if (!transaction && !observerStoreCode) {
        const observerStore = await prisma.store.findFirst({
          where: { storeCode: 'LBusiness', processingMode: 'OBSERVER' },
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
                observerStoreCode: 'LBusiness',
                source: 'stripe_webhook_catchall'
              },
              rawRequest: { paymentIntentId: paymentIntent.id }
            }
          });

          logger.info('stripe_webhook_observer_catchall', {
            transactionId: transaction.id,
            merchantId: observerStore.merchantId,
            providerPiId: paymentIntent.id
          });
        }
      }

      if (!transaction) {
        logger.warn(
          'stripe_webhook_ignored',
          {
            reason: metaTxId ? 'transaction_not_found' : 'transaction_id_missing',
            transactionId: metaTxId,
            providerPiId,
            eventId: event.id
          }
        );

        return res.status(200).json({
          received: true,
          ignored: true,
          reason: metaTxId ? 'transaction_not_found' : 'transaction_id_missing'
        });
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

      const newStatus =
        mapEventStatus(event.type);

      const safeResponse =
        sanitizePaymentIntent(
          paymentIntent
        );

      /*
       * Unit contract: transactions.amount is stored in MAJOR units
       * (e.g. 5.00 for €5.00) matching wallets and movements.
       */
      const amountMajor =
        Number(transaction.amount);

      const feeRate = storeProcessingMode === 'OBSERVER' ? 0 : 0.02;

      const totalFee =
        newStatus === 'succeeded'
          ? Number(
              (
                amountMajor *
                feeRate
              ).toFixed(2)
            )
          : 0;

      const netAmount =
        newStatus === 'succeeded'
          ? Number(
              (
                amountMajor -
                totalFee
              ).toFixed(2)
            )
          : 0;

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
              const claim =
                await tx.transaction.updateMany({
                  where: {
                    id: transactionId,
                    status: {
                      not: 'succeeded'
                    }
                  },
                  data: {
                    status: 'succeeded',
                    providerId:
                      paymentIntent.id,
                    fee: totalFee,
                    rawResponse:
                      safeResponse
                  }
                });

              /*
               * Checkout sessions are the public, provider-neutral
               * status surface used by the hosted/embedded checkout
               * and merchants. Keep them aligned with the transaction
               * in the same DB tx.
               */
              await tx.checkoutSession.updateMany({
                where: {
                  reference:
                    transaction.reference,
                  status: {
                    not: 'succeeded'
                  }
                },
                data: {
                  status: 'succeeded'
                }
              });

              if (
                claim.count === 0
              ) {
                return false;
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
                      increment:
                        netAmount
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
                      amountMajor,
                    fee:
                      totalFee,
                    netAmount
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
          await tx.transaction.updateMany({
            where: {
              id: transactionId,
              status: {
                not: 'succeeded'
              }
            },
            data: {
              status: newStatus,
              providerId:
                paymentIntent.id,
              fee: 0,
              rawResponse:
                safeResponse
            }
          });

          await tx.checkoutSession.updateMany({
            where: {
              reference:
                transaction.reference,
              status: {
                not: 'succeeded'
              }
            },
            data: {
              status: newStatus
            }
          });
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
          providerId: paymentIntent.id,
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
