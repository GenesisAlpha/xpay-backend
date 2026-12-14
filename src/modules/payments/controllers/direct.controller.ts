import {
  Request,
  Response
} from 'express';

import { Prisma, type Transaction } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import prisma from '../../../core/prisma';


import { hashApiKey } from '../../../core/utils/api-key';
import { env } from '../../../core/env';
import { tryDecryptCredentials } from '../../../core/utils/vault-crypto';
import { createStripeClient } from '../../../core/utils/stripe-client';

import { currencyMinorUnitFactor, isZeroDecimalCurrency } from '../../../core/utils/currency-units';
import { isStripeRetryExpired, jsonRecord, PaymentReconciliationRequired } from '../services/checkout-transaction.service';
import { resolveProviderRouteV2, type RoutingV2Request } from '../../routing/services/provider-routing-v2.service';

const normalizePaymentMethod = (
  value: unknown
): string => {
  const method = String(
    value ?? 'card'
  )
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');

  if (method === 'mbway') {
    return 'mb_way';
  }

  return method;
};

const normalizePhone = (
  value: unknown,
  paymentMethod: string
): string | null => {
  if (!value) {
    return null;
  }

  let phone = String(value)
    .trim()
    .replace(/\s+/g, '')
    .replace(/[().-]/g, '');

  if (phone.startsWith('00')) {
    phone = `+${phone.slice(2)}`;
  }

  /*
   * Bizum
   *
   * Aceita:
   * 600000001
   * 34600000001
   * 0034600000001
   * +34600000001
   */
  if (paymentMethod === 'bizum') {
    if (/^\d{9}$/.test(phone)) {
      phone = `+34${phone}`;
    } else if (/^34\d{9}$/.test(phone)) {
      phone = `+${phone}`;
    }

    return /^\+34\d{9}$/.test(phone)
      ? phone
      : null;
  }

  /*
   * MB WAY
   *
   * Aceita:
   * 911111111
   * 351911111111
   * 00351911111111
   * +351911111111
   */
  if (paymentMethod === 'mb_way') {
    if (/^\d{9}$/.test(phone)) {
      phone = `+351${phone}`;
    } else if (/^351\d{9}$/.test(phone)) {
      phone = `+${phone}`;
    }

    return /^\+351\d{9}$/.test(phone)
      ? phone
      : null;
  }

  if (!phone.startsWith('+')) {
    phone = `+${phone}`;
  }

  return /^\+\d{8,15}$/.test(phone)
    ? phone
    : null;
};

const parseRoutingRules = (
  rules: unknown
): Record<string, string> => {
  try {
    if (typeof rules === 'string') {
      return JSON.parse(
        rules
          .replace(/\\"/g, '"')
          .replace(/^"|"$/g, '')
      );
    }

    if (
      rules &&
      typeof rules === 'object'
    ) {
      return rules as Record<
        string,
        string
      >;
    }

    return {};
  } catch {
    return {};
  }
};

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
  paymentMethodTypes:
    paymentIntent
      ?.payment_method_types ?? [],
  nextActionType:
    paymentIntent?.next_action?.type ??
    null,
  latestCharge:
    paymentIntent?.latest_charge ??
    null,
  failureCode:
    paymentIntent
      ?.last_payment_error?.code ??
    null,
  declineCode:
    paymentIntent
      ?.last_payment_error
      ?.decline_code ?? null,
  failureMessage:
    paymentIntent
      ?.last_payment_error?.message ??
    null
});

const getStripeMode = (
  secretKey: string
): 'test' | 'live' | 'unknown' => {
  if (
    secretKey.startsWith('sk_test_') ||
    secretKey.startsWith('rk_test_')
  ) {
    return 'test';
  }

  if (
    secretKey.startsWith('sk_live_') ||
    secretKey.startsWith('rk_live_')
  ) {
    return 'live';
  }

  return 'unknown';
};

export const processDirectCharge =
  async (
    req: Request,
    res: Response
  ) => {
    let transaction: Transaction | null = null;

    try {
      const body = jsonRecord(req.body);
      const { amount, currency } = body;
      const metadata = jsonRecord(body.metadata);
      const customer = jsonRecord(body.customer);
      const paymentMethods = Array.isArray(body.payment_method_types) ? body.payment_method_types : [];

      const authorization =
        req.headers.authorization;

      const apiKey =
        authorization?.startsWith(
          'Bearer '
        )
          ? authorization
              .slice('Bearer '.length)
              .trim()
          : String(
              req.headers['x-api-key'] ??
                ''
            ).trim();

      if (!apiKey) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'API_KEY_REQUIRED',
            message:
              'API Key não fornecida.'
          }
        });
      }

      const keyRecord =
        await prisma.apiKey.findUnique({
          where: {
            keyHash: hashApiKey(apiKey)
          },
          include: {
            store: true
          }
        });

      if (
        !keyRecord ||
        keyRecord.store.status !==
          'active'
      ) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'ACCESS_DENIED',
            message: 'Acesso negado.'
          }
        });
      }

      const amountMinor = typeof amount === 'number' || (typeof amount === 'string' && /^\d+$/.test(amount.trim()))
        ? Number(amount) : NaN;

      if (
        !Number.isSafeInteger(
          amountMinor
        ) ||
        amountMinor <= 0
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_AMOUNT',
            message:
              'O amount deve ser um inteiro positivo em unidades mínimas da moeda.'
          }
        });
      }

      const currencyUpper = String(
        currency ?? ''
      )
        .trim()
        .toUpperCase();

      if (
        !/^[A-Z]{3}$/.test(
          currencyUpper
        )
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_CURRENCY',
            message: 'Moeda inválida.'
          }
        });
      }

      const rawMethod =
        normalizePaymentMethod(
          paymentMethods[0]
        );

      if (
        rawMethod === 'bizum' &&
        currencyUpper !== 'EUR'
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code:
              'BIZUM_EUR_REQUIRED',
            message:
              'Bizum aceita apenas pagamentos em EUR.'
          }
        });
      }

      if (
        rawMethod === 'bizum' &&
        (
          amountMinor < 50 ||
          amountMinor > 500000
        )
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code:
              'BIZUM_AMOUNT_OUT_OF_RANGE',
            message:
              'O valor Bizum deve estar entre EUR 0,50 e EUR 5.000,00.'
          }
        });
      }

      const phone = normalizePhone(
        customer.phone,
        rawMethod
      );

      if (
        rawMethod === 'mb_way' &&
        !phone
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code:
              'INVALID_MBWAY_PHONE',
            message:
              'Telefone inválido para MB WAY.'
          }
        });
      }

      if (
        rawMethod === 'bizum' &&
        !phone
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code:
              'INVALID_BIZUM_PHONE',
            message:
              'Informe um número espanhol válido para Bizum.'
          }
        });
      }

      const store = keyRecord.store;

      /* --- Routing Engine (V2) ---
       * Resolve the provider route before selecting a gateway vault.
       * Validates eligibility (method, currency, amount limits) before any
       * provider call. Persists the routing decision as a PaymentAttempt. */
      const routingRequest: RoutingV2Request = {
        merchantId: store.merchantId,
        storeId: store.id,
        method: rawMethod,
        currency: currencyUpper,
        amountMinor,
        environment: keyRecord.environment as 'test' | 'live'
      };
      const routing = await resolveProviderRouteV2(routingRequest);

      const idempotencyHeader = req.headers['idempotency-key'];
      const generatedReference = typeof idempotencyHeader === 'string' && idempotencyHeader.trim()
        ? `REQ-${createHash('sha256').update(store.id).update(':').update(idempotencyHeader.trim()).digest('hex')}`
        : `REQ-${randomUUID()}`;
      const merchantReference = String(
        metadata.order_id ?? metadata.reference ?? body.reference ?? generatedReference
      ).trim();
      if (!merchantReference || merchantReference.length > 255) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_REFERENCE', message: 'Referência de pagamento inválida.' }
        });
      }

      const amountMajor = new Prisma.Decimal(amountMinor).div(currencyMinorUnitFactor(currencyUpper));
      const scope = { merchantId: store.merchantId, storeId: store.id };
      const validateReference = (existing: Transaction) => {
        if (existing.merchantId !== scope.merchantId || existing.storeId !== scope.storeId
          || existing.checkoutSessionId || !existing.rawRequest || existing.method !== rawMethod
          || existing.currency !== currencyUpper || !existing.amount.equals(amountMajor)) {
          throw new PaymentReconciliationRequired();
        }
      };
      transaction = await prisma.transaction.findUnique({ where: { reference: merchantReference } });

      if (transaction) {
        validateReference(transaction);
        if (transaction.status === 'succeeded') {
          return res.status(409).json({
            success: false,
            error: { code: 'TRANSACTION_ALREADY_PAID', message: 'Transação já paga.' }
          });
        }
      }

      const availableVaults =
        await prisma.gatewayVault.findMany({
          where: {
            merchantId:
              store.merchantId,
            isActive: true,
            OR: [
              {
                storeId: null
              },
              {
                storeId: store.id
              }
            ]
          }
        });

      const routingRules =
        parseRoutingRules(
          store.routingRules
        );

      const targetProvider =
        routingRules[rawMethod];

      /* --- V2 Routing Engine integration ---
       * When the store has V2 routing enabled and a candidate is selected,
       * use the resolved provider account's gateway vault. Otherwise fall
       * back to legacy vault selection. */
      let v2SelectedVault = null;
      let routeId = null;
      let routeVersionId = null;
      let providerAccountId = null;

      if (routing.mode === 'v2' && routing.selected && routing.selected.gatewayVaultId) {
        const selected = routing.selected;
        const v2Vault = availableVaults.find(v => v.id === selected.gatewayVaultId);
        if (v2Vault) {
          v2SelectedVault = v2Vault;
          providerAccountId = selected.providerAccountId;
        }
      }

      let gatewayVault =
        v2SelectedVault ??
        (targetProvider
          ? availableVaults.find(
              vault =>
                vault.provider
                  .toLowerCase() ===
                targetProvider
                  .toLowerCase()
            )
          : undefined);

      /*
       * Métodos locais Stripe:
       * na ausência de routing rule,
       * priorizar um Stripe Vault.
       */
      if (
        !gatewayVault &&
        [
          'bizum',
          'mb_way',
          'multibanco'
        ].includes(rawMethod)
      ) {
        gatewayVault =
          availableVaults.find(
            vault =>
              vault.provider
                .toLowerCase()
                .startsWith('stripe')
          );
      }

      /*
       * Platform-managed Stripe routing.
       *
       * Merchants without their own Stripe vault are routed through the
       * TIER_A_PLATFORM owner's encrypted Stripe vault when the store is
       * explicitly configured to `stripe_platform`. This mirrors the
       * resolution already performed by payment.service.ts (checkout
       * initiate) so both surfaces behave identically.
       */
      if (
        !gatewayVault &&
        String(targetProvider ?? '')
          .trim()
          .toLowerCase() === 'stripe_platform'
      ) {
        const platformVault =
          await prisma.gatewayVault.findFirst({
            where: {
              provider: 'stripe_platform',
              isActive: true,
              merchant: {
                tier: 'TIER_A_PLATFORM',
                status: 'active'
              }
            },
            orderBy: {
              createdAt: 'desc'
            }
          });

        if (platformVault) {
          gatewayVault = platformVault;
        }
      }

      gatewayVault ??= availableVaults[0];

      if (transaction) {
        gatewayVault = availableVaults.find(vault => vault.id === transaction?.gatewayVaultId);
        if (!gatewayVault) throw new PaymentReconciliationRequired();
      }

      /* Persist routing decision as a PaymentAttempt for audit and reconciliation. */
      if (!transaction && gatewayVault) {
        const paymentAttempt = await prisma.paymentAttempt.create({
          data: {
            merchantId: store.merchantId,
            storeId: store.id,
            routeId: routeId || null,
            routeVersionId: routeVersionId || null,
            providerAccountId: providerAccountId || null,
            amount: amountMajor,
            currency: currencyUpper,
            feePolicyId: null,
            feeAmount: new Prisma.Decimal(0),
            netAmount: amountMajor,
            idempotencyKey: `xpay_direct_${merchantReference}`,
            status: 'pending'
          }
        });
      }

      if (!gatewayVault) {
        return res.status(400).json({
          success: false,
          error: {
            code:
              'GATEWAY_NOT_CONFIGURED',
            message:
              `Nenhum provedor para ${rawMethod}.`
          }
        });
      }

      if (
        !gatewayVault.provider
          .toLowerCase()
          .startsWith('stripe')
      ) {
        return res.status(400).json({
          success: false,
          error: {
            code:
              'PROVIDER_NOT_SUPPORTED',
            message:
              'Provedor não suportado para este método.'
          }
        });
      }

      const credentials =
        tryDecryptCredentials(
          gatewayVault.credentialsCipher
        );

      const stripeSecretKey =
        String(
          credentials?.secretKey ?? ''
        ).trim();

      if (!stripeSecretKey) {
        return res.status(500).json({
          success: false,
          error: {
            code:
              'STRIPE_NOT_CONFIGURED',
            message:
              'Credenciais Stripe não configuradas.'
          }
        });
      }

      const stripeMode =
        getStripeMode(
          stripeSecretKey
        );

      const apiKeyEnvironment =
        String(
          keyRecord.environment ??
            'test'
        )
          .trim()
          .toLowerCase();

      if (
        apiKeyEnvironment === 'test' &&
        stripeMode !== 'test'
      ) {
        return res.status(409).json({
          success: false,
          error: {
            code:
              'TEST_KEY_LIVE_GATEWAY_MISMATCH',
            message:
              'A API Key de teste não pode utilizar um Gateway Stripe Live.'
          }
        });
      }

      if (
        apiKeyEnvironment === 'live' &&
        stripeMode !== 'live'
      ) {
        return res.status(409).json({
          success: false,
          error: {
            code:
              'LIVE_KEY_TEST_GATEWAY_MISMATCH',
            message:
              'A API Key Live não pode utilizar um Gateway Stripe Test.'
          }
        });
      }
      if (apiKeyEnvironment !== 'test' && apiKeyEnvironment !== 'live') {
        return res.status(401).json({
          success: false,
          error: { code: 'ACCESS_DENIED', message: 'Acesso negado.' }
        });
      }

      /*
       * `payment_method_types` was REMOVED from PaymentIntent create
       * in recent Stripe API versions — the dashboard-configured
       * automatic payment methods replace it. Method-specific
       * payment_method_data blocks below still drive the chosen method.
       */
      const stripePayload: any = {
        amount: amountMinor,
        currency:
          currencyUpper.toLowerCase(),
        metadata: {
          merchant_reference:
            merchantReference,
          xpay_method: rawMethod
        }
      };

      const billing = {
        phone: phone || undefined,
        email:
          customer.email || undefined,
        name:
          customer.name || undefined
      };

      if (rawMethod === 'mb_way') {
        stripePayload.payment_method_data =
          {
            type: 'mb_way',
            billing_details: billing
          };

        stripePayload.confirm = true;

        stripePayload.return_url =
          String(
            metadata.return_url ??
              `${env.checkoutBaseUrl || 'http://localhost:3000'}/callback`
          );
      }

      if (
        rawMethod === 'multibanco'
      ) {
        stripePayload.payment_method_data =
          {
            type: 'multibanco',
            billing_details: billing
          };

        stripePayload.confirm = true;

        stripePayload.return_url =
          String(
            metadata.return_url ??
              `${env.checkoutBaseUrl || 'http://localhost:3000'}/callback`
          );
      }

      if (rawMethod === 'bizum') {
        stripePayload.payment_method_data =
          {
            type: 'bizum',
            billing_details: billing
          };

        stripePayload.confirm = true;

        stripePayload.return_url =
          String(
            metadata.return_url ??
              `${env.checkoutBaseUrl || 'http://localhost:3000'}/callback`
          );
      }

      const operationFingerprint = createHash('sha256').update(JSON.stringify(stripePayload)).digest('hex');
      const accountFingerprint = createHash('sha256').update(gatewayVault.credentialsCipher).digest('hex');

      if (!transaction) {
        try {
          transaction = await prisma.transaction.create({
            data: {
              ...scope,
              gatewayVaultId: gatewayVault.id,
              reference: merchantReference,
              amount: amountMajor,
              currency: currencyUpper,
              status: 'pending',
              method: rawMethod,
              gateway: gatewayVault.provider,
              rawRequest: { amount: amountMinor, currency: currencyUpper, payment_method_types: [rawMethod] },
              customerEmail: typeof customer.email === 'string' ? customer.email : null,
              metadata: { operationFingerprint, accountFingerprint }
            }
          });
        } catch (error) {
          if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
          transaction = await prisma.transaction.findUnique({ where: { reference: merchantReference } });
          if (!transaction) throw new PaymentReconciliationRequired();
          validateReference(transaction);
        }
      }

      const operation = jsonRecord(transaction.metadata);
      if (transaction.gatewayVaultId !== gatewayVault.id || transaction.status === 'succeeded'
        || (operation.operationFingerprint && operation.operationFingerprint !== operationFingerprint)) {
        throw new PaymentReconciliationRequired();
      }

      const stripeClient = createStripeClient(stripeSecretKey);
      let paymentIntent;
      if (transaction.providerId) {
        paymentIntent = await stripeClient.paymentIntents.retrieve(transaction.providerId);
      } else {
        if (operation.accountFingerprint !== accountFingerprint || isStripeRetryExpired(transaction.createdAt)) {
          throw new PaymentReconciliationRequired();
        }

        stripePayload.metadata.xpay_transaction_id = transaction.id;
        const idempotencyKey = `xpay_direct_${transaction.id}`;
        paymentIntent = await stripeClient.paymentIntents.create(stripePayload, { idempotencyKey });
      }

      if (paymentIntent.amount !== amountMinor || paymentIntent.currency.toUpperCase() !== currencyUpper
        || paymentIntent.metadata?.xpay_transaction_id !== transaction.id) {
        throw new PaymentReconciliationRequired();
      }

      const providerStatus =
        paymentIntent.status;

      const immediateDbStatus =
        providerStatus ===
          'requires_payment_method'
          ? 'failed'
          : providerStatus ===
              'canceled'
            ? 'canceled'
            : 'pending';

      const persisted = await prisma.transaction.updateMany({
        where: {
          id: transaction.id,
          status: { notIn: ['succeeded', 'processing', 'refunded', 'canceled'] },
          OR: [{ providerId: null }, { providerId: paymentIntent.id }]
        },
        data: { providerId: paymentIntent.id, status: immediateDbStatus, rawResponse: sanitizePaymentIntent(paymentIntent) }
      });
      if (!persisted.count) {
        const current = await prisma.transaction.findUnique({ where: { id: transaction.id }, select: { providerId: true } });
        if (current?.providerId !== paymentIntent.id) throw new PaymentReconciliationRequired();
      }

      let orchestratorAction:
        | Record<string, unknown>
        | null = null;

      if (
        providerStatus ===
        'requires_action'
      ) {
        const nextAction =
          paymentIntent.next_action as any;

        if (
          rawMethod ===
            'multibanco' &&
          nextAction
            ?.multibanco_display_details
        ) {
          orchestratorAction = {
            type:
              'multibanco_reference',
            entidade:
              nextAction
                .multibanco_display_details
                .entity,
            referencia:
              nextAction
                .multibanco_display_details
                .reference,
            montante: `${amountMajor.toFixed(isZeroDecimalCurrency(currencyUpper) ? 0 : 2)} ${currencyUpper}`
          };
        } else if (
          rawMethod === 'mb_way'
        ) {
          orchestratorAction = {
            type: 'bank_app',
            message:
              'Pedido MB WAY enviado. Confirme na aplicação.'
          };
        } else if (
          rawMethod === 'bizum'
        ) {
          orchestratorAction = {
            type: 'bank_app',
            message:
              'Pedido Bizum enviado. Confirme na aplicação do seu banco.'
          };

          const redirectUrl =
            nextAction
              ?.redirect_to_url
              ?.url;

          if (redirectUrl) {
            orchestratorAction.url =
              redirectUrl;
          }
        } else if (
          nextAction
            ?.redirect_to_url?.url
        ) {
          orchestratorAction = {
            type: 'redirect',
            url:
              nextAction
                .redirect_to_url.url
          };
        }
      }

      return res.status(200).json({
        success: true,
        transactionId:
          transaction.id,
        reference:
          merchantReference,
        providerId:
          paymentIntent.id,
        status:
          providerStatus,
        method: rawMethod,
        action:
          orchestratorAction
      });
    } catch (error: any) {
      if (error instanceof PaymentReconciliationRequired) {
        return res.status(409).json({
          success: false,
          error: { code: 'PAYMENT_RECONCILIATION_REQUIRED', message: error.message }
        });
      }

      const paymentIntent =
        error?.payment_intent ??
        error?.raw?.payment_intent ??
        null;

      if (
        transaction &&
        typeof paymentIntent?.id === 'string' &&
        paymentIntent.metadata?.xpay_transaction_id === transaction.id
      ) {
        try {
          await prisma.transaction.updateMany({
            where: {
              id: transaction.id,
              status: { notIn: ['succeeded', 'processing', 'refunded', 'canceled'] },
              OR: [{ providerId: null }, { providerId: paymentIntent.id }]
            },
            data: {
              status: 'failed',
              providerId:
                paymentIntent.id ??
                null,
              rawResponse:
                sanitizePaymentIntent(
                  paymentIntent
                )
            }
          });
        } catch (
          persistenceError
        ) {
          console.error(
            '[DIRECT_CHARGE_FAILURE_PERSIST_ERROR]',
            persistenceError
          );
        }

        return res.status(402).json({
          success: false,
          transactionId:
            transaction.id,
          reference:
            transaction.reference,
          providerId:
            paymentIntent.id ??
            null,
          status: 'failed',
          providerStatus:
            paymentIntent.status ??
            'requires_payment_method',
          method:
            transaction.method,
          error: {
            code:
              error?.code ??
              paymentIntent
                ?.last_payment_error
                ?.code ??
              'PAYMENT_FAILED',
            declineCode:
              error?.decline_code ??
              paymentIntent
                ?.last_payment_error
                ?.decline_code ??
              null,
            message:
              'O pagamento não foi autorizado.'
          }
        });
      }

      console.error(
        '[DIRECT_CHARGE_ERROR]',
        {
          type:
            error?.type ?? null,
          code:
            error?.code ?? null,
          message:
            error?.message ??
            'Unknown error'
        }
      );

      return res.status(500).json({
        success: false,
        ...(transaction ? { transactionId: transaction.id, reference: transaction.reference } : {}),
        error: {
          code:
            'PAYMENT_PROCESSING_ERROR',
          message:
            'Não foi possível processar o pagamento.'
        }
      });
    }
  };


export const getDirectTransactionStatus =
  async (
    req: Request,
    res: Response
  ) => {
    try {
      const authorization =
        req.headers.authorization;

      const apiKey =
        authorization?.startsWith('Bearer ')
          ? authorization
              .slice('Bearer '.length)
              .trim()
          : String(
              req.headers['x-api-key'] ?? ''
            ).trim();

      if (!apiKey) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'API_KEY_REQUIRED',
            message: 'API Key não fornecida.'
          }
        });
      }

      const keyRecord =
        await prisma.apiKey.findUnique({
          where: { keyHash: hashApiKey(apiKey) },
          include: { store: true }
        });

      if (
        !keyRecord ||
        keyRecord.store.status !== 'active'
      ) {
        return res.status(401).json({
          success: false,
          error: {
            code: 'ACCESS_DENIED',
            message: 'Acesso negado.'
          }
        });
      }

      const transactionId =
        Array.isArray(req.params.id)
          ? req.params.id[0]
          : String(req.params.id ?? '').trim();

      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(transactionId)) {
        return res.status(400).json({
          success: false,
          error: {
            code: 'INVALID_TRANSACTION_ID',
            message: 'Transação inválida.'
          }
        });
      }

      const transaction =
        await prisma.transaction.findFirst({
          where: {
            id: transactionId,
            storeId: keyRecord.store.id,
            merchantId: keyRecord.store.merchantId,
            checkoutSessionId: null,
            rawRequest: { not: Prisma.DbNull }
          },
          select: {
            id: true,
            reference: true,
            amount: true,
            currency: true,
            status: true,
            method: true,
            createdAt: true,
            gatewayVault: { select: { credentialsCipher: true } }
          }
        });

      const credential = transaction?.gatewayVault && tryDecryptCredentials(transaction.gatewayVault.credentialsCipher).secretKey;
      const environment = keyRecord.environment.trim().toLowerCase();
      if (!transaction || typeof credential !== 'string'
        || environment === 'unknown' || environment !== getStripeMode(credential.trim())) {
        return res.status(404).json({
          success: false,
          error: {
            code: 'TRANSACTION_NOT_FOUND',
            message: 'Transação não encontrada.'
          }
        });
      }

      return res.status(200).json({
        success: true,
        data: {
          transactionId: transaction.id,
          reference: transaction.reference,
          amount: Number(transaction.amount),
          currency: transaction.currency,
          status: transaction.status,
          method: transaction.method,
          storeCode: keyRecord.store.storeCode,
          createdAt: transaction.createdAt.toISOString()
        }
      });
    } catch (error) {
      console.error(
        '[DIRECT_TRANSACTION_STATUS_ERROR]',
        error
      );

      return res.status(500).json({
        success: false,
        error: {
          code: 'TRANSACTION_STATUS_ERROR',
          message: 'Não foi possível consultar a transação.'
        }
      });
    }
  };
