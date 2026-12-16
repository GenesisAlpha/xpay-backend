import { Request, Response } from 'express';
import crypto from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import { Prisma, type CheckoutSession } from '@prisma/client';
import prisma from '../../../core/prisma';
import { executePayment, PaymentReconciliationRequired } from '../../payments/services/payment.service';
import { env } from '../../../core/env';
import { resolveApiKey } from '../../../core/utils/api-key';
import {
  displayCheckoutAmount,
  parseCheckoutAmount,
  readCheckoutAmountMinor,
  storeCheckoutAmount
} from '../services/checkout-amount';

const PAYMENT_LABELS: Record<string, string> = {
  card: 'Cartão',
  mb_way: 'MB WAY',
  multibanco: 'Multibanco',
  bizum: 'Bizum',
  pix: 'PIX',
  apple_pay: 'Apple Pay',
  google_pay: 'Google Pay',
  bancontact: 'Bancontact',
  blik: 'BLIK',
  ideal: 'iDEAL',
  eps: 'EPS',
  klarna: 'Klarna',
  amazon_pay: 'Amazon Pay'
};

const extractEnabledPaymentMethods = (routingRules: unknown) => {
  const rules =
    routingRules && typeof routingRules === 'object' && !Array.isArray(routingRules)
      ? (routingRules as Record<string, unknown>)
      : {};

  return Object.keys(PAYMENT_LABELS)
    .filter(code => typeof rules[code] === 'string' && String(rules[code]).trim().length > 0)
    .map(code => ({
      code,
      label: PAYMENT_LABELS[code],
      provider: String(rules[code]).trim()
    }));
};

export const createSession = async (req: Request, res: Response) => {
  try {
    const { amount, currency = 'EUR', reference, customerEmail, metadata } = req.body ?? {};

    const keyRecord = await resolveApiKey(req);

    if (!keyRecord) {
      return res.status(401).json({
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'Acesso negado.' }
      });
    }

    if (keyRecord.store.status !== 'active') {
      return res.status(403).json({
        success: false,
        error: { code: 'STORE_INACTIVE', message: 'A loja não está ativa para aceitar pagamentos.' }
      });
    }

    if (!keyRecord.scopes.some(scope => ['payments_write', 'payments:write'].includes(scope))) {
      return res.status(403).json({ success: false, error: { code: 'INSUFFICIENT_SCOPE', message: 'Permissão de pagamento obrigatória.' } });
    }
    const apiEnvironment = keyRecord.environment;
    if (!['test', 'live'].includes(apiEnvironment)) {
      return res.status(403).json({ success: false, error: { code: 'INVALID_KEY_ENVIRONMENT', message: 'Ambiente inválido.' } });
    }

    const amountMinor = parseCheckoutAmount(amount);
    if (amountMinor === null) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_AMOUNT', message: 'O montante deve ser um inteiro seguro na menor unidade da moeda (>= 50).' }
      });
    }

    const normalizedCurrency = String(currency ?? 'EUR').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_CURRENCY', message: 'Moeda inválida (ISO 4217 de 3 letras).' }
      });
    }

    const storeMeta = await prisma.store.findUnique({
      where: { id: keyRecord.store.id },
      select: { status: true, routingRules: true }
    });
    if (storeMeta?.status !== 'active') {
      return res.status(403).json({
        success: false,
        error: { code: 'STORE_INACTIVE', message: 'A loja não está ativa para aceitar pagamentos.' }
      });
    }
    const enabledPaymentMethods = extractEnabledPaymentMethods(storeMeta.routingRules);

    const idempotencyKey = String(req.headers['idempotency-key'] ?? '').trim();
    if (idempotencyKey.length > 255) {
      return res.status(400).json({ success: false, error: { code: 'INVALID_IDEMPOTENCY_KEY', message: 'Limite de 255 caracteres.' } });
    }
    const idempotencyHash = idempotencyKey ? crypto.createHash('sha256').update(idempotencyKey).digest('hex') : null;
    const sessionId = crypto.randomUUID();
    const storeId = keyRecord.store.id;
    const resolvedReference = String(reference ?? '').trim() || (idempotencyHash ? `IDEM-${idempotencyHash}` : `CHK-${sessionId}`);
    const normalizedCustomerEmail = typeof customerEmail === 'string' ? customerEmail.trim() || null : null;
    const sessionMetadata = metadata && typeof metadata === 'object' ? metadata : {};
    const conflict = () => res.status(409).json({
      success: false,
      error: { code: 'CHECKOUT_SESSION_CONFLICT', message: 'A chave ou referência já pertence a outra solicitação.' }
    });

    // A pre-migration session did not record the API environment or the original key.
    // Do not bind it by guessing, or create another live checkout during rollout.
    if (idempotencyHash) {
      const legacy = await prisma.checkoutSession.findFirst({
        where: {
          storeId, apiEnvironment: null, paymentLinkId: null,
          reference: String(reference ?? '').trim() || `IDEM-${idempotencyKey}`,
          status: { in: ['pending', 'processing'] }, expiresAt: { gt: new Date() }
        },
        select: { id: true }
      });
      if (legacy) return conflict();
    }

    const checkoutBaseUrl = env.checkoutBaseUrl.replace(/\/+$/, '');
    let session: CheckoutSession;
    let reused = false;
    try {
      session = await prisma.checkoutSession.create({
        data: {
          id: sessionId, merchantId: keyRecord.store.merchantId, storeId, apiEnvironment, idempotencyHash,
          amount: storeCheckoutAmount(amountMinor), checkoutUrl: `${checkoutBaseUrl}/pay/${sessionId}`,
          currency: normalizedCurrency, reference: resolvedReference,
          customerEmail: normalizedCustomerEmail, metadata: sessionMetadata,
          status: 'pending', expiresAt: new Date(Date.now() + 30 * 60 * 1000)
        }
      });
    } catch (error) {
      if (!idempotencyHash || !(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const existing = await prisma.checkoutSession.findUnique({
        where: { storeId_apiEnvironment_idempotencyHash: { storeId, apiEnvironment, idempotencyHash } }
      });
      if (!existing) throw error;
      if (existing.merchantId !== keyRecord.store.merchantId || existing.reference !== resolvedReference ||
          readCheckoutAmountMinor(existing.amount) !== amountMinor || existing.currency !== normalizedCurrency ||
          existing.customerEmail !== normalizedCustomerEmail || !isDeepStrictEqual(existing.metadata, sessionMetadata)) return conflict();
      session = existing;
      reused = true;
    }

    return res.status(reused ? 200 : 201).json({
      success: true,
      ...(reused && { idempotent: true }),
      data: {
        sessionId: session.id, checkoutUrl: session.checkoutUrl, storeCode: keyRecord.store.storeCode,
        reference: session.reference, expiresAt: session.expiresAt.toISOString(), paymentMethods: enabledPaymentMethods
      }
    });
  } catch (error) {
    console.error('[CHECKOUT_CREATE_SESSION_ERROR]', error instanceof Error ? error.name : 'unknown');
    return res.status(500).json({ success: false, message: 'Erro interno.' });
  }
};

export const loadSession = async (req: Request, res: Response) => {
  try {
    const sessionId = String(req.params.sessionId ?? '');
    const session = await prisma.checkoutSession.findUnique({
      where: { id: sessionId },
      include: { store: true }
    });

    if (!session) {
      return res.status(404).json({ success: false, message: 'Sessão não encontrada.' });
    }

    const store = session.store;
    const routingRules = (store?.routingRules as Record<string, unknown>) || {};
    const paymentMethods = store?.status === 'active' ? extractEnabledPaymentMethods(routingRules) : [];

    const config =
      routingRules._config && typeof routingRules._config === 'object'
        ? (routingRules._config as Record<string, unknown>)
        : {};

    const isExpired = session.status !== 'succeeded' && session.expiresAt.getTime() <= Date.now();
    const effectiveStatus = isExpired ? 'expired' : session.status;

    return res.status(200).json({
      success: true,
      data: {
        sessionId: session.id,
        storeId: session.storeId,
        storeCode: store?.storeCode || null,
        storeName: store?.name || 'Store',
        amount: displayCheckoutAmount(session.amount, session.currency),
        currency: session.currency,
        reference: session.reference,
        status: effectiveStatus,
        customerEmail: session.customerEmail ?? null,
        metadata: session.metadata ?? {},
        expiresAt: session.expiresAt?.toISOString?.() ?? session.expiresAt,
        checkoutUrl: session.checkoutUrl ?? null,
        returnUrl: typeof config.successUrl === 'string' ? config.successUrl : null,
        primaryColor: typeof config.primaryColor === 'string' ? config.primaryColor : null,
        logoUrl: store?.logoUrl || null,
        theme: store?.theme || 'light',
        paymentMethods
      }
    });
  } catch {
    return res.status(500).json({ success: false, message: 'Erro interno.' });
  }
};

export const initiatePayment = async (req: Request, res: Response) => {
  try {
    const { sessionId, paymentMethod, customer } = req.body ?? {};
    const normalizedMethod = String(paymentMethod ?? '').trim().toLowerCase();

    if (!sessionId || !normalizedMethod) {
      return res.status(400).json({
        success: false,
        error: { code: 'BAD_REQUEST', message: 'Dados incompletos.' }
      });
    }

    const session = await prisma.checkoutSession.findUnique({
      where: { id: String(sessionId) },
      include: { store: true }
    });

    if (!session) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Sessão inválida.' }
      });
    }

    if (session.expiresAt.getTime() <= Date.now()) {
      if (session.status !== 'succeeded') {
        await prisma.checkoutSession.updateMany({
          where: { id: session.id, status: { in: ['pending', 'failed'] } },
          data: { status: 'expired' }
        });
      }
      return res.status(410).json({
        success: false,
        error: { code: 'SESSION_EXPIRED', message: 'Sessão expirada.' }
      });
    }

    if (session.status === 'succeeded') {
      return res.status(409).json({
        success: false,
        error: { code: 'ALREADY_PAID', message: 'Esta sessão já foi paga.' }
      });
    }

    if (session.store?.status !== 'active') {
      return res.status(403).json({
        success: false,
        error: { code: 'STORE_INACTIVE', message: 'A loja não está ativa para aceitar pagamentos.' }
      });
    }

    const enabledMethods = extractEnabledPaymentMethods(session.store?.routingRules);
    if (!enabledMethods.some(m => m.code === normalizedMethod)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'METHOD_NOT_ENABLED',
          message: `Método de pagamento "${normalizedMethod}" não está ativo nesta loja.`
        }
      });
    }

    const amountMinor = readCheckoutAmountMinor(session.amount);

    if (parseCheckoutAmount(amountMinor) === null) {
      return res.status(409).json({
        success: false,
        error: { code: 'CHECKOUT_AMOUNT_UNSUPPORTED', message: 'O montante desta sessão é inválido.' }
      });
    }

    const result = await executePayment({
      amount: amountMinor,
      currency: session.currency,
      paymentMethod: normalizedMethod,
      storeId: session.storeId,
      checkoutSessionId: session.id,
      metadata: {
        ...(session.metadata as object),
        customerEmail: session.customerEmail,
        ...(customer && typeof customer === 'object' ? customer : {})
      },
      merchantReference: session.reference || `CHK-${session.id}`
    });

    if (session.status === 'pending') {
      await prisma.checkoutSession.updateMany({
        where: { id: session.id, status: 'pending' },
        data: { status: 'processing' }
      });
    }

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error: any) {
    if (error instanceof PaymentReconciliationRequired) {
      return res.status(409).json({
        success: false,
        error: {
          code: 'PAYMENT_RECONCILIATION_REQUIRED',
          message: 'O pagamento anterior precisa ser reconciliado.'
        }
      });
    }
    console.error('[CHECKOUT_INITIATE_ERROR]', error);
    return res.status(400).json({
      success: false,
      message: error.message || 'Erro ao iniciar pagamento.'
    });
  }
};
