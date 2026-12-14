import prisma from '../../core/prisma';
import { AuthRequest } from '../../middleware/auth.middleware';

/**
 * Commercial Service — XPAY commercial billing, licenses and communications.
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

    const scopes = await prisma.license_scopes.findMany({
      where: { merchant_id: merchantId },
      include: {
        store: { select: { id: true, storeCode: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: scopes };
  }

  static async getLicenseScope(req: AuthRequest, scopeId: string) {
    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    const scope = await prisma.license_scopes.findFirst({
      where: { id: scopeId, merchant_id: merchantId },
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

    const orders = await prisma.platform_billing_orders.findMany({
      where: { merchant_id: merchantId },
      include: {
        rail: { select: { id: true, rail: true, is_active: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: orders };
  }

  static async createBillingOrder(req: AuthRequest, body: any) {
    const merchantId = (req as AuthRequest).merchantId || (req as any).user?.id;
    if (!merchantId) {
      return { success: false, error: { code: 'UNAUTHORIZED', message: 'Merchant not authenticated.' } };
    }

    const {
      rail_id,
      order_reference,
      amount,
      currency,
      entitlement_snapshot = {},
      idempotency_key,
      quote_expiry
    } = body;

    if (!order_reference || !amount || !currency || !idempotency_key) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'order_reference, amount, currency and idempotency_key are required.' } };
    }

    const order = await prisma.platform_billing_orders.create({
      data: {
        merchant_id: merchantId,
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
        rail: { select: { id: true, rail: true, is_active: true } }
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

    const order = await prisma.platform_billing_orders.findFirst({
      where: { id: orderId, merchant_id: merchantId }
    });
    if (!order) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'Billing order not found.' } };
    }

    if (order.state !== 'created' && order.state !== 'awaiting_payment') {
      return { success: false, error: { code: 'BAD_REQUEST', message: `Cannot declare payment in state ${order.state}.` } };
    }

    const updated = await prisma.platform_billing_orders.update({
      where: { id: orderId },
      data: {
        state: 'payment_declared',
        payment_declared_at: new Date(),
        updated_at: new Date()
      }
    });
    return { success: true, data: updated };
  }

  /* ---------------------------------------------------------------
   * Admin: license scopes (all merchants)
   * --------------------------------------------------------------- */

  static async adminListLicenseScopes(req: AuthRequest) {
    const scopes = await prisma.license_scopes.findMany({
      include: {
        merchant: { select: { id: true, email: true, tier: true } },
        store: { select: { id: true, storeCode: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: scopes };
  }

  static async adminCreateLicenseScope(req: AuthRequest, body: any) {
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

  static async adminUpdateLicenseScope(req: AuthRequest, scopeId: string, body: any) {
    const { status, tier, routes, methods, currencies, valid_until, grant_type, price_cents, currency } = body;
    const scope = await prisma.license_scopes.update({
      where: { id: scopeId },
      data: {
        ...(status !== undefined ? { status } : {}),
        ...(tier !== undefined ? { tier } : {}),
        ...(routes !== undefined ? { routes } : {}),
        ...(methods !== undefined ? { methods } : {}),
        ...(currencies !== undefined ? { currencies } : {}),
        ...(valid_until !== undefined ? { valid_until: new Date(valid_until) } : {}),
        ...(grant_type !== undefined ? { grant_type } : {}),
        ...(price_cents !== undefined ? { price_cents } : {}),
        ...(currency !== undefined ? { currency } : {}),
        updated_at: new Date()
      }
    });
    return { success: true, data: scope };
  }

  /* ---------------------------------------------------------------
   * Admin: platform billing orders (all)
   * --------------------------------------------------------------- */

  static async adminListBillingOrders(req: AuthRequest) {
    const orders = await prisma.platform_billing_orders.findMany({
      include: {
        merchant: { select: { id: true, email: true } },
        rail: { select: { id: true, rail: true, is_active: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: orders };
  }

  static async adminApproveBillingOrder(req: AuthRequest, orderId: string, body: any) {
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

  static async adminGrantLicenseFromOrder(req: AuthRequest, orderId: string) {
    const order = await prisma.platform_billing_orders.findUnique({
      where: { id: orderId },
      include: { merchant: true }
    });
    if (!order) {
      return { success: false, error: { code: 'NOT_FOUND', message: 'Billing order not found.' } };
    }

    if (order.state !== 'payment_verified') {
      return { success: false, error: { code: 'BAD_REQUEST', message: `Order is not payment_verified (current: ${order.state}).` } };
    }

    const snapshot = order.entitlement_snapshot as any || {};
    const license = await prisma.license_scopes.create({
      data: {
        merchant_id: order.merchant_id,
        store_id: snapshot.store_id || null,
        routes: snapshot.routes || [],
        methods: snapshot.methods || [],
        currencies: snapshot.currencies || [],
        tier: snapshot.tier || 'starter',
        status: 'active',
        grant_type: 'paid',
        price_cents: order.amount,
        currency: order.currency,
        terms_version: snapshot.terms_version || null,
        valid_from: new Date(),
        valid_until: snapshot.valid_until ? new Date(snapshot.valid_until) : null
      }
    });

    const updated = await prisma.platform_billing_orders.update({
      where: { id: orderId },
      data: { state: 'active', updated_at: new Date() }
    });

    return { success: true, data: { license, order: updated } };
  }

  /* ---------------------------------------------------------------
   * Admin: billing rails
   * --------------------------------------------------------------- */

  static async adminListBillingRails(req: AuthRequest) {
    const rails = await prisma.platform_billing_rails.findMany({
      orderBy: { created_at: 'asc' }
    });
    return { success: true, data: rails };
  }

  static async adminCreateBillingRail(req: AuthRequest, body: any) {
    const { rail, beneficiary_ref, config_json = {}, is_active = true } = body;

    if (!rail || !beneficiary_ref) {
      return { success: false, error: { code: 'BAD_REQUEST', message: 'rail and beneficiary_ref are required.' } };
    }

    const railRecord = await prisma.platform_billing_rails.create({
      data: { rail, beneficiary_ref, config_json, is_active }
    });
    return { success: true, data: railRecord };
  }

  /* ---------------------------------------------------------------
   * Admin: risk cases (commercial risk)
   * --------------------------------------------------------------- */

  static async adminListRiskCases(req: AuthRequest) {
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

  static async adminCreateRiskCase(req: AuthRequest, body: any) {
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

  static async adminResolveRiskCase(req: AuthRequest, caseId: string, body: any) {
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
   * Admin: merchant communications
   * --------------------------------------------------------------- */

  static async adminListMerchantCommunications(req: AuthRequest) {
    const communications = await prisma.merchant_communications.findMany({
      include: {
        creator: { select: { id: true, email: true } }
      },
      orderBy: { created_at: 'desc' }
    });
    return { success: true, data: communications };
  }

  static async adminCreateMerchantCommunication(req: AuthRequest, body: any) {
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

  static async adminUpdateMerchantCommunicationStatus(req: AuthRequest, commId: string, body: any) {
    const { status } = body;
    const communication = await prisma.merchant_communications.update({
      where: { id: commId },
      data: { status, updated_at: new Date() }
    });
    return { success: true, data: communication };
  }

  /* ---------------------------------------------------------------
   * Fee calculation helper (all-inclusive XPAY fee)
   * --------------------------------------------------------------- */

  static async calculateFee({
    merchant_id,
    store_id,
    route_id,
    method,
    currency,
    amount,
    flow = 'transaction'
  }: {
    merchant_id: string;
    store_id?: string;
    route_id?: string;
    method?: string;
    currency?: string;
    amount: number;
    flow?: string;
  }) {
    // Resolve the applicable fee policy (most specific match wins)
    const policies = await prisma.fee_policies.findMany({
      where: {
        merchant_id,
        ...(store_id ? { store_id } : {}),
        ...(route_id ? { route_id } : {}),
        ...(method ? { method } : {}),
        ...(currency ? { currency } : {}),
        flow,
        effective_from: { lte: new Date() },
        ...(typeof currency !== 'undefined' ? { currency } : {}),
        OR: [
          { effective_until: null },
          { effective_until: { gte: new Date() } }
        ]
      },
      orderBy: [
        { store_id: store_id ? 'desc' : 'asc' },
        { route_id: route_id ? 'desc' : 'asc' },
        { method: method ? 'desc' : 'asc' },
        { currency: currency ? 'desc' : 'asc' },
        { effective_from: 'desc' }
      ],
      take: 1
    });

    if (policies.length === 0) {
      return {
        success: true,
        data: {
          fee_amount: 0,
          net_amount: amount,
          fee_policy_id: null,
          percent_bps: 0,
          fixed_minor_amount: 0
        }
      };
    }

    const policy = policies[0];
    const percentFee = (amount * policy.percent_bps) / 10000;
    const fixedFee = policy.fixed_minor_amount / 100;
    let feeAmount = percentFee + fixedFee;

    if (policy.min_fee_minor_amount !== null && feeAmount < policy.min_fee_minor_amount / 100) {
      feeAmount = policy.min_fee_minor_amount / 100;
    }
    if (policy.max_fee_minor_amount !== null && feeAmount > policy.max_fee_minor_amount / 100) {
      feeAmount = policy.max_fee_minor_amount / 100;
    }

    feeAmount = Math.round(feeAmount * 100) / 100;
    const netAmount = Math.round((amount - feeAmount) * 100) / 100;

    return {
      success: true,
      data: {
        fee_amount: feeAmount,
        net_amount: netAmount,
        fee_policy_id: policy.id,
        percent_bps: policy.percent_bps,
        fixed_minor_amount: policy.fixed_minor_amount
      }
    };
  }
}

export default Exec001CommercialService;
