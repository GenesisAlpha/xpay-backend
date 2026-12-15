import { Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { z } from 'zod';
import prisma from '../../core/prisma';
import { logger } from '../../core/utils/logger';
import { currencyMinorUnitFactor } from '../../core/utils/currency-units';

export const observerBindingSchema = z.strictObject({
  id: z.string().trim().min(1).max(80),
  provider: z.literal('stripe'),
  signerScope: z.enum(['platform', 'vault']),
  vaultId: z.string().uuid().optional(),
  livemode: z.boolean(),
  campaignSlug: z.string().trim().min(1).max(120).optional(),
  urlOrigins: z.array(z.string().url()).max(20).default([]),
  metadataMatch: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean().default(true),
  authorizedBy: z.string().trim().max(120).optional(),
  authorizedAt: z.string().trim().max(80).optional()
});

export const observerBindingsListSchema = z.array(observerBindingSchema).max(50);

export type ObserverCampaignBinding = z.infer<typeof observerBindingSchema>;

export interface VerifiedWebhookSigner {
  platform: boolean;
  vaultIds: Set<string>;
}

export interface StripePaymentContext {
  sessionId: string | null;
  sessionUrls: string[];
  sessionMetadata: Record<string, string>;
  customerEmail: string | null;
  customerName: string | null;
  chargeId: string | null;
  externalFeeMajor: number | null;
  externalNetMajor: number | null;
  settlementCurrency: string | null;
  availableOn: string | null;
  availabilityStatus: 'available' | 'pending' | 'unknown';
}

export interface ObserverResolutionResult {
  matched: boolean;
  store?: {
    id: string;
    merchantId: string;
    storeCode: string;
    processingMode: string;
  };
  binding?: ObserverCampaignBinding;
  matchedBy?: string;
  matchedOrigin?: string | null;
  context: StripePaymentContext;
  inboxId: string | null;
  transactionId?: string | null;
  observationId?: string | null;
  reconciliationCaseId?: string | null;
}

function getLiveStripeClient(): Stripe | null {
  const key = (process.env.STRIPE_SECRET_KEY ?? '').trim();
  if (!key) return null;
  return new Stripe(key, {
    apiVersion: '2026-06-24.dahlia' as Stripe.LatestApiVersion
  });
}

function safeOrigin(url?: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return null;
  }
}

function parseStoreBindings(observerConfig: unknown): ObserverCampaignBinding[] {
  if (!observerConfig || typeof observerConfig !== 'object') return [];
  const raw = (observerConfig as Record<string, unknown>).observerBindings;
  if (!Array.isArray(raw)) return [];
  const parsed = observerBindingsListSchema.safeParse(raw);
  return parsed.success ? parsed.data : [];
}

export async function ensureStripeProviderAccount(livemode: boolean): Promise<string> {
  const alias = livemode ? 'stripe_platform_live' : 'stripe_platform_test';
  const existing = await prisma.providerAccount.findUnique({
    where: { alias },
    select: { id: true }
  });
  if (existing) return existing.id;

  const created = await prisma.providerAccount.create({
    data: {
      alias,
      provider: 'stripe',
      legal_owner: 'XPAY Platform',
      geography: 'EU',
      environment: livemode ? 'live' : 'test',
      credential_ref: 'env:STRIPE_SECRET_KEY',
      status: 'active'
    },
    select: { id: true }
  });
  return created.id;
}

export async function recordProviderInboxEvent(params: {
  providerAccountId: string;
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  processingStatus?: string;
  processed?: boolean;
}) {
  const dedupeKey = `stripe:${params.eventId}`;
  return prisma.providerEventInbox.upsert({
    where: { dedupeKey },
    create: {
      providerAccountId: params.providerAccountId,
      eventId: params.eventId,
      eventType: params.eventType,
      payload: params.payload as Prisma.InputJsonValue,
      processingStatus: params.processingStatus ?? 'pending',
      processed: params.processed ?? false,
      dedupeKey
    },
    update: {
      processingStatus: params.processingStatus ?? undefined,
      processed: params.processed ?? undefined
    },
    select: { id: true, processingStatus: true, processed: true }
  });
}

export async function fetchStripePaymentContext(
  paymentIntent: any,
  stripeClient?: Stripe | null
): Promise<StripePaymentContext> {
  const baseContext: StripePaymentContext = {
    sessionId: null,
    sessionUrls: [],
    sessionMetadata: {},
    customerEmail: paymentIntent?.receipt_email ?? paymentIntent?.metadata?.customer_email ?? null,
    customerName: paymentIntent?.metadata?.customer_name ?? null,
    chargeId:
      typeof paymentIntent?.latest_charge === 'string'
        ? paymentIntent.latest_charge
        : paymentIntent?.latest_charge?.id ?? null,
    externalFeeMajor: null,
    externalNetMajor: null,
    settlementCurrency: null,
    availableOn: null,
    availabilityStatus: 'unknown'
  };

  const client = stripeClient === undefined ? getLiveStripeClient() : stripeClient;
  if (!client || !paymentIntent?.id) return baseContext;

  try {
    const sessions = await client.checkout.sessions.list({
      payment_intent: paymentIntent.id,
      limit: 1
    });
    const session = sessions.data?.[0];
    if (session) {
      baseContext.sessionId = session.id;
      const urls = [session.success_url, session.cancel_url, session.url].filter(
        (u): u is string => typeof u === 'string' && u.length > 0
      );
      baseContext.sessionUrls = urls;
      if (session.metadata && typeof session.metadata === 'object') {
        baseContext.sessionMetadata = { ...(session.metadata as Record<string, string>) };
      }
      baseContext.customerEmail =
        session.customer_details?.email ?? session.customer_email ?? baseContext.customerEmail;
      baseContext.customerName = session.customer_details?.name ?? baseContext.customerName;
    }
  } catch (err) {
    logger.warn('stripe_observer_session_lookup_failed', {
      paymentIntentId: paymentIntent.id,
      error: err instanceof Error ? err.message : String(err)
    });
  }

  if (baseContext.chargeId) {
    try {
      const charge = await client.charges.retrieve(baseContext.chargeId, {
        expand: ['balance_transaction']
      });
      if (charge.billing_details?.email && !baseContext.customerEmail) {
        baseContext.customerEmail = charge.billing_details.email;
      }
      if (charge.billing_details?.name && !baseContext.customerName) {
        baseContext.customerName = charge.billing_details.name;
      }
      const bt = charge.balance_transaction;
      if (bt && typeof bt === 'object' && 'net' in bt) {
        const settleCur = String(bt.currency || paymentIntent.currency || 'eur').toUpperCase();
        const factor = currencyMinorUnitFactor(settleCur);
        baseContext.settlementCurrency = settleCur;
        baseContext.externalFeeMajor = Number((bt.fee / factor).toFixed(2));
        baseContext.externalNetMajor = Number((bt.net / factor).toFixed(2));
        if (typeof bt.available_on === 'number') {
          const availDate = new Date(bt.available_on * 1000);
          baseContext.availableOn = availDate.toISOString();
          baseContext.availabilityStatus = availDate.getTime() <= Date.now() ? 'available' : 'pending';
        }
      }
    } catch (err) {
      logger.warn('stripe_observer_charge_lookup_failed', {
        paymentIntentId: paymentIntent.id,
        chargeId: baseContext.chargeId,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  return baseContext;
}

export function matchBinding(
  binding: ObserverCampaignBinding,
  livemode: boolean,
  signer: VerifiedWebhookSigner,
  paymentIntent: any,
  context: StripePaymentContext
): { matched: boolean; matchedBy?: string; matchedOrigin?: string | null } {
  if (!binding.enabled) return { matched: false };
  if (binding.livemode !== livemode) return { matched: false };

  const signerAuthorized =
    binding.signerScope === 'platform'
      ? signer.platform || signer.vaultIds.size > 0
      : Boolean(binding.vaultId && signer.vaultIds.has(binding.vaultId));

  if (!signerAuthorized) return { matched: false };

  const allowedOrigins = new Set(
    binding.urlOrigins.map(u => safeOrigin(u)).filter((u): u is string => Boolean(u))
  );

  // 1. Exact URL origin match on linked Checkout Session URLs
  if (allowedOrigins.size > 0) {
    for (const url of context.sessionUrls) {
      const origin = safeOrigin(url);
      if (origin && allowedOrigins.has(origin)) {
        return { matched: true, matchedBy: 'checkout_session_origin', matchedOrigin: origin };
      }
    }
  }

  // 2. Metadata exact match (PaymentIntent or Checkout Session metadata)
  const combinedMeta: Record<string, string> = {
    ...(paymentIntent?.metadata ?? {}),
    ...(context.sessionMetadata ?? {})
  };
  if (binding.metadataMatch && Object.keys(binding.metadataMatch).length > 0) {
    const allMatch = Object.entries(binding.metadataMatch).every(
      ([k, v]) => String(combinedMeta[k] ?? '').toLowerCase() === v.toLowerCase()
    );
    if (allMatch) {
      return { matched: true, matchedBy: 'metadata_match', matchedOrigin: null };
    }
  }

  // 3. Campaign slug match in metadata, checkout URLs, or description
  if (binding.campaignSlug) {
    const needle = binding.campaignSlug.toLowerCase();
    const metaValues = Object.values(combinedMeta).map(v => String(v).toLowerCase());
    if (metaValues.includes(needle)) {
      return { matched: true, matchedBy: 'campaign_metadata', matchedOrigin: null };
    }
    const desc = String(paymentIntent?.description ?? '').toLowerCase();
    if (desc.includes(needle)) {
      return { matched: true, matchedBy: 'payment_description', matchedOrigin: null };
    }
    for (const url of context.sessionUrls) {
      if (url.toLowerCase().includes(needle)) {
        return { matched: true, matchedBy: 'checkout_url_slug', matchedOrigin: safeOrigin(url) };
      }
    }
  }

  return { matched: false };
}

export async function handleUntaggedStripeObserverEvent(params: {
  eventId: string;
  eventType: string;
  livemode: boolean;
  paymentIntent: any;
  signer: VerifiedWebhookSigner;
  stripeClient?: Stripe | null;
}): Promise<ObserverResolutionResult> {
  const { eventId, eventType, livemode, paymentIntent, signer, stripeClient } = params;
  const providerAccountId = await ensureStripeProviderAccount(livemode);

  const context = await fetchStripePaymentContext(paymentIntent, stripeClient);

  const inbox = await recordProviderInboxEvent({
    providerAccountId,
    eventId,
    eventType,
    payload: {
      paymentIntentId: paymentIntent?.id ?? null,
      amount: paymentIntent?.amount ?? null,
      currency: paymentIntent?.currency ?? null,
      status: paymentIntent?.status ?? null,
      livemode,
      chargeId: context.chargeId,
      sessionId: context.sessionId,
      sessionOrigins: context.sessionUrls.map(u => safeOrigin(u)).filter(Boolean)
    },
    processingStatus: 'pending',
    processed: false
  });

  const observerStores = await prisma.store.findMany({
    where: { processingMode: 'OBSERVER', status: 'active' },
    select: {
      id: true,
      merchantId: true,
      storeCode: true,
      processingMode: true,
      observerConfig: true
    }
  });

  for (const store of observerStores) {
    const bindings = parseStoreBindings(store.observerConfig);
    for (const binding of bindings) {
      const m = matchBinding(binding, livemode, signer, paymentIntent, context);
      if (!m.matched) continue;

      const currency = String(paymentIntent?.currency ?? 'eur').toUpperCase();
      const factor = currencyMinorUnitFactor(currency);
      const amountMajor = Number(((paymentIntent?.amount ?? 0) / factor).toFixed(2));
      const txStatus =
        eventType === 'payment_intent.succeeded' || paymentIntent?.status === 'succeeded'
          ? 'succeeded'
          : eventType === 'payment_intent.payment_failed'
            ? 'failed'
            : eventType === 'payment_intent.canceled'
              ? 'canceled'
              : 'pending';

      const externalFee = context.externalFeeMajor ?? 0;
      const externalNet = context.externalNetMajor ?? amountMajor;

      const observerMetadata = {
        observer: true,
        observerStoreCode: store.storeCode,
        source: 'stripe_observer_binding',
        bindingId: binding.id,
        matchedBy: m.matchedBy,
        matchedOrigin: m.matchedOrigin ?? null,
        campaignSlug: binding.campaignSlug ?? null,
        livemode,
        externalEventId: eventId,
        externalChargeId: context.chargeId,
        externalSessionId: context.sessionId,
        externalFee,
        externalNet,
        settlementCurrency: context.settlementCurrency ?? currency,
        availableOn: context.availableOn,
        availabilityStatus: context.availabilityStatus
      };

      // Idempotent Observation record
      let observation = await prisma.observation.findFirst({
        where: { storeId: store.id, externalReference: paymentIntent.id },
        select: { id: true }
      });
      if (!observation) {
        observation = await prisma.observation.create({
          data: {
            storeId: store.id,
            providerAccountId,
            externalReference: paymentIntent.id,
            eventType,
            amount: new Prisma.Decimal(amountMajor),
            currency,
            metadata: observerMetadata as Prisma.InputJsonValue,
            ownershipProven: true,
            provenance: 'stripe_observer_binding'
          },
          select: { id: true }
        });
      }

      // Idempotent Transaction record (strictly observer=true, never credits Orchestrator wallet)
      let transaction = await prisma.transaction.findFirst({
        where: { providerId: paymentIntent.id },
        select: { id: true }
      });

      const createdAtDate =
        typeof paymentIntent?.created === 'number'
          ? new Date(paymentIntent.created * 1000)
          : new Date();

      if (!transaction) {
        transaction = await prisma.transaction.create({
          data: {
            merchantId: store.merchantId,
            storeId: store.id,
            reference: `obs_${paymentIntent.id}`,
            customerEmail: context.customerEmail,
            customer: context.customerName,
            amount: new Prisma.Decimal(amountMajor),
            fee: new Prisma.Decimal(externalFee),
            currency,
            status: txStatus,
            method: 'card',
            gateway: 'stripe',
            providerId: paymentIntent.id,
            metadata: observerMetadata as Prisma.InputJsonValue,
            rawRequest: {
              paymentIntentId: paymentIntent.id,
              sessionId: context.sessionId,
              source: 'stripe_observer_binding'
            },
            rawResponse: {
              id: paymentIntent.id,
              chargeId: context.chargeId,
              eventId,
              livemode,
              externalFee,
              externalNet,
              availableOn: context.availableOn,
              availabilityStatus: context.availabilityStatus
            },
            createdAt: createdAtDate
          },
          select: { id: true }
        });
      }

      await prisma.providerEventInbox.update({
        where: { id: inbox.id },
        data: { processingStatus: 'processed', processed: true }
      });

      logger.info('stripe_observer_binding_matched', {
        storeCode: store.storeCode,
        bindingId: binding.id,
        matchedBy: m.matchedBy,
        paymentIntentId: paymentIntent.id,
        transactionId: transaction.id,
        observationId: observation.id
      });

      return {
        matched: true,
        store: {
          id: store.id,
          merchantId: store.merchantId,
          storeCode: store.storeCode,
          processingMode: store.processingMode
        },
        binding,
        matchedBy: m.matchedBy,
        matchedOrigin: m.matchedOrigin,
        context,
        inboxId: inbox.id,
        transactionId: transaction.id,
        observationId: observation.id
      };
    }
  }

  // Unmatched event: NEVER silently drop and NEVER blindly attribute to LBusiness!
  await prisma.providerEventInbox.update({
    where: { id: inbox.id },
    data: { processingStatus: 'reconciliation', processed: false }
  });

  const existingCase = await prisma.reconciliationCase.findFirst({
    where: { eventInboxId: inbox.id },
    select: { id: true }
  });
  let reconciliationCaseId = existingCase?.id ?? null;
  if (!reconciliationCaseId) {
    const currency = String(paymentIntent?.currency ?? 'eur').toUpperCase();
    const factor = currencyMinorUnitFactor(currency);
    const amountMajor = Number(((paymentIntent?.amount ?? 0) / factor).toFixed(2));
    const rc = await prisma.reconciliationCase.create({
      data: {
        providerAccountId,
        eventInboxId: inbox.id,
        caseType: 'unmatched',
        amount: new Prisma.Decimal(amountMajor),
        currency,
        status: 'open'
      },
      select: { id: true }
    });
    reconciliationCaseId = rc.id;
  }

  logger.warn('stripe_webhook_unmatched_persisted_for_reconciliation', {
    eventId,
    paymentIntentId: paymentIntent?.id ?? null,
    inboxId: inbox.id,
    reconciliationCaseId
  });

  return {
    matched: false,
    context,
    inboxId: inbox.id,
    reconciliationCaseId
  };
}

export async function reconcileStripeObserverPayments(options: {
  paymentIntentIds?: string[];
  lookbackHours?: number;
  stripeClient?: Stripe | null;
} = {}) {
  const client = options.stripeClient === undefined ? getLiveStripeClient() : options.stripeClient;
  if (!client) {
    return {
      ok: false,
      reason: 'STRIPE_SECRET_KEY_NOT_CONFIGURED',
      scanned: 0,
      recorded: 0,
      alreadyPresent: 0,
      unmatched: 0,
      results: [] as Array<Record<string, unknown>>
    };
  }

  const intents: Stripe.PaymentIntent[] = [];
  if (options.paymentIntentIds && options.paymentIntentIds.length > 0) {
    for (const piId of options.paymentIntentIds) {
      const pi = await client.paymentIntents.retrieve(piId);
      intents.push(pi);
    }
  } else {
    const lookbackHours = Math.min(Math.max(options.lookbackHours ?? 24, 1), 168);
    const since = Math.floor((Date.now() - lookbackHours * 3600 * 1000) / 1000);
    const list = await client.paymentIntents.list({
      created: { gte: since },
      limit: 100
    });
    for (const pi of list.data) {
      if (pi.status === 'succeeded') intents.push(pi);
    }
  }

  let recorded = 0;
  let alreadyPresent = 0;
  let unmatched = 0;
  const results: Array<Record<string, unknown>> = [];

  for (const pi of intents) {
    if (pi.status !== 'succeeded') continue;

    // Skip XPAY orchestrated payments
    if (pi.metadata?.xpay_transaction_id) continue;

    const existingTx = await prisma.transaction.findFirst({
      where: { providerId: pi.id },
      select: { id: true, storeId: true }
    });
    if (existingTx) {
      alreadyPresent++;
      results.push({ paymentIntentId: pi.id, status: 'already_present', transactionId: existingTx.id });
      continue;
    }

    const res = await handleUntaggedStripeObserverEvent({
      eventId: `reconcile_${pi.id}`,
      eventType: 'payment_intent.succeeded',
      livemode: Boolean(pi.livemode),
      paymentIntent: pi,
      signer: { platform: true, vaultIds: new Set<string>() },
      stripeClient: client
    });

    if (res.matched) {
      recorded++;
      results.push({
        paymentIntentId: pi.id,
        status: 'recorded',
        storeCode: res.store?.storeCode,
        transactionId: res.transactionId,
        observationId: res.observationId,
        externalNetMajor: res.context.externalNetMajor,
        availableOn: res.context.availableOn
      });
    } else {
      unmatched++;
      results.push({
        paymentIntentId: pi.id,
        status: 'unmatched',
        inboxId: res.inboxId,
        reconciliationCaseId: res.reconciliationCaseId
      });
    }
  }

  return {
    ok: true,
    scanned: intents.length,
    recorded,
    alreadyPresent,
    unmatched,
    results
  };
}

export async function getMerchantObserverAnalyticalSummary(merchantId: string) {
  const observerStores = await prisma.store.findMany({
    where: { merchantId, processingMode: 'OBSERVER', status: 'active' },
    select: { id: true, storeCode: true, name: true }
  });

  if (observerStores.length === 0) {
    return { stores: [], byCurrency: [], recentTransactions: [] };
  }

  const storeIds = observerStores.map(s => s.id);
  const txs = await prisma.transaction.findMany({
    where: { merchantId, storeId: { in: storeIds }, status: 'succeeded' },
    orderBy: { createdAt: 'desc' },
    take: 200,
    select: {
      id: true,
      storeId: true,
      providerId: true,
      reference: true,
      amount: true,
      fee: true,
      currency: true,
      status: true,
      customerEmail: true,
      metadata: true,
      createdAt: true
    }
  });

  const totals = new Map<
    string,
    {
      currency: string;
      grossVolume: number;
      externalFees: number;
      externalNetVolume: number;
      availableExternally: number;
      pendingExternally: number;
      count: number;
    }
  >();

  const now = Date.now();
  for (const tx of txs) {
    const cur = tx.currency.toUpperCase();
    const meta = (tx.metadata && typeof tx.metadata === 'object' ? tx.metadata : {}) as Record<string, unknown>;
    const gross = Number(tx.amount);
    const extFee = typeof meta.externalFee === 'number' ? meta.externalFee : Number(tx.fee ?? 0);
    const extNet = typeof meta.externalNet === 'number' ? meta.externalNet : Number((gross - extFee).toFixed(2));
    const availIso = typeof meta.availableOn === 'string' ? meta.availableOn : null;
    const isAvail = availIso ? new Date(availIso).getTime() <= now : false;

    const bucket = totals.get(cur) ?? {
      currency: cur,
      grossVolume: 0,
      externalFees: 0,
      externalNetVolume: 0,
      availableExternally: 0,
      pendingExternally: 0,
      count: 0
    };
    bucket.grossVolume = Number((bucket.grossVolume + gross).toFixed(2));
    bucket.externalFees = Number((bucket.externalFees + extFee).toFixed(2));
    bucket.externalNetVolume = Number((bucket.externalNetVolume + extNet).toFixed(2));
    if (isAvail) {
      bucket.availableExternally = Number((bucket.availableExternally + extNet).toFixed(2));
    } else {
      bucket.pendingExternally = Number((bucket.pendingExternally + extNet).toFixed(2));
    }
    bucket.count += 1;
    totals.set(cur, bucket);
  }

  return {
    stores: observerStores,
    byCurrency: Array.from(totals.values()),
    recentTransactions: txs.slice(0, 50)
  };
}
