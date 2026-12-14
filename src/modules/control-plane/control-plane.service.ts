import prisma from '../../core/prisma';
import { AuthRequest } from '../../middleware/auth.middleware';
import { requireAdmin } from '../../middleware/auth.middleware';
import { Response } from 'express';

/**
 * Control Plane Service â€” XPAY administrative control plane.
 *
 * Implements ADR-0003: provider accounts, observer requests, routing studio,
 * fee policies, license scopes. All operations are admin-scoped and additive.
 */

export class ControlPlaneService {
  /* ---------------------------------------------------------------
   * Provider accounts
   * --------------------------------------------------------------- */

  static async listProviderAccounts(req: AuthRequest) {
    const accounts = await prisma.providerAccount.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        alias: true,
        provider: true,
        legal_owner: true,
        geography: true,
        environment: true,
        status: true,
        capabilities: true,
        connection_tested_at: true,
        createdAt: true,
        updatedAt: true
        // credential_ref intentionally excluded from list
      }
    });
    return { success: true, data: accounts };
  }

  static async createProviderAccount(req: AuthRequest, body: any) {
    const {
      alias,
      provider = 'stripe',
      legal_owner,
      geography,
      environment = 'test',
      credential_ref,
      capabilities = {},
      status = 'pending'
    } = body;

    if (!alias || !legal_owner || !geography || !credential_ref) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'alias, legal_owner, geography and credential_ref are required.' } };
    }

    const existing = await prisma.providerAccount.findUnique({ where: { alias } });
    if (existing) {
      return { success: false, error: { code: 'CONFLICT', message: 'Provider account alias already exists.' } };
    }

    const account = await prisma.providerAccount.create({
      data: {
        alias,
        provider,
        legal_owner,
        geography,
        environment,
        credential_ref,
        capabilities,
        status
      },
      select: {
        id: true, alias: true, provider: true, legal_owner: true, geography: true,
        environment: true, status: true, capabilities: true, createdAt: true
      }
    });
    return { success: true, data: account };
  }

  static async updateProviderAccount(req: AuthRequest, accountId: string, body: any) {
    const { status, capabilities, geography, legal_owner } = body;
    const account = await prisma.providerAccount.update({
      where: { id: accountId },
      data: {
        ...(status !== undefined ? { status } : {}),
        ...(capabilities !== undefined ? { capabilities } : {}),
        ...(geography !== undefined ? { geography } : {}),
        ...(legal_owner !== undefined ? { legal_owner } : {}),
        updatedAt: new Date()
      },
      select: {
        id: true, alias: true, provider: true, legal_owner: true, geography: true,
        environment: true, status: true, capabilities: true, updatedAt: true
      }
    });
    return { success: true, data: account };
  }

  /* ---------------------------------------------------------------
   * Observer requests
   * --------------------------------------------------------------- */

  static async listObserverRequests(req: AuthRequest) {
    const requests = await prisma.observerRequest.findMany({
      include: {
        merchant: { select: { id: true, email: true, tier: true } },
        store: { select: { id: true, storeCode: true, name: true } },
        reviewer: { select: { id: true, email: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: requests };
  }

  static async createObserverRequest(req: AuthRequest, body: any) {
    const {
      storeId,
      stripeAccountId,
      webhookSecretRef,
      observerMerchantEmail,
      storeCode,
      reason
    } = body;

    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    if (!merchantId) {
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant not authenticated.' } };
    }

    const request = await prisma.observerRequest.create({
      data: {
        merchantId: merchantId,
        storeId: storeId || null,
        requestedBy: merchantId,
        status: 'requested',
        reason: reason || null,
        stripeAccountId: stripeAccountId || null,
        webhookSecretRef: webhookSecretRef || null,
        observerMerchantEmail: observerMerchantEmail || null,
        storeCode: storeCode || null
      },
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } }
      }
    });
    return { success: true, data: request };
  }

  static async reviewObserverRequest(req: AuthRequest, requestId: string, body: any) {
    const { status, reason } = body;
    const reviewerId = (req as AuthRequest).merchantId || (req as any).user?.id;

    const request = await prisma.observerRequest.update({
      where: { id: requestId },
      data: {
        status,
        reason: reason || null,
        reviewedBy: reviewerId,
        reviewedAt: new Date(),
        updatedAt: new Date()
      },
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } },
        reviewer: { select: { id: true, email: true } }
      }
    });
    return { success: true, data: request };
  }

  /* ---------------------------------------------------------------
   * Routes (routing studio)
   * --------------------------------------------------------------- */

  static async listRoutes(req: AuthRequest) {
    const route = await prisma.route.findMany({
      include: {
        _count: {
          select: { routeVersions: true, routeGrants: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: route };
  }

  static async createRoute(req: AuthRequest, body: any) {
    const { alias, name, description } = body;
    if (!alias || !name) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'alias and name are required.' } };
    }
    const route = await prisma.route.create({
      data: { alias, name, description: description || null, status: 'draft' }
    });
    return { success: true, data: route };
  }

  static async updateRouteStatus(req: AuthRequest, routeId: string, body: any) {
    const { status } = body;
    const route = await prisma.route.update({
      where: { id: routeId },
      data: { status, updatedAt: new Date() }
    });
    return { success: true, data: route };
  }

  /* ---------------------------------------------------------------
   * Route versions
   * --------------------------------------------------------------- */

  static async listRouteVersions(req: AuthRequest, routeId: string) {
    const versions = await prisma.routeVersion.findMany({
      where: { routeId: routeId },
      include: {
        routeTargets: {
          include: { providerAccount: { select: { id: true, alias: true, provider: true, status: true } } }
        }
      },
      orderBy: { version: 'desc' }
    });
    return { success: true, data: versions };
  }

  static async createRouteVersion(req: AuthRequest, body: any) {
    const {
      routeId,
      version,
      eligibleAccounts = [],
      priority = 0,
      weight = 0,
      thresholds = {},
      methods = [],
      currencies = [],
      settlementConstraints = {},
      riskConstraints = {},
      isDefault = false
    } = body;

    if (!routeId || version === undefined) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'routeId and version are required.' } };
    }

    const routeVersions = await prisma.routeVersion.create({
      data: {
        routeId,
        version,
        eligibleAccounts,
        priority,
        weight,
        thresholds,
        methods,
        currencies,
        settlementConstraints,
        riskConstraints,
        isDefault
      }
    });
    return { success: true, data: routeVersions };
  }

  /* ---------------------------------------------------------------
   * Route grants
   * --------------------------------------------------------------- */

  static async listRouteGrants(req: AuthRequest) {
    const grants = await prisma.routeGrant.findMany({
      include: {
        route: { select: { id: true, alias: true, name: true } },
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: grants };
  }

  static async createRouteGrant(req: AuthRequest, body: any) {
    const {
      routeId,
      merchantId,
      storeId,
      tier,
      licenseScopeId,
      validFrom,
      validUntil,
      precedence = 0
    } = body;

    if (!routeId || !merchantId) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'routeId and merchantId are required.' } };
    }

    const grant = await prisma.routeGrant.create({
      data: {
        routeId,
        merchantId,
        storeId: storeId || null,
        tier: tier || null,
        licenseScopeId: licenseScopeId || null,
        validFrom: validFrom ? new Date(validFrom) : new Date(),
        validUntil: validUntil ? new Date(validUntil) : null,
        precedence
      },
      include: {
        route: { select: { id: true, alias: true } },
        merchant: { select: { id: true, email: true } }
      }
    });
    return { success: true, data: grant };
  }

  /* ---------------------------------------------------------------
   * License scopes
   * --------------------------------------------------------------- */

  static async listLicenseScopes(req: AuthRequest) {
    const scopes = await prisma.licenseScope.findMany({
      include: {
        merchant: { select: { id: true, email: true, tier: true } },
        store: { select: { id: true, storeCode: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: scopes };
  }

  static async createLicenseScope(req: AuthRequest, body: any) {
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

  /* ---------------------------------------------------------------
   * Fee policies
   * --------------------------------------------------------------- */

  static async listFeePolicies(req: AuthRequest) {
    const policies = await prisma.feePolicy.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } },
        route: { select: { id: true, alias: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: policies };
  }

  static async createFeePolicy(req: AuthRequest, body: any) {
    const {
      merchantId,
      storeId,
      routeId,
      method,
      currency,
      flow = 'transaction',
      percentBps = 0,
      fixedMinorAmount = 0,
      minFeeMinorAmount,
      maxFeeMinorAmount,
      volumeTiers = {},
      country,
      effectiveFrom,
      effectiveUntil,
      feePayer = 'merchant'
    } = body;

    if (!merchantId) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchantId is required.' } };
    }

    const policy = await prisma.feePolicy.create({
      data: {
        merchantId,
        storeId: storeId || null,
        routeId: routeId || null,
        method: method || null,
        currency: currency || null,
        flow,
        percentBps,
        fixedMinorAmount,
        minFeeMinorAmount: minFeeMinorAmount || null,
        maxFeeMinorAmount: maxFeeMinorAmount || null,
        volumeTiers,
        country: country || null,
        effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : new Date(),
        effectiveUntil: effectiveUntil ? new Date(effectiveUntil) : null,
        feePayer
      },
      include: {
        merchant: { select: { id: true, email: true } },
        route: { select: { id: true, alias: true } }
      }
    });
    return { success: true, data: policy };
  }

  /* ---------------------------------------------------------------
   * Payment attempts
   * --------------------------------------------------------------- */

  static async listPaymentAttempts(req: AuthRequest) {
    const attempts = await prisma.paymentAttempt.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } },
        route: { select: { id: true, alias: true } },
        providerAccount: { select: { id: true, alias: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: attempts };
  }

  static async createPaymentAttempt(req: AuthRequest, body: any) {
    const {
      transactionId,
      merchantId,
      storeId,
      routeId,
      routeVersionId,
      providerAccountId,
      amount,
      currency,
      feePolicyId,
      feeAmount = 0,
      netAmount,
      idempotencyKey,
      status = 'pending'
    } = body;

    if (!merchantId || !amount || !currency || !idempotencyKey) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchantId, amount, currency and idempotencyKey are required.' } };
    }

    const attempt = await prisma.paymentAttempt.create({
      data: {
        transactionId: transactionId || null,
        merchantId,
        storeId: storeId || null,
        routeId: routeId || null,
        routeVersionId: routeVersionId || null,
        providerAccountId: providerAccountId || null,
        amount: Number(amount),
        currency,
        feePolicyId: feePolicyId || null,
        feeAmount: Number(feeAmount),
        netAmount: netAmount !== undefined ? Number(netAmount) : Number(amount) - Number(feeAmount),
        idempotencyKey,
        status
      }
    });
    return { success: true, data: attempt };
  }

  /* ---------------------------------------------------------------
   * Platform billing orders
   * --------------------------------------------------------------- */

  static async listPlatformBillingOrders(req: AuthRequest) {
    const orders = await prisma.platformBillingOrder.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        rail: { select: { id: true, rail: true, isActive: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: orders };
  }

  static async createPlatformBillingOrder(req: AuthRequest, body: any) {
    const {
      merchantId,
      railId,
      orderReference,
      amount,
      currency,
      entitlementSnapshot = {},
      idempotencyKey,
      quoteExpiry
    } = body;

    if (!merchantId || !orderReference || !amount || !currency || !idempotencyKey) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchantId, orderReference, amount, currency and idempotencyKey are required.' } };
    }

    const order = await prisma.platformBillingOrder.create({
      data: {
        merchantId,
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
        merchant: { select: { id: true, email: true } },
        rail: { select: { id: true, rail: true } }
      }
    });
    return { success: true, data: order };
  }

  static async approvePlatformBillingOrder(req: AuthRequest, orderId: string, body: any) {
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

  /* ---------------------------------------------------------------
   * Risk cases
   * --------------------------------------------------------------- */

  static async listRiskCases(req: AuthRequest) {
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

  static async createRiskCase(req: AuthRequest, body: any) {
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

  static async resolveRiskCase(req: AuthRequest, caseId: string, body: any) {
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
   * Merchant communications
   * --------------------------------------------------------------- */

  static async listMerchantCommunications(req: AuthRequest) {
    const communications = await prisma.merchantCommunication.findMany({
      include: {
        creator: { select: { id: true, email: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    return { success: true, data: communications };
  }

  static async createMerchantCommunication(req: AuthRequest, body: any) {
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

  static async updateMerchantCommunicationStatus(req: AuthRequest, commId: string, body: any) {
    const { status } = body;
    const communication = await prisma.merchantCommunication.update({
      where: { id: commId },
      data: { status, updatedAt: new Date() }
    });
    return { success: true, data: communication };
  }
}

export default ControlPlaneService;










