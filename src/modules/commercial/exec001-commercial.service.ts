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

    const order = await prisma.platformBillingOrder.create({
      data: {
        merchantId: merchantId,
        railId: railId || null,
        orderReference,
        amount: Number(amount),
        currency,
        entitlementSnapshot,
        idempotencyKey,
        state: 'created',
        quoteExpiry: quoteExpiry ? new Date(quoteExpiry) : null
      },
      include: {
        rail: { select: { id: true, rail: true, isActive: true } }
      }
    });
    return { success: true, data: order };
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
      priceCents,
      currency = 'EUR',
      termsVersion
    } = body;

    if (!merchantId) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchantId is required.' } };
    }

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
        priceCents: priceCents || null,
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
    const { status, tier, route, methods, currencies, validUntil, grantType, priceCents, currency } = body;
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
        ...(priceCents !== undefined ? { priceCents } : {}),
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

    const order = await prisma.platformBillingOrder.update({
      where: { id: orderId },
      data: {
        state: 'payment_verified',
        approvedBy: approverId,
        approvedAt: new Date(),
        evidenceRef: evidenceRef || null,
        updatedAt: new Date()
      },
      include: {
        merchant: { select: { id: true, email: true } }
      }
    });
    return { success: true, data: order };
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

    const snapshot = order.entitlementSnapshot as any || {};
    const license = await prisma.licenseScope.create({
      data: {
        merchantId: order.merchantId,
        storeId: snapshot.storeId || null,
        routes: snapshot.route || [],
        methods: snapshot.methods || [],
        currencies: snapshot.currencies || [],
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

    const updated = await prisma.platformBillingOrder.update({
      where: { id: orderId },
      data: { state: 'active', updatedAt: new Date() }
    });

    return { success: true, data: { license, order: updated } };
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
    return { success: true, data: riskCase };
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
          fixedMinorAmount: 0
        }
      };
    }

    const policy = policies[0];
    const percentFee = (amount * policy.percentBps) / 10000;
    const fixedFee = policy.fixedMinorAmount / 100;
    let feeAmount = percentFee + fixedFee;

    if (policy.minFeeMinorAmount !== null && feeAmount < policy.minFeeMinorAmount / 100) {
      feeAmount = policy.minFeeMinorAmount / 100;
    }
    if (policy.maxFeeMinorAmount !== null && feeAmount > policy.maxFeeMinorAmount / 100) {
      feeAmount = policy.maxFeeMinorAmount / 100;
    }

    feeAmount = Math.round(feeAmount * 100) / 100;
    const netAmount = Math.round((amount - feeAmount) * 100) / 100;

    return {
      success: true,
      data: {
        feeAmount: feeAmount,
        netAmount: netAmount,
        feePolicyId: policy.id,
        percentBps: policy.percentBps,
        fixedMinorAmount: policy.fixedMinorAmount
      }
    };
  }
}

export default Exec001CommercialService;









