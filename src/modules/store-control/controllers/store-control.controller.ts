import crypto from 'crypto';
import { Response } from 'express';
import type { Prisma } from '@prisma/client';
import prisma from '../../../core/prisma';
import { AuthRequest } from '../../../middleware/auth.middleware';
import { findCheckoutVault, getCheckoutProvider, isCheckoutMethodSupported, isCheckoutProviderSupported } from '../../routing/services/checkout-routing.service';

const ALL_PAYMENT_METHODS: Array<{ id: string; label: string; category: string }> = [
  { id: 'card', label: 'Cartão (Visa / Mastercard / Amex)', category: 'cards' },
  { id: 'mb_way', label: 'MB WAY', category: 'instant' },
  { id: 'multibanco', label: 'Multibanco', category: 'bank' },
  { id: 'bizum', label: 'Bizum', category: 'instant' },
  { id: 'apple_pay', label: 'Apple Pay', category: 'wallet' },
  { id: 'google_pay', label: 'Google Pay', category: 'wallet' },
  { id: 'klarna', label: 'Klarna', category: 'bnpl' },
  { id: 'pix', label: 'PIX', category: 'instant' }
];

const getMerchantId = (req: AuthRequest): string | null =>
  req.merchantId || req.user?.id || null;

const buildStoreIntegration = (store: {
  id: string;
  storeCode: string;
  status: string;
  routingRules: unknown;
  processingMode?: string;
  observerConfig?: unknown;
}) => {
  const isActive = store.status === 'active';
  const processingMode = store.processingMode === 'OBSERVER' ? ('OBSERVER' as const) : ('ORCHESTRATED' as const);
  const observerCfg = store.observerConfig && typeof store.observerConfig === 'object' && !Array.isArray(store.observerConfig)
    ? (store.observerConfig as Record<string, unknown>)
    : {};
  return {
    runtimeGeneration: 'VNEXT' as const,
    processingMode,
    activationState: isActive ? ('ACTIVE' as const) : ('DRAFT' as const),
    effectiveFrom: null,
    legacyCompatibility: true,
    connection: {
      id: store.id,
      alias: 'stripe_platform',
      mode: 'live',
      status: isActive ? 'ACTIVE' : 'DRAFT',
      shadowMode: false,
      ledgerEnabled: true
    },
    provider: {
      type: 'STRIPE',
      accountRef: 'stripe_platform'
    },
    observer: {
      endpointId: observerCfg.endpointId ?? null,
      syncStatus: observerCfg.syncStatus ?? 'SYNCED',
      status: processingMode === 'OBSERVER' ? ('OBSERVER' as const) : ('ACTIVE' as const),
      config: observerCfg
    },
    webhookManagement: 'XPAY' as const
  };
};

const buildPaymentMethodsPayload = (store: {
  id: string;
  storeCode: string;
  name: string;
  routingRules: unknown;
}) => {
  const rules =
    store.routingRules && typeof store.routingRules === 'object' && !Array.isArray(store.routingRules)
      ? (store.routingRules as Record<string, unknown>)
      : {};

  const methods = ALL_PAYMENT_METHODS.map(m => {
    const enabled = typeof rules[m.id] === 'string' && String(rules[m.id]).trim().length > 0;
    return {
      id: m.id,
      label: m.label,
      category: m.category,
      status: enabled ? ('ACTIVE' as const) : ('DISABLED' as const),
      available: true,
      enabled,
      editable: true,
      preference: enabled ? 'on' : 'off',
      value: enabled ? 'on' : 'off',
      overridable: true,
      reason: null
    };
  });

  return {
    storeId: store.id,
    storeCode: store.storeCode,
    storeName: store.name,
    provider: 'stripe_platform',
    providerAccountRef: 'stripe_platform',
    configurationId: 'default',
    configurationName: 'XPay Stripe Live Orchestration',
    isDefault: true,
    livemode: true,
    source: 'XPAY_ROUTING_RULES',
    methods,
    refreshedAt: new Date().toISOString()
  };
};

export const listStoreControlStores = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const stores = await prisma.store.findMany({
    where: { merchantId },
    orderBy: { createdAt: 'asc' },
    select: { id: true, storeCode: true, name: true, domain: true, status: true, currency: true, routingRules: true, processingMode: true, observerConfig: true }
  });

  return res.json({
    success: true,
    data: stores.map(store => ({
      id: store.id,
      storeCode: store.storeCode,
      name: store.name,
      domain: store.domain,
      status: store.status,
      currency: store.currency,
      integration: buildStoreIntegration(store)
    }))
  });
};

export const getStoreIntegration = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const storeId = String(req.params.storeId ?? '');
  const store = await prisma.store.findFirst({
    where: { id: storeId, merchantId },
    select: { id: true, storeCode: true, status: true, routingRules: true, processingMode: true, observerConfig: true }
  });

  if (!store) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store não encontrada.' } });
  }

  return res.json({ success: true, data: buildStoreIntegration(store) });
};

export const previewCheckoutRouting = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const storeId = String(req.params.storeId ?? '');
  const method = typeof req.query.method === 'string' ? req.query.method.trim().toLowerCase() : '';
  const validStoreId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(storeId);
  if (!validStoreId || !/^[a-z][a-z0-9_]{0,31}$/.test(method)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_ROUTE_INPUT', message: 'Informe uma Store e um método válidos.' } });
  }

  const store = await prisma.store.findFirst({
    where: { id: storeId, merchantId },
    select: { id: true, merchantId: true, status: true, routingRules: true }
  });
  if (!store) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store não encontrada.' } });
  }

  const provider = getCheckoutProvider(store.routingRules, method);
  const supportedMethod = isCheckoutMethodSupported(method);
  const supportedProvider = provider && isCheckoutProviderSupported(provider);
  const match = store.status === 'active' && supportedMethod && supportedProvider ? await findCheckoutVault(store, provider) : null;
  const reason = store.status !== 'active'
    ? 'store_inactive'
    : !provider
      ? 'method_not_configured'
      : !supportedMethod
        ? 'method_not_supported'
        : !supportedProvider
          ? 'provider_not_supported'
          : match ? 'route_configured' : 'active_vault_missing';

  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    success: true,
    data: {
      method,
      configuredProvider: provider || null,
      selectedProvider: match?.vault.provider ?? null,
      source: match?.source ?? null,
      reason
    }
  });
};

export const listStorePaymentMethods = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const storeId = String(req.params.storeId ?? '');
  const store = await prisma.store.findFirst({
    where: { id: storeId, merchantId },
    select: { id: true, storeCode: true, name: true, routingRules: true }
  });

  if (!store) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store não encontrada.' } });
  }

  return res.json({ success: true, data: buildPaymentMethodsPayload(store) });
};

export const updateStorePaymentMethod = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const storeId = String(req.params.storeId ?? '');
  const methodId = String(req.params.methodId ?? '').trim().toLowerCase();
  const enabled = Boolean(req.body?.enabled);

  if (!ALL_PAYMENT_METHODS.some(m => m.id === methodId)) {
    return res.status(400).json({ success: false, error: { code: 'UNKNOWN_METHOD', message: `Método desconhecido: ${methodId}` } });
  }

  const store = await prisma.store.findFirst({
    where: { id: storeId, merchantId },
    select: { id: true, storeCode: true, name: true, routingRules: true }
  });

  if (!store) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store não encontrada.' } });
  }

  const rules: Record<string, unknown> =
    store.routingRules && typeof store.routingRules === 'object' && !Array.isArray(store.routingRules)
      ? { ...(store.routingRules as Record<string, unknown>) }
      : {};

  if (enabled) {
    rules[methodId] = 'stripe_platform';
  } else {
    delete rules[methodId];
  }

  const updated = await prisma.store.update({
    where: { id: store.id },
    data: { routingRules: rules as Prisma.InputJsonObject },
    select: { id: true, storeCode: true, name: true, routingRules: true }
  });

  return res.json({ success: true, data: buildPaymentMethodsPayload(updated) });
};

const formatWebhookV2 = (w: any) => ({
  id: w.id,
  storeId: w.storeId,
  storeCode: w.store?.storeCode ?? '',
  storeName: w.store?.name ?? '',
  deliveryMode: 'XPAY' as const,
  url: w.url,
  events: w.events ?? [],
  status: w.status === 'active' ? ('ACTIVE' as const) : w.status === 'paused' ? ('PAUSED' as const) : ('DISABLED' as const),
  remoteEndpointId: null,
  remoteSyncStatus: 'SYNCED',
  lastSyncError: null,
  lastDeliveryAt: w.lastDeliveryAt?.toISOString?.() ?? null,
  secretAvailable: Boolean(w.secret),
  createdAt: w.createdAt.toISOString(),
  updatedAt: w.createdAt.toISOString()
});

export const listWebhooksV2 = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const storeId = typeof req.query.storeId === 'string' ? req.query.storeId.trim() : '';
  const webhooks = await prisma.webhook.findMany({
    where: {
      store: { merchantId, ...(storeId ? { id: storeId } : {}) }
    },
    include: { store: { select: { id: true, storeCode: true, name: true } } },
    orderBy: { createdAt: 'desc' }
  });

  return res.json({ success: true, data: webhooks.map(formatWebhookV2) });
};

export const createWebhookV2 = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const storeId = String(req.body?.storeId ?? '').trim();
  const url = String(req.body?.url ?? '').trim();
  const events = Array.isArray(req.body?.events) && req.body.events.length > 0
    ? req.body.events.map((e: unknown) => String(e))
    : ['payment_intent.succeeded', 'payment_intent.payment_failed', 'payment_intent.processing', 'payment_intent.canceled'];

  const store = await prisma.store.findFirst({ where: { id: storeId, merchantId }, select: { id: true, storeCode: true, name: true } });
  if (!store) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store não encontrada.' } });
  }

  const secret = `whsec_${crypto.randomBytes(24).toString('hex')}`;
  const created = await prisma.webhook.create({
    data: { storeId: store.id, url, events, status: 'active', secret }
  });

  return res.status(201).json({
    success: true,
    data: {
      id: created.id,
      storeId: store.id,
      storeCode: store.storeCode,
      url: created.url,
      events: created.events,
      status: 'ACTIVE' as const,
      deliveryMode: 'XPAY' as const,
      remoteEndpointId: created.id,
      remoteSyncStatus: 'SYNCED' as const,
      signingSecret: secret
    }
  });
};

export const updateWebhookV2 = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const id = String(req.params.id ?? '');
  const existing = await prisma.webhook.findFirst({
    where: { id, store: { merchantId } },
    include: { store: { select: { id: true, storeCode: true, name: true } } }
  });
  if (!existing) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Webhook não encontrado.' } });
  }

  const data: Record<string, unknown> = {};
  if (typeof req.body?.url === 'string' && req.body.url.trim()) data.url = req.body.url.trim();
  if (Array.isArray(req.body?.events)) data.events = req.body.events.map((e: unknown) => String(e));
  if (typeof req.body?.status === 'string') {
    data.status = req.body.status.toUpperCase() === 'PAUSED' ? 'paused' : 'active';
  }

  const updated = await prisma.webhook.update({
    where: { id: existing.id },
    data,
    include: { store: { select: { id: true, storeCode: true, name: true } } }
  });

  return res.json({ success: true, data: formatWebhookV2(updated) });
};

export const revealWebhookV2Secret = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const id = String(req.params.id ?? '');
  const existing = await prisma.webhook.findFirst({
    where: { id, store: { merchantId } },
    select: { id: true, secret: true }
  });
  if (!existing) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Webhook não encontrado.' } });
  }

  return res.json({ success: true, data: { id: existing.id, signingSecret: existing.secret ?? '' } });
};

export const deleteWebhookV2 = async (req: AuthRequest, res: Response) => {
  const merchantId = getMerchantId(req);
  if (!merchantId) {
    return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Não autenticado.' } });
  }

  const id = String(req.params.id ?? '');
  const deleted = await prisma.webhook.deleteMany({
    where: { id, store: { merchantId } }
  });
  if (deleted.count === 0) {
    return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Webhook não encontrado.' } });
  }

  return res.json({ success: true, data: { ok: true } });
};
