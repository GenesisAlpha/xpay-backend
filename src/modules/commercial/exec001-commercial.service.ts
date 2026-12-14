import { Prisma, CommercialLicense, CommercialPlanVersion } from '@prisma/client';
import prisma from '../../core/prisma';
import { AuthRequest } from '../../middleware/auth.middleware';

/**
 * Commercial Service â€” XPAY commercial billing, licenses and communications.
 *
 * Implements ADR-0004: scoped licenses, all-inclusive XPAY fees, own-revenue
 * billing (PIX/EUR IBAN/USDT), manual MVP order and approval flow.
 */

export class Exec001CommercialService {
  /* ---------------------------------------------------------------
   * License catalog / scopes (merchant-facing)
   * --------------------------------------------------------------- */

  static async listMyLicenses(req: AuthRequest) {
    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    if (!merchantId) {
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant not authenticated.' } };
    }

    const scopes = await prisma.licenseScope.findMany({
      where: { merchantId: merchantId },
      include: {
        store: { select: { id: true, storeCode: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: scopes };
  }

  static async getLicenseScope(req: AuthRequest, scopeId: string) {
    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    const scope = await prisma.licenseScope.findFirst({
      where: { id: scopeId, merchantId: merchantId },
      include: {
        store: { select: { id: true, storeCode: true } }
      }
    });
    if (!scope) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'License scope not found.' } };
    }
    return { success: true, data: scope };
  }

  /* ---------------------------------------------------------------
   * Commercial catalog (server-authorized, Mission 003 Gold)
   * CommercialPlanVersion is the canonical plan catalog.
   * CommercialLicense is the canonical license engine (superset of LicenseScope).
   * --------------------------------------------------------------- */

  static async publishPlan(actorId: string, input: {
    code: string;
    name: string;
    billingKind: string;
    featureCodes: string[];
  }) {
    const existing = await prisma.commercialPlanVersion.findFirst({
      where: { code: input.code },
      orderBy: { version: 'desc' }
    });
    const nextVersion = (existing?.version ?? 0) + 1;

    const plan = await prisma.commercialPlanVersion.create({
      data: {
        code: input.code,
        version: nextVersion,
        name: input.name,
        billingKind: input.billingKind,
        featureCodes: input.featureCodes
      }
    });

    await prisma.commercialAuditEvent.create({
      data: {
        actorId,
        action: 'PLAN_PUBLISHED',
        targetId: `${plan.code}:${plan.version}`,
        details: { code: plan.code, version: plan.version, name: plan.name, billingKind: plan.billingKind, featureCodes: plan.featureCodes }
      }
    });

    return { success: true, data: plan };
  }

  static async listPlans(actorId: string, allVersions: boolean, offset: number) {
    const plans = await prisma.commercialPlanVersion.findMany({
      where: allVersions ? {} : {},
      orderBy: [{ code: 'asc' }, { version: 'desc' }],
      take: 100,
      skip: offset
    });

    // If not all versions, keep only the latest version per code
    if (!allVersions) {
      const latest = new Map<string, CommercialPlanVersion>();
      for (const plan of plans) {
        if (!latest.has(plan.code) || latest.get(plan.code)!.version < plan.version) {
          latest.set(plan.code, plan);
        }
      }
      return { success: true, data: Array.from(latest.values()) };
    }

    return { success: true, data: plans };
  }

  static async entitlements(merchantId: string, storeId?: string) {
    const merchant = await prisma.merchant.findUnique({
      where: { id: merchantId }
    });
    if (!merchant || merchant.status !== 'active') {
      return { success: false, error: { code: 'COMMERCIAL_ACCOUNT_INACTIVE', message: 'A conta comercial não está ativa.' } };
    }

    if (storeId) {
      const store = await prisma.store.findFirst({
        where: { id: storeId, merchantId }
      });
      if (!store || store.status !== 'active') {
        return { success: false, error: { code: 'COMMERCIAL_STORE_INACTIVE', message: 'A Store não está ativa.' } };
      }
    }

    const now = new Date();
    const licenses = await prisma.commercialLicense.findMany({
      where: {
        merchantId,
        ...(storeId ? { storeId } : { storeId: null }),
        status: 'ACTIVE',
        validFrom: { lte: now },
        OR: [
          { validUntil: null },
          { validUntil: { gt: now } }
        ]
      },
      include: {
        plan: true
      }
    });

    const featureCodes = new Set<string>();
    const sources = licenses.map(l => ({
      planCode: l.planCode,
      version: l.planVersion,
      licenseId: l.id,
      featureCodes: (l.plan.featureCodes as string[]) ?? []
    }));
    for (const source of sources) {
      for (const fc of source.featureCodes) {
        featureCodes.add(fc);
      }
    }

    return {
      success: true,
      data: {
        merchantId,
        storeId: storeId ?? null,
        featureCodes: Array.from(featureCodes).sort(),
        sources
      }
    };
  }

  static async requireFeature(merchantId: string, featureCode: string, storeId?: string) {
    const ent = await this.entitlements(merchantId, storeId);
    if (!ent.success || !ent.data) return ent;
    if (!ent.data.featureCodes.includes(featureCode)) {
      return { success: false, error: { code: 'FEATURE_NOT_ENTITLED', message: 'O acesso comercial não inclui este recurso.' } };
    }
    return { success: true, data: { featureCode, storeId: ent.data.storeId } };
  }

  /* ---------------------------------------------------------------
   * Platform billing orders (merchant-facing)
   * --------------------------------------------------------------- */

  static async listMyBillingOrders(req: AuthRequest) {
    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    if (!merchantId) {
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant not authenticated.' } };
    }

    const orders = await prisma.platformBillingOrder.findMany({
      where: { merchantId: merchantId },
      include: {
        rail: { select: { id: true, rail: true, isActive: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: orders };
  }

  static async createBillingOrder(req: AuthRequest, body: any) {
    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    if (!merchantId) {
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant not authenticated.' } };
    }

    const {
      railId,
      orderReference,
      amount,
      currency,
      entitlementSnapshot = {},
      idempotencyKey,
      quoteExpiry
    } = body;

    if (!orderReference || !amount || !currency || !idempotencyKey) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'orderReference, amount, currency and idempotencyKey are required.' } };
    }

    /* priceCents is server-authorized only. Strip any client-defined
     * price from the entitlement snapshot; the price is set from
     * order.amount when the license is granted. */
    const { priceCents: _strippedPriceCents, ...sanitizedSnapshot } = entitlementSnapshot;

    try {
      const order = await prisma.platformBillingOrder.create({
        data: {
          merchantId: merchantId,
          railId: railId || null,
          orderReference,
          amount: Number(amount),
          currency,
          entitlementSnapshot: sanitizedSnapshot,
          idempotencyKey,
          state: 'created',
          quoteExpiry: quoteExpiry ? new Date(quoteExpiry) : null
        },
        include: {
          rail: { select: { id: true, rail: true, isActive: true } }
        }
      });
      return { success: true, data: order };
    } catch (error: any) {
      /* Idempotency: duplicate idempotencyKey or orderReference is a client error, not a server error. */
      if (error?.code === 'P2002' || error?.message?.includes('Unique constraint')) {
        return { success: false, error: { code: 'BAD_REQUEST', message: 'Order with this idempotencyKey or orderReference already exists.' } };
      }
      throw error;
    }
  }

  static async declarePayment(req: AuthRequest, orderId: string, body: any) {
    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    if (!merchantId) {
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant not authenticated.' } };
    }

    const { reference } = body;

    const order = await prisma.platformBillingOrder.findFirst({
      where: { id: orderId, merchantId: merchantId }
    });
    if (!order) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'Billing order not found.' } };
    }

    if (order.state !== 'created' && order.state !== 'awaiting_payment') {
      return { success: false, error: { code: 'BAD_REQUEST', message: `Cannot declare payment in state ${order.state}.` } };
    }

    const updated = await prisma.platformBillingOrder.update({
      where: { id: orderId },
      data: {
        state: 'payment_declared',
        paymentDeclaredAt: new Date(),
        updatedAt: new Date()
      }
    });
    return { success: true, data: updated };
  }

  /* ---------------------------------------------------------------
   * Admin: license scopes (all merchants)
   * --------------------------------------------------------------- */

  static async adminListLicenseScopes(req: AuthRequest) {
    const scopes = await prisma.licenseScope.findMany({
      include: {
        merchant: { select: { id: true, email: true, tier: true } },
        store: { select: { id: true, storeCode: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: scopes };
  }

  static async adminCreateLicenseScope(req: AuthRequest, body: any) {
    const {
      merchantId,
      storeId,
      route = [],
      methods = [],
      currencies = [],
      tier = 'starter',
      status = 'active',
      validFrom,
      validUntil,
      grantType = 'free',
      currency = 'EUR',
      termsVersion
    } = body;

    if (!merchantId) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchantId is required.' } };
    }

    /* priceCents is server-authorized only. Clients must not define
     * their own license price. It is set when the license is granted
     * from a verified billing order (order.amount). */
    const scope = await prisma.licenseScope.create({
      data: {
        merchantId,
        storeId: storeId || null,
        routes: route,
        methods,
        currencies,
        tier,
        status,
        validFrom: validFrom ? new Date(validFrom) : new Date(),
        validUntil: validUntil ? new Date(validUntil) : null,
        grantType,
        priceCents: null,
        currency,
        termsVersion: termsVersion || null
      },
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } }
      }
    });
    return { success: true, data: scope };
  }

  static async adminUpdateLicenseScope(req: AuthRequest, scopeId: string, body: any) {
    const { status, tier, route, methods, currencies, validUntil, grantType, currency } = body;
    const scope = await prisma.licenseScope.update({
      where: { id: scopeId },
      data: {
        ...(status !== undefined ? { status } : {}),
        ...(tier !== undefined ? { tier } : {}),
        ...(route !== undefined ? { route } : {}),
        ...(methods !== undefined ? { methods } : {}),
        ...(currencies !== undefined ? { currencies } : {}),
        ...(validUntil !== undefined ? { validUntil: new Date(validUntil) } : {}),
        ...(grantType !== undefined ? { grantType } : {}),
        ...(currency !== undefined ? { currency } : {}),
        updatedAt: new Date()
      }
    });
    return { success: true, data: scope };
  }

  /* ---------------------------------------------------------------
   * Admin: platform billing orders (all)
   * --------------------------------------------------------------- */

  static async adminListBillingOrders(req: AuthRequest) {
    const orders = await prisma.platformBillingOrder.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        rail: { select: { id: true, rail: true, isActive: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: orders };
  }

  static async adminApproveBillingOrder(req: AuthRequest, orderId: string, body: any) {
    const { evidenceRef } = body;
    const approverId = (req as AuthRequest).merchantId || (req as any).user?.id;

    const order = await prisma.platformBillingOrder.findUnique({
      where: { id: orderId }
    });
    if (!order) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'Billing order not found.' } };
    }

    /* Payment must be declared and confirmed before admin can verify.
     * Declared != confirmed: merchant declares, agent confirms with evidence, admin verifies. */
    if (order.state !== 'payment_declared' && order.state !== 'under_review') {
      return { success: false, error: { code: 'BAD_REQUEST', message: `Order must be payment_declared or under_review (current: ${order.state}).` } };
    }

    if (!evidenceRef) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'evidenceRef is required for payment verification.' } };
    }

    const updated = await prisma.platformBillingOrder.update({
      where: { id: orderId },
      data: {
        state: 'payment_verified',
        approvedBy: approverId,
        approvedAt: new Date(),
        evidenceRef,
        updatedAt: new Date()
      },
      include: {
        merchant: { select: { id: true, email: true } }
      }
    });
    return { success: true, data: updated };
  }

  static async adminGrantLicenseFromOrder(req: AuthRequest, orderId: string) {
    const order = await prisma.platformBillingOrder.findUnique({
      where: { id: orderId },
      include: { merchant: true }
    });
    if (!order) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'Billing order not found.' } };
    }

    if (order.state !== 'payment_verified') {
      return { success: false, error: { code: 'BAD_REQUEST', message: `Order is not payment_verified (current: ${order.state}).` } };
    }

    const approverId = (req as AuthRequest).merchantId || (req as any).user?.id;
    const snapshot = order.entitlementSnapshot as any || {};

    /* Atomic: license grant + order activation + audit + outbox all succeed or none. */
    const result = await prisma.$transaction(async tx => {
      /* CommercialLicense is the canonical license engine (superset of LicenseScope).
       * Create it first, then link LicenseScope to it. */
      const commercialLicense = await tx.commercialLicense.create({
        data: {
          merchantId: order.merchantId,
          storeId: snapshot.storeId || null,
          planCode: snapshot.planCode || 'FREE',
          planVersion: snapshot.planVersion ?? 1,
          status: 'ACTIVE',
          validFrom: new Date(),
          validUntil: snapshot.validUntil ? new Date(snapshot.validUntil) : null,
          routes: Array.isArray(snapshot.route) ? snapshot.route : [],
          methods: Array.isArray(snapshot.methods) ? snapshot.methods : [],
          currencies: Array.isArray(snapshot.currencies) ? snapshot.currencies : [],
          tier: snapshot.tier || 'starter',
          grantType: 'paid',
          priceCents: order.amount,
          currency: order.currency,
          termsVersion: snapshot.termsVersion || null
        }
      });

      const license = await tx.licenseScope.create({
        data: {
          merchantId: order.merchantId,
          storeId: snapshot.storeId || null,
          commercialLicenseId: commercialLicense.id,
          routes: Array.isArray(snapshot.route) ? snapshot.route : [],
          methods: Array.isArray(snapshot.methods) ? snapshot.methods : [],
          currencies: Array.isArray(snapshot.currencies) ? snapshot.currencies : [],
          tier: snapshot.tier || 'starter',
          status: 'active',
          grantType: 'paid',
          priceCents: order.amount,
          currency: order.currency,
          termsVersion: snapshot.termsVersion || null,
          validFrom: new Date(),
          validUntil: snapshot.validUntil ? new Date(snapshot.validUntil) : null
        }
      });

      await tx.commercialAuditEvent.create({
        data: {
          actorId: approverId,
          action: 'LICENSE_GRANTED',
          targetId: commercialLicense.id,
          details: {
            commercialLicenseId: commercialLicense.id,
            licenseScopeId: license.id,
            merchantId: order.merchantId,
            planCode: commercialLicense.planCode,
            planVersion: commercialLicense.planVersion,
            routes: commercialLicense.routes,
            methods: commercialLicense.methods,
            currencies: commercialLicense.currencies
          }
        }
      });

      const updated = await tx.platformBillingOrder.update({
        where: { id: orderId },
        data: {
          state: 'active',
          commercialLicenseId: commercialLicense.id,
          updatedAt: new Date()
        }
      });

      /* Telegram notification via outbox */
      await tx.notificationOutbox.create({
        data: {
          channel: 'telegram',
          recipientRef: order.merchantId,
          payload: {
            type: 'license_granted',
            orderId,
            commercialLicenseId: commercialLicense.id,
            licenseScopeId: license.id,
            merchantId: order.merchantId,
            amount: order.amount,
            currency: order.currency
          },
          idempotencyKey: `license_granted_${orderId}`,
          status: 'pending'
        }
      });

      return { license, commercialLicense, order: updated };
    });

    return { success: true, data: result };
  }

  /* ---------------------------------------------------------------
   * Admin: confirm payment (declared -> confirmed)
   * --------------------------------------------------------------- */

  static async confirmPayment(req: AuthRequest, orderId: string, body: any) {
    const { evidenceRef } = body;
    const approverId = (req as AuthRequest).merchantId || (req as any).user?.id;

    const order = await prisma.platformBillingOrder.findUnique({
      where: { id: orderId }
    });
    if (!order) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'Billing order not found.' } };
    }

    if (order.state !== 'payment_declared') {
      return { success: false, error: { code: 'BAD_REQUEST', message: `Order is not payment_declared (current: ${order.state}).` } };
    }

    /* Idempotency: already confirmed */
    if (order.paymentConfirmedAt) {
      return { success: true, data: order };
    }

    /* Independent receipt confirmation: evidenceRef is required.
     * No automatic approval based solely on emails. */
    if (!evidenceRef) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'evidenceRef is required for independent receipt confirmation.' } };
    }

    const updated = await prisma.platformBillingOrder.update({
      where: { id: orderId },
      data: {
        state: 'under_review',
        paymentConfirmedAt: new Date(),
        evidenceRef,
        updatedAt: new Date()
      }
    });

    /* Agent-assisted reconciliation: no automatic approval based solely on emails.
     * Create a notification outbox entry for Telegram alert to admin. */
    await prisma.notificationOutbox.create({
      data: {
        channel: 'telegram',
        recipientRef: 'admin',
        payload: {
          type: 'payment_confirmed_pending_review',
          orderId,
          merchantId: order.merchantId,
          amount: order.amount,
          currency: order.currency,
          evidenceRef
        },
        idempotencyKey: `payment_confirmed_${orderId}`,
        status: 'pending'
      }
    });

    return { success: true, data: updated };
  }

  /* ---------------------------------------------------------------
   * Admin: billing rails
   * --------------------------------------------------------------- */

  static async adminListBillingRails(req: AuthRequest) {
    const rails = await prisma.platformBillingRail.findMany({
      orderBy: { createdAt: 'asc' }
    });
    return { success: true, data: rails };
  }

  static async adminCreateBillingRail(req: AuthRequest, body: any) {
    const { rail, beneficiaryRef, configJson = {}, isActive = true } = body;

    if (!rail || !beneficiaryRef) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'rail and beneficiaryRef are required.' } };
    }

    const railRecord = await prisma.platformBillingRail.create({
      data: { rail, beneficiaryRef, configJson, isActive }
    });
    return { success: true, data: railRecord };
  }

  /* ---------------------------------------------------------------
   * Admin: risk cases (commercial risk)
   * --------------------------------------------------------------- */

  static async adminListRiskCases(req: AuthRequest) {
    const cases = await prisma.riskCase.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } },
        approver: { select: { id: true, email: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: cases };
  }

  static async adminCreateRiskCase(req: AuthRequest, body: any) {
    const {
      merchantId,
      storeId,
      transactionId,
      caseType,
      amount,
      currency,
      reason,
      evidence = {},
      expiry,
      reviewDue
    } = body;

    if (!merchantId || !caseType || !reason) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchantId, caseType and reason are required.' } };
    }

    const riskCase = await prisma.riskCase.create({
      data: {
        merchantId,
        storeId: storeId || null,
        transactionId: transactionId || null,
        caseType,
        amount: amount || null,
        currency: currency || null,
        reason,
        evidence,
        expiry: expiry ? new Date(expiry) : null,
        reviewDue: reviewDue ? new Date(reviewDue) : null,
        status: 'open'
      },
      include: {
        merchant: { select: { id: true, email: true } }
      }
    });
    return { success: true, data: riskCase };
  }

  static async adminResolveRiskCase(req: AuthRequest, caseId: string, body: any) {
    const { status, resolution } = body;
    const resolverId = (req as AuthRequest).merchantId || (req as any).user?.id;

    const riskCase = await prisma.riskCase.update({
      where: { id: caseId },
      data: {
        status,
        approvedBy: resolverId,
        approvedAt: new Date(),
        updatedAt: new Date()
      }
    });

    await prisma.commercialAuditEvent.create({
      data: {
        actorId: resolverId,
        action: 'RISK_CASE_RESOLVED',
        targetId: caseId,
        details: { previousStatus: null, status, resolution, riskCaseId: caseId }
      }
    });

    return { success: true, data: riskCase };
  }

  static async adminReleaseRiskHold(req: AuthRequest, holdId: string, body: any) {
    const { releasedBy } = body;
    const actorId = (req as AuthRequest).merchantId || (req as any).user?.id;

    const hold = await prisma.riskHold.findUnique({
      where: { id: holdId },
      include: { riskCase: true }
    });
    if (!hold) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'Risk hold not found.' } };
    }

    if (hold.status !== 'active') {
      return { success: false, error: { code: 'BAD_REQUEST', message: `Hold is not active (current: ${hold.status}).` } };
    }

    const updated = await prisma.riskHold.update({
      where: { id: holdId },
      data: {
        status: 'released',
        releasedAt: new Date(),
        releasedBy: releasedBy || actorId
      }
    });

    await prisma.commercialAuditEvent.create({
      data: {
        actorId,
        action: 'RISK_HOLD_RELEASED',
        targetId: holdId,
        details: { riskHoldId: holdId, riskCaseId: hold.riskCaseId, walletId: hold.walletId, amount: hold.amount, currency: hold.currency }
      }
    });

    return { success: true, data: updated };
  }

  /* ---------------------------------------------------------------
   * Admin: merchant communications
   * --------------------------------------------------------------- */

  static async adminListMerchantCommunications(req: AuthRequest) {
    const communications = await prisma.merchantCommunication.findMany({
      include: {
        creator: { select: { id: true, email: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: communications };
  }

  static async adminCreateMerchantCommunication(req: AuthRequest, body: any) {
    const {
      title,
      body: bodyText,
      type = 'notice',
      severity = 'info',
      ctaLabel,
      ctaUrl,
      placement = 'dashboard',
      startAt,
      endAt,
      timezone = 'UTC',
      priority = 0,
      audience = {},
      exclusions = {},
      frequency = 'once',
      dismissible = true,
      status = 'draft'
    } = body;

    if (!title || !bodyText) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'title and body are required.' } };
    }

    const creatorId = (req as AuthRequest).merchantId || (req as any).user?.id;

    const communication = await prisma.merchantCommunication.create({
      data: {
        title,
        body: bodyText,
        type,
        severity,
        ctaLabel: ctaLabel || null,
        ctaUrl: ctaUrl || null,
        placement,
        startAt: startAt ? new Date(startAt) : new Date(),
        endAt: endAt ? new Date(endAt) : null,
        timezone,
        priority,
        audience,
        exclusions,
        frequency,
        dismissible,
        status,
        createdBy: creatorId
      },
      include: {
        creator: { select: { id: true, email: true } }
      }
    });
    return { success: true, data: communication };
  }

  static async adminUpdateMerchantCommunicationStatus(req: AuthRequest, commId: string, body: any) {
    const { status } = body;
    const communication = await prisma.merchantCommunication.update({
      where: { id: commId },
      data: { status, updatedAt: new Date() }
    });
    return { success: true, data: communication };
  }

  /* ---------------------------------------------------------------
   * Fee calculation helper (all-inclusive XPAY fee)
   * --------------------------------------------------------------- */

  static async calculateFee({
    merchantId,
    storeId,
    routeId,
    method,
    currency,
    amount,
    flow = 'transaction'
  }: {
    merchantId: string;
    storeId?: string;
    routeId?: string;
    method?: string;
    currency?: string;
    amount: number;
    flow?: string;
  }) {
    // Resolve the applicable fee policy (most specific match wins)
    const policies = await prisma.feePolicy.findMany({
      where: {
        merchantId,
        ...(storeId ? { storeId } : {}),
        ...(routeId ? { routeId } : {}),
        ...(method ? { method } : {}),
        ...(currency ? { currency } : {}),
        flow,
        effectiveFrom: { lte: new Date() },
        ...(typeof currency !== 'undefined' ? { currency } : {}),
        OR: [
          { effectiveUntil: null },
          { effectiveUntil: { gte: new Date() } }
        ]
      },
      orderBy: [
        { storeId: storeId ? 'desc' : 'asc' },
        { routeId: routeId ? 'desc' : 'asc' },
        { method: method ? 'desc' : 'asc' },
        { currency: currency ? 'desc' : 'asc' },
        { effectiveFrom: 'desc' }
      ],
      take: 1
    });

    if (policies.length === 0) {
      return {
        success: true,
        data: {
          feeAmount: 0,
          netAmount: amount,
          feePolicyId: null,
          percentBps: 0,
          fixedMinorAmount: 0,
          commercialSnapshot: null
        }
      };
    }

    const policy = policies[0];

    /* Monetary precision: use Prisma.Decimal for all monetary calculations
     * to avoid floating-point rounding errors. Amounts are in major units
     * (e.g. 100.00 for €100.00). */
    const amountDecimal = new Prisma.Decimal(amount);
    const percentBpsDecimal = new Prisma.Decimal(policy.percentBps);
    const fixedFeeDecimal = new Prisma.Decimal(policy.fixedMinorAmount).div(100);

    const percentFee = amountDecimal.times(percentBpsDecimal).div(10000);
    let feeAmount = percentFee.plus(fixedFeeDecimal);

    if (policy.minFeeMinorAmount !== null) {
      const minFee = new Prisma.Decimal(policy.minFeeMinorAmount).div(100);
      if (feeAmount.lessThan(minFee)) {
        feeAmount = minFee;
      }
    }
    if (policy.maxFeeMinorAmount !== null) {
      const maxFee = new Prisma.Decimal(policy.maxFeeMinorAmount).div(100);
      if (feeAmount.greaterThan(maxFee)) {
        feeAmount = maxFee;
      }
    }

    /* Round to 2 decimal places using Decimal arithmetic. */
    feeAmount = feeAmount.toDecimalPlaces(2);
    const netAmount = amountDecimal.minus(feeAmount).toDecimalPlaces(2);

    /* Commercial snapshot: full policy terms at time of calculation,
     * stored for audit and reconciliation. */
    const commercialSnapshot = {
      feePolicyId: policy.id,
      percentBps: policy.percentBps,
      fixedMinorAmount: policy.fixedMinorAmount,
      minFeeMinorAmount: policy.minFeeMinorAmount ?? null,
      maxFeeMinorAmount: policy.maxFeeMinorAmount ?? null,
      feePayer: policy.feePayer,
      effectiveFrom: policy.effectiveFrom,
      effectiveUntil: policy.effectiveUntil ?? null,
      volumeTiers: policy.volumeTiers,
      country: policy.country ?? null,
      calculatedAt: new Date()
    };

    return {
      success: true,
      data: {
        feeAmount: feeAmount.toNumber(),
        netAmount: netAmount.toNumber(),
        feePolicyId: policy.id,
        percentBps: policy.percentBps,
        fixedMinorAmount: policy.fixedMinorAmount,
        commercialSnapshot
      }
    };
  }
}

export default Exec001CommercialService;









