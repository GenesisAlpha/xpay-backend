import prisma from '../../core/prisma';
import { AuthRequest } from '../../middleware/auth.middleware';
import { requireAdmin } from '../../middleware/auth.middleware';
import { Response } from 'express';

/**
 * Control Plane Service — XPAY administrative control plane.
 *
 * Implements ADR-0003: provider accounts, observer requests, routing studio,
 * fee policies, license scopes. All operations are admin-scoped and additive.
 */

export class ControlPlaneService {
  /* ---------------------------------------------------------------
   * Provider accounts
   * --------------------------------------------------------------- */

  static async listProviderAccounts(req: AuthRequest) {
    const accounts = await prisma.provider_accounts.findMany({
      orderBy: { created_at: 'desc' },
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
        created_at: true,
        updated_at: true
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

    const existing = await prisma.provider_accounts.findUnique({ where: { alias } });
    if (existing) {
      return { success: false, error: { code: 'CONFLICT', message: 'Provider account alias already exists.' } };
    }

    const account = await prisma.provider_accounts.create({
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
        environment: true, status: true, capabilities: true, created_at: true
      }
    });
    return { success: true, data: account };
  }

  static async updateProviderAccount(req: AuthRequest, accountId: string, body: any) {
    const { status, capabilities, geography, legal_owner } = body;
    const account = await prisma.provider_accounts.update({
      where: { id: accountId },
      data: {
        ...(status !== undefined ? { status } : {}),
        ...(capabilities !== undefined ? { capabilities } : {}),
        ...(geography !== undefined ? { geography } : {}),
        ...(legal_owner !== undefined ? { legal_owner } : {}),
        updated_at: new Date()
      },
      select: {
        id: true, alias: true, provider: true, legal_owner: true, geography: true,
        environment: true, status: true, capabilities: true, updated_at: true
      }
    });
    return { success: true, data: account };
  }

  /* ---------------------------------------------------------------
   * Observer requests
   * --------------------------------------------------------------- */

  static async listObserverRequests(req: AuthRequest) {
    const requests = await prisma.observer_requests.findMany({
      include: {
        merchant: { select: { id: true, email: true, tier: true } },
        store: { select: { id: true, storeCode: true, name: true } },
        reviewer: { select: { id: true, email: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: requests };
  }

  static async createObserverRequest(req: AuthRequest, body: any) {
    const {
      store_id,
      stripe_account_id,
      webhook_secret_ref,
      observer_merchant_email,
      store_code,
      reason
    } = body;

    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    if (!merchantId) {
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant not authenticated.' } };
    }

    const request = await prisma.observer_requests.create({
      data: {
        merchant_id: merchantId,
        store_id: store_id || null,
        requested_by: merchantId,
        status: 'requested',
        reason: reason || null,
        stripe_account_id: stripe_account_id || null,
        webhook_secret_ref: webhook_secret_ref || null,
        observer_merchant_email: observer_merchant_email || null,
        store_code: store_code || null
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

    const request = await prisma.observer_requests.update({
      where: { id: requestId },
      data: {
        status,
        reason: reason || null,
        reviewed_by: reviewerId,
        reviewed_at: new Date(),
        updated_at: new Date()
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
    const routes = await prisma.routes.findMany({
      include: {
        _count: {
          select: { route_versions: true, route_grants: true }
        }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: routes };
  }

  static async createRoute(req: AuthRequest, body: any) {
    const { alias, name, description } = body;
    if (!alias || !name) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'alias and name are required.' } };
    }
    const route = await prisma.routes.create({
      data: { alias, name, description: description || null, status: 'draft' }
    });
    return { success: true, data: route };
  }

  static async updateRouteStatus(req: AuthRequest, routeId: string, body: any) {
    const { status } = body;
    const route = await prisma.routes.update({
      where: { id: routeId },
      data: { status, updated_at: new Date() }
    });
    return { success: true, data: route };
  }

  /* ---------------------------------------------------------------
   * Route versions
   * --------------------------------------------------------------- */

  static async listRouteVersions(req: AuthRequest, routeId: string) {
    const versions = await prisma.route_versions.findMany({
      where: { route_id: routeId },
      include: {
        route_targets: {
          include: { provider_account: { select: { id: true, alias: true, provider: true, status: true } } }
        }
      },
      orderBy: { version: 'desc' }
    });
    return { success: true, data: versions };
  }

  static async createRouteVersion(req: AuthRequest, body: any) {
    const {
      route_id,
      version,
      eligible_accounts = [],
      priority = 0,
      weight = 0,
      thresholds = {},
      methods = [],
      currencies = [],
      settlement_constraints = {},
      risk_constraints = {},
      is_default = false
    } = body;

    if (!route_id || version === undefined) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'route_id and version are required.' } };
    }

    const routeVersion = await prisma.route_versions.create({
      data: {
        route_id,
        version,
        eligible_accounts,
        priority,
        weight,
        thresholds,
        methods,
        currencies,
        settlement_constraints,
        risk_constraints,
        is_default
      }
    });
    return { success: true, data: routeVersion };
  }

  /* ---------------------------------------------------------------
   * Route grants
   * --------------------------------------------------------------- */

  static async listRouteGrants(req: AuthRequest) {
    const grants = await prisma.route_grants.findMany({
      include: {
        route: { select: { id: true, alias: true, name: true } },
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: grants };
  }

  static async createRouteGrant(req: AuthRequest, body: any) {
    const {
      route_id,
      merchant_id,
      store_id,
      tier,
      license_scope_id,
      valid_from,
      valid_until,
      precedence = 0
    } = body;

    if (!route_id || !merchant_id) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'route_id and merchant_id are required.' } };
    }

    const grant = await prisma.route_grants.create({
      data: {
        route_id,
        merchant_id,
        store_id: store_id || null,
        tier: tier || null,
        license_scope_id: license_scope_id || null,
        valid_from: valid_from ? new Date(valid_from) : new Date(),
        valid_until: valid_until ? new Date(valid_until) : null,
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
    const scopes = await prisma.license_scopes.findMany({
      include: {
        merchant: { select: { id: true, email: true, tier: true } },
        store: { select: { id: true, storeCode: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: scopes };
  }

  static async createLicenseScope(req: AuthRequest, body: any) {
    const {
      merchant_id,
      store_id,
      routes = [],
      methods = [],
      currencies = [],
      tier = 'starter',
      status = 'active',
      valid_from,
      valid_until,
      grant_type = 'free',
      price_cents,
      currency = 'EUR',
      terms_version
    } = body;

    if (!merchant_id) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchant_id is required.' } };
    }

    const scope = await prisma.license_scopes.create({
      data: {
        merchant_id,
        store_id: store_id || null,
        routes,
        methods,
        currencies,
        tier,
        status,
        valid_from: valid_from ? new Date(valid_from) : new Date(),
        valid_until: valid_until ? new Date(valid_until) : null,
        grant_type,
        price_cents: price_cents || null,
        currency,
        terms_version: terms_version || null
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
    const policies = await prisma.fee_policies.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } },
        route: { select: { id: true, alias: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: policies };
  }

  static async createFeePolicy(req: AuthRequest, body: any) {
    const {
      merchant_id,
      store_id,
      route_id,
      method,
      currency,
      flow = 'transaction',
      percent_bps = 0,
      fixed_minor_amount = 0,
      min_fee_minor_amount,
      max_fee_minor_amount,
      volume_tiers = {},
      country,
      effective_from,
      effective_until,
      fee_payer = 'merchant'
    } = body;

    if (!merchant_id) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchant_id is required.' } };
    }

    const policy = await prisma.fee_policies.create({
      data: {
        merchant_id,
        store_id: store_id || null,
        route_id: route_id || null,
        method: method || null,
        currency: currency || null,
        flow,
        percent_bps,
        fixed_minor_amount,
        min_fee_minor_amount: min_fee_minor_amount || null,
        max_fee_minor_amount: max_fee_minor_amount || null,
        volume_tiers,
        country: country || null,
        effective_from: effective_from ? new Date(effective_from) : new Date(),
        effective_until: effective_until ? new Date(effective_until) : null,
        fee_payer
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
    const attempts = await prisma.payment_attempts.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } },
        route: { select: { id: true, alias: true } },
        provider_account: { select: { id: true, alias: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: attempts };
  }

  static async createPaymentAttempt(req: AuthRequest, body: any) {
    const {
      transaction_id,
      merchant_id,
      store_id,
      route_id,
      route_version_id,
      provider_account_id,
      amount,
      currency,
      fee_policy_id,
      fee_amount = 0,
      net_amount,
      idempotency_key,
      status = 'pending'
    } = body;

    if (!merchant_id || !amount || !currency || !idempotency_key) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchant_id, amount, currency and idempotency_key are required.' } };
    }

    const attempt = await prisma.payment_attempts.create({
      data: {
        transaction_id: transaction_id || null,
        merchant_id,
        store_id: store_id || null,
        route_id: route_id || null,
        route_version_id: route_version_id || null,
        provider_account_id: provider_account_id || null,
        amount: Number(amount),
        currency,
        fee_policy_id: fee_policy_id || null,
        fee_amount: Number(fee_amount),
        net_amount: net_amount !== undefined ? Number(net_amount) : Number(amount) - Number(fee_amount),
        idempotency_key,
        status
      }
    });
    return { success: true, data: attempt };
  }

  /* ---------------------------------------------------------------
   * Platform billing orders
   * --------------------------------------------------------------- */

  static async listPlatformBillingOrders(req: AuthRequest) {
    const orders = await prisma.platform_billing_orders.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        rail: { select: { id: true, rail: true, is_active: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: orders };
  }

  static async createPlatformBillingOrder(req: AuthRequest, body: any) {
    const {
      merchant_id,
      rail_id,
      order_reference,
      amount,
      currency,
      entitlement_snapshot = {},
      idempotency_key,
      quote_expiry
    } = body;

    if (!merchant_id || !order_reference || !amount || !currency || !idempotency_key) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchant_id, order_reference, amount, currency and idempotency_key are required.' } };
    }

    const order = await prisma.platform_billing_orders.create({
      data: {
        merchant_id,
        rail_id: rail_id || null,
        order_reference,
        amount: Number(amount),
        currency,
        entitlement_snapshot,
        idempotency_key,
        state: 'created',
        quote_expiry: quote_expiry ? new Date(quote_expiry) : null
      },
      include: {
        merchant: { select: { id: true, email: true } },
        rail: { select: { id: true, rail: true } }
      }
    });
    return { success: true, data: order };
  }

  static async approvePlatformBillingOrder(req: AuthRequest, orderId: string, body: any) {
    const { evidence_ref } = body;
    const approverId = (req as AuthRequest).merchantId || (req as any).user?.id;

    const order = await prisma.platform_billing_orders.update({
      where: { id: orderId },
      data: {
        state: 'payment_verified',
        approved_by: approverId,
        approved_at: new Date(),
        evidence_ref: evidence_ref || null,
        updated_at: new Date()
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
    const cases = await prisma.risk_cases.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        store: { select: { id: true, storeCode: true } },
        approver: { select: { id: true, email: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: cases };
  }

  static async createRiskCase(req: AuthRequest, body: any) {
    const {
      merchant_id,
      store_id,
      transaction_id,
      case_type,
      amount,
      currency,
      reason,
      evidence = {},
      expiry,
      review_due
    } = body;

    if (!merchant_id || !case_type || !reason) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'merchant_id, case_type and reason are required.' } };
    }

    const riskCase = await prisma.risk_cases.create({
      data: {
        merchant_id,
        store_id: store_id || null,
        transaction_id: transaction_id || null,
        case_type,
        amount: amount || null,
        currency: currency || null,
        reason,
        evidence,
        expiry: expiry ? new Date(expiry) : null,
        review_due: review_due ? new Date(review_due) : null,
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

    const riskCase = await prisma.risk_cases.update({
      where: { id: caseId },
      data: {
        status,
        resolution: resolution || null,
        resolved_by: resolverId,
        resolved_at: new Date(),
        updated_at: new Date()
      }
    });
    return { success: true, data: riskCase };
  }

  /* ---------------------------------------------------------------
   * Merchant communications
   * --------------------------------------------------------------- */

  static async listMerchantCommunications(req: AuthRequest) {
    const communications = await prisma.merchant_communications.findMany({
      include: {
        creator: { select: { id: true, email: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: communications };
  }

  static async createMerchantCommunication(req: AuthRequest, body: any) {
    const {
      title,
      body: bodyText,
      type = 'notice',
      severity = 'info',
      cta_label,
      cta_url,
      placement = 'dashboard',
      start_at,
      end_at,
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

    const communication = await prisma.merchant_communications.create({
      data: {
        title,
        body: bodyText,
        type,
        severity,
        cta_label: cta_label || null,
        cta_url: cta_url || null,
        placement,
        start_at: start_at ? new Date(start_at) : new Date(),
        end_at: end_at ? new Date(end_at) : null,
        timezone,
        priority,
        audience,
        exclusions,
        frequency,
        dismissible,
        status,
        created_by: creatorId
      },
      include: {
        creator: { select: { id: true, email: true } }
      }
    });
    return { success: true, data: communication };
  }

  static async updateMerchantCommunicationStatus(req: AuthRequest, commId: string, body: any) {
    const { status } = body;
    const communication = await prisma.merchant_communications.update({
      where: { id: commId },
      data: { status, updated_at: new Date() }
    });
    return { success: true, data: communication };
  }
}

export default ControlPlaneService;
