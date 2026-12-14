import crypto from 'crypto';
import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../../../core/prisma';
import { resolveMerchantRole } from '../../../middleware/auth.middleware';
import { redactVault, tryDecryptCredentials } from '../../../core/utils/vault-crypto';
import { hashApiKey } from '../../../core/utils/api-key';
import { majorToMinor } from '../../../core/utils/currency-units';
import { releasePendingSettlements } from '../../finance/services/settlement-release.service';

const ALLOWED_MERCHANT_STATUSES = new Set(['active', 'pending', 'suspended', 'blocked']);
const ALLOWED_KYC_STATUSES = new Set(['not_submitted', 'pending', 'approved', 'rejected']);
const ALLOWED_STORE_STATUSES = new Set(['active', 'draft', 'suspended', 'disabled']);
const ALLOWED_TIERS = new Set(['TIER_A_PLATFORM', 'TIER_B_ENTERPRISE', 'TIER_C_STANDARD']);

const TIER_DEFAULT_FEE_RATES: Record<string, number> = {
  TIER_A_PLATFORM: 0.015,
  TIER_B_ENTERPRISE: 0.018,
  TIER_C_STANDARD: 0.02
};

const toNumber = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 100) / 100 : 0;
};

const toPositiveInt = (value: unknown, fallback: number, max = 100): number => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
};

const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const deriveFeeRate = (tier?: string | null): number =>
  TIER_DEFAULT_FEE_RATES[tier ?? 'TIER_C_STANDARD'] ?? 0.02;

const redactAdminGateway = (vault: {
  id: string;
  merchantId: string;
  storeId: string | null;
  provider: string;
  credentialsCipher: string;
  isActive: boolean;
  createdAt: Date;
  merchant?: { id: string; name: string; email: string } | null;
  store?: { id: string; storeCode: string; name: string } | null;
}) => {
  const base = redactVault(vault);
  const creds = tryDecryptCredentials(vault.credentialsCipher);
  const secretKey = typeof creds.secretKey === 'string' ? creds.secretKey.trim() : '';
  const keyMode = secretKey.startsWith('sk_live_')
    ? 'live'
    : secretKey.startsWith('sk_test_')
      ? 'test'
      : secretKey
        ? 'configured'
        : 'unconfigured';

  return {
    ...base,
    keyMode,
    hasPublicKey: Boolean(typeof creds.publicKey === 'string' && creds.publicKey.trim()),
    hasWebhookSecret: Boolean(typeof creds.webhookSecret === 'string' && creds.webhookSecret.trim()),
    merchant: vault.merchant ?? null,
    store: vault.store ?? null
  };
};

/*
 * GET /api/v1/admin/overview
 * Platform-wide KPIs: volume, fees, merchants, transactions, pending settlements, wallets.
 */
export const getOverview = async (_req: Request, res: Response) => {
  try {
    const [
      totalMerchants,
      activeMerchants,
      pendingKycMerchants,
      totalStores,
      txByStatus,
      txByCurrency,
      pendingSettlementAgg,
      walletAgg,
      activeGateways
    ] = await Promise.all([
      prisma.merchant.count(),
      prisma.merchant.count({ where: { status: 'active' } }),
      prisma.merchant.count({ where: { kycStatus: { in: ['pending', 'not_submitted'] } } }),
      prisma.store.count(),
      prisma.transaction.groupBy({
        by: ['status'],
        _count: { _all: true },
        _sum: { amount: true, fee: true }
      }),
      prisma.transaction.groupBy({
        by: ['currency'],
        where: { status: 'succeeded' },
        _count: { _all: true },
        _sum: { amount: true, fee: true }
      }),
      prisma.walletMovement.aggregate({
        where: { type: 'payment', direction: 'in', status: 'pendente' },
        _count: { _all: true },
        _sum: { amount: true }
      }),
      prisma.wallet.aggregate({
        _sum: { balance: true, available: true, reserved: true },
        _count: { _all: true }
      }),
      prisma.gatewayVault.count({ where: { isActive: true } })
    ]);

    const statusCounts: Record<string, number> = {
      total: 0,
      succeeded: 0,
      pending: 0,
      processing: 0,
      failed: 0,
      canceled: 0
    };

    let totalVolume = 0;
    let totalFees = 0;

    for (const row of txByStatus) {
      const count = row._count._all;
      statusCounts.total += count;
      statusCounts[row.status] = (statusCounts[row.status] ?? 0) + count;
      if (row.status === 'succeeded') {
        totalVolume += Number(row._sum.amount ?? 0);
        totalFees += Number(row._sum.fee ?? 0);
      }
    }

    totalVolume = toNumber(totalVolume);

    return res.status(200).json({
      success: true,
      data: {
        totalVolume,
        totalFees: toNumber(totalFees),
        activeMerchants,
        totalMerchants,
        pendingKycMerchants,
        totalStores,
        activeGateways,
        transactionCounts: statusCounts,
        pendingSettlements: {
          count: pendingSettlementAgg._count._all,
          amount: toNumber(pendingSettlementAgg._sum.amount)
        },
        walletsSummary: {
          count: walletAgg._count._all,
          totalBalance: toNumber(walletAgg._sum.balance),
          availableBalance: toNumber(walletAgg._sum.available),
          reservedBalance: toNumber(walletAgg._sum.reserved)
        },
        byCurrency: txByCurrency.map(item => ({
          currency: item.currency.toUpperCase(),
          count: item._count._all,
          volume: toNumber(Number(item._sum.amount ?? 0)),
          fees: toNumber(item._sum.fee)
        })),
        generatedAt: new Date().toISOString()
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_OVERVIEW_ERROR', message: error?.message || 'Erro ao carregar visão geral.' }
    });
  }
};

/*
 * GET /api/v1/admin/merchants
 * Paginated merchants list with filters: search, status, role, kycStatus.
 */
export const getMerchants = async (req: Request, res: Response) => {
  try {
    const page = toPositiveInt(req.query.page, 1, 1000);
    const limit = toPositiveInt(req.query.limit, 25, 100);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
    const kycStatus = typeof req.query.kycStatus === 'string' ? req.query.kycStatus.trim().toLowerCase() : '';
    const role = typeof req.query.role === 'string' ? req.query.role.trim().toUpperCase() : '';

    const where: Prisma.MerchantWhereInput = {};

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { company: { contains: search, mode: 'insensitive' } }
      ];
    }

    if (status && ALLOWED_MERCHANT_STATUSES.has(status)) {
      where.status = status;
    }

    if (kycStatus && ALLOWED_KYC_STATUSES.has(kycStatus)) {
      where.kycStatus = kycStatus;
    }

    if (role === 'ADMIN') {
      where.tier = 'TIER_A_PLATFORM';
    } else if (role === 'MERCHANT') {
      where.tier = { not: 'TIER_A_PLATFORM' };
    }

    const [total, merchants] = await Promise.all([
      prisma.merchant.count({ where }),
      prisma.merchant.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          email: true,
          name: true,
          company: true,
          tier: true,
          status: true,
          kycStatus: true,
          riskScore: true,
          createdAt: true,
          updatedAt: true,
          stores: {
            select: { id: true, storeCode: true, name: true, status: true, currency: true }
          },
          wallets: {
            select: { id: true, currency: true, balance: true, available: true, reserved: true }
          },
          _count: {
            select: { transactions: true, stores: true, gatewayVaults: true }
          }
        }
      })
    ]);

    const items = merchants.map(m => ({
      id: m.id,
      email: m.email,
      name: m.name,
      company: m.company,
      role: resolveMerchantRole(m.tier),
      tier: m.tier,
      feeRate: deriveFeeRate(m.tier),
      status: m.status,
      kycStatus: m.kycStatus,
      riskScore: m.riskScore,
      storesCount: m._count.stores,
      transactionsCount: m._count.transactions,
      gatewaysCount: m._count.gatewayVaults,
      stores: m.stores,
      wallets: m.wallets.map(w => ({
        id: w.id,
        currency: w.currency,
        balance: toNumber(w.balance),
        available: toNumber(w.available),
        reserved: toNumber(w.reserved)
      })),
      createdAt: m.createdAt,
      updatedAt: m.updatedAt
    }));

    return res.status(200).json({
      success: true,
      data: {
        items,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit))
        }
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_MERCHANTS_ERROR', message: error?.message || 'Erro ao listar merchants.' }
    });
  }
};

/*
 * GET /api/v1/admin/merchants/:id
 * Full merchant detail including stores, wallets, recent transactions, redacted gateways.
 */
export const getMerchantById = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Merchant ID inválido.' } });
  }

  try {
    const merchant = await prisma.merchant.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        company: true,
        tier: true,
        status: true,
        kycStatus: true,
        riskScore: true,
        createdAt: true,
        updatedAt: true,
        stores: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            storeCode: true,
            name: true,
            domain: true,
            status: true,
            revenue: true,
            currency: true,
            routingRules: true,
            createdAt: true
          }
        },
        wallets: {
          select: { id: true, currency: true, label: true, balance: true, available: true, reserved: true, type: true }
        },
        gatewayVaults: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            merchantId: true,
            storeId: true,
            provider: true,
            credentialsCipher: true,
            isActive: true,
            createdAt: true
          }
        },
        transactions: {
          orderBy: { createdAt: 'desc' },
          take: 15,
          select: {
            id: true,
            reference: true,
            amount: true,
            currency: true,
            fee: true,
            status: true,
            method: true,
            gateway: true,
            customerEmail: true,
            createdAt: true
          }
        }
      }
    });

    if (!merchant) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Merchant não encontrado.' } });
    }

    return res.status(200).json({
      success: true,
      data: {
        id: merchant.id,
        email: merchant.email,
        name: merchant.name,
        company: merchant.company,
        role: resolveMerchantRole(merchant.tier),
        tier: merchant.tier,
        feeRate: deriveFeeRate(merchant.tier),
        status: merchant.status,
        kycStatus: merchant.kycStatus,
        riskScore: merchant.riskScore,
        createdAt: merchant.createdAt,
        updatedAt: merchant.updatedAt,
        stores: merchant.stores.map(s => ({ ...s, revenue: toNumber(s.revenue) })),
        wallets: merchant.wallets.map(w => ({
          ...w,
          balance: toNumber(w.balance),
          available: toNumber(w.available),
          reserved: toNumber(w.reserved)
        })),
        gateways: merchant.gatewayVaults.map(v => redactAdminGateway(v)),
        recentTransactions: merchant.transactions.map(t => ({
          ...t,
          amountMinor: majorToMinor(Number(t.amount), t.currency),
          amount: toNumber(t.amount),
          fee: toNumber(t.fee)
        }))
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_MERCHANT_DETAIL_ERROR', message: error?.message || 'Erro ao carregar merchant.' }
    });
  }
};

/*
 * PATCH /api/v1/admin/merchants/:id
 * Update status, role (maps to tier), tier, kycStatus, riskScore, name, company.
 */
export const updateMerchant = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Merchant ID inválido.' } });
  }

  try {
    const body = req.body ?? {};
    const data: Prisma.MerchantUpdateInput = {};

    if (typeof body.status === 'string') {
      const normalized = body.status.trim().toLowerCase();
      if (!ALLOWED_MERCHANT_STATUSES.has(normalized)) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_STATUS', message: 'Status inválido.' } });
      }
      data.status = normalized;
    }

    if (typeof body.kycStatus === 'string') {
      const normalized = body.kycStatus.trim().toLowerCase();
      if (!ALLOWED_KYC_STATUSES.has(normalized)) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_KYC_STATUS', message: 'KYC status inválido.' } });
      }
      data.kycStatus = normalized;
    }

    if (typeof body.tier === 'string') {
      const normalized = body.tier.trim().toUpperCase();
      if (!ALLOWED_TIERS.has(normalized)) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_TIER', message: 'Tier inválido.' } });
      }
      data.tier = normalized;
    }

    if (typeof body.role === 'string') {
      const role = body.role.trim().toUpperCase();
      if (role === 'ADMIN') {
        data.tier = 'TIER_A_PLATFORM';
      } else if (role === 'MERCHANT') {
        data.tier = 'TIER_C_STANDARD';
      } else {
        return res.status(400).json({ success: false, error: { code: 'INVALID_ROLE', message: 'Role deve ser ADMIN ou MERCHANT.' } });
      }
    }

    if (body.riskScore !== undefined) {
      const risk = Number(body.riskScore);
      if (!Number.isInteger(risk) || risk < 0 || risk > 100) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_RISK_SCORE', message: 'riskScore deve ser inteiro entre 0 e 100.' } });
      }
      data.riskScore = risk;
    }

    if (typeof body.name === 'string' && body.name.trim()) {
      data.name = body.name.trim();
    }

    if (typeof body.company === 'string') {
      data.company = body.company.trim();
    }

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ success: false, error: { code: 'EMPTY_UPDATE', message: 'Nenhum campo válido para atualizar.' } });
    }

    const updated = await prisma.merchant.update({
      where: { id },
      data,
      select: {
        id: true,
        email: true,
        name: true,
        company: true,
        tier: true,
        status: true,
        kycStatus: true,
        riskScore: true,
        updatedAt: true
      }
    });

    return res.status(200).json({
      success: true,
      data: {
        ...updated,
        role: resolveMerchantRole(updated.tier),
        feeRate: deriveFeeRate(updated.tier)
      }
    });
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Merchant não encontrado.' } });
    }
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_MERCHANT_UPDATE_ERROR', message: error?.message || 'Erro ao atualizar merchant.' }
    });
  }
};

/*
 * POST /api/v1/admin/merchants/:id/status (backward compatible)
 */
export const updateMerchantStatus = async (req: Request, res: Response) => {
  req.body = { status: String(req.body?.status ?? 'active').toLowerCase() };
  return updateMerchant(req, res);
};

/*
 * PATCH /api/v1/admin/stores/:id
 */
export const updateStore = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Store ID inválido.' } });
  }

  try {
    const body = req.body ?? {};
    const data: Prisma.StoreUpdateInput = {};

    if (typeof body.status === 'string') {
      const status = body.status.trim().toLowerCase();
      if (!ALLOWED_STORE_STATUSES.has(status)) {
        return res.status(400).json({ success: false, error: { code: 'INVALID_STATUS', message: 'Status da store inválido.' } });
      }
      data.status = status;
    }

    if (typeof body.name === 'string' && body.name.trim()) {
      data.name = body.name.trim();
    }

    if (typeof body.currency === 'string' && /^[A-Z]{3}$/i.test(body.currency.trim())) {
      data.currency = body.currency.trim().toUpperCase();
    }

    if (body.routingRules && typeof body.routingRules === 'object') {
      data.routingRules = body.routingRules;
    }

    const updated = await prisma.store.update({
      where: { id },
      data,
      select: {
        id: true,
        merchantId: true,
        storeCode: true,
        name: true,
        status: true,
        currency: true,
        routingRules: true
      }
    });

    return res.status(200).json({ success: true, data: updated });
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Store não encontrada.' } });
    }
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_STORE_UPDATE_ERROR', message: error?.message || 'Erro ao atualizar store.' }
    });
  }
};

/*
 * GET /api/v1/admin/kyc
 */
export const getKycReviews = async (req: Request, res: Response) => {
  try {
    const kycStatus = typeof req.query.kycStatus === 'string' ? req.query.kycStatus.trim().toLowerCase() : '';
    const where: Prisma.MerchantWhereInput = kycStatus && ALLOWED_KYC_STATUSES.has(kycStatus)
      ? { kycStatus }
      : {};

    const merchants = await prisma.merchant.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        name: true,
        company: true,
        status: true,
        kycStatus: true,
        riskScore: true,
        createdAt: true
      }
    });

    return res.status(200).json({ success: true, data: merchants });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_KYC_ERROR', message: error?.message || 'Erro ao listar revisões KYC.' }
    });
  }
};

export const approveKyc = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Merchant ID inválido.' } });
  }
  try {
    const updated = await prisma.merchant.update({
      where: { id },
      data: { kycStatus: 'approved', status: 'active' },
      select: { id: true, email: true, status: true, kycStatus: true }
    });
    return res.status(200).json({ success: true, message: 'KYC aprovado.', data: updated });
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Merchant não encontrado.' } });
    }
    return res.status(500).json({ success: false, error: { code: 'ADMIN_KYC_APPROVE_ERROR', message: error?.message } });
  }
};

export const rejectKyc = async (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!isUuid(id)) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_ID', message: 'Merchant ID inválido.' } });
  }
  try {
    const updated = await prisma.merchant.update({
      where: { id },
      data: { kycStatus: 'rejected' },
      select: { id: true, email: true, status: true, kycStatus: true }
    });
    return res.status(200).json({ success: true, message: 'KYC rejeitado.', data: updated });
  } catch (error: any) {
    if (error?.code === 'P2025') {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Merchant não encontrado.' } });
    }
    return res.status(500).json({ success: false, error: { code: 'ADMIN_KYC_REJECT_ERROR', message: error?.message } });
  }
};

/*
 * GET /api/v1/admin/transactions
 * Global transactions across all merchants with filters.
 */
export const getTransactions = async (req: Request, res: Response) => {
  try {
    const page = toPositiveInt(req.query.page, 1, 1000);
    const limit = toPositiveInt(req.query.limit, 25, 100);
    const merchantId = typeof req.query.merchantId === 'string' ? req.query.merchantId.trim() : '';
    const storeId = typeof req.query.storeId === 'string' ? req.query.storeId.trim() : '';
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : '';
    const currency = typeof req.query.currency === 'string' ? req.query.currency.trim().toUpperCase() : '';
    const method = typeof req.query.method === 'string' ? req.query.method.trim().toLowerCase() : '';
    const gateway = typeof req.query.gateway === 'string' ? req.query.gateway.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : '';
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : '';

    const where: Prisma.TransactionWhereInput = {};

    if (merchantId && isUuid(merchantId)) where.merchantId = merchantId;
    if (storeId && isUuid(storeId)) where.storeId = storeId;
    if (status) where.status = status;
    if (currency) where.currency = { equals: currency, mode: 'insensitive' };
    if (method) where.method = { equals: method, mode: 'insensitive' };
    if (gateway) where.gateway = { contains: gateway, mode: 'insensitive' };

    if (search) {
      where.OR = [
        { reference: { contains: search, mode: 'insensitive' } },
        { customerEmail: { contains: search, mode: 'insensitive' } },
        { customer: { contains: search, mode: 'insensitive' } },
        { providerId: { contains: search, mode: 'insensitive' } }
      ];
    }

    if (from || to) {
      where.createdAt = {};
      if (from && !Number.isNaN(Date.parse(from))) where.createdAt.gte = new Date(from);
      if (to && !Number.isNaN(Date.parse(to))) where.createdAt.lte = new Date(to);
    }

    const [total, transactions] = await Promise.all([
      prisma.transaction.count({ where }),
      prisma.transaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          merchantId: true,
          storeId: true,
          providerId: true,
          reference: true,
          customer: true,
          customerEmail: true,
          amount: true,
          currency: true,
          fee: true,
          status: true,
          method: true,
          country: true,
          gateway: true,
          riskScore: true,
          createdAt: true,
          merchant: { select: { id: true, name: true, email: true } },
          store: { select: { id: true, storeCode: true, name: true } }
        }
      })
    ]);

    return res.status(200).json({
      success: true,
      data: {
        items: transactions.map(t => ({
          ...t,
          amountMinor: majorToMinor(Number(t.amount), t.currency),
          amount: toNumber(t.amount),
          fee: toNumber(t.fee)
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit))
        }
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_TRANSACTIONS_ERROR', message: error?.message || 'Erro ao listar transações globais.' }
    });
  }
};

/*
 * GET /api/v1/admin/wallets & GET /api/v1/admin/treasury/overview
 */
export const getWallets = async (req: Request, res: Response) => {
  try {
    const currency = typeof req.query.currency === 'string' ? req.query.currency.trim().toUpperCase() : '';
    const merchantId = typeof req.query.merchantId === 'string' ? req.query.merchantId.trim() : '';

    const where: Prisma.WalletWhereInput = {};
    if (currency) where.currency = currency;
    if (merchantId && isUuid(merchantId)) where.merchantId = merchantId;

    const [wallets, pendingByWallet] = await Promise.all([
      prisma.wallet.findMany({
        where,
        orderBy: [{ balance: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          merchantId: true,
          currency: true,
          label: true,
          balance: true,
          available: true,
          reserved: true,
          type: true,
          createdAt: true,
          merchant: { select: { id: true, name: true, email: true, status: true } }
        }
      }),
      prisma.walletMovement.groupBy({
        by: ['walletId'],
        where: { type: 'payment', direction: 'in', status: 'pendente' },
        _count: { _all: true },
        _sum: { amount: true }
      })
    ]);

    const pendingMap = new Map(
      pendingByWallet.map(row => [
        row.walletId,
        { count: row._count._all, amount: toNumber(row._sum.amount) }
      ])
    );

    let totalBalance = 0;
    let availableBalance = 0;
    let reservedBalance = 0;
    let pendingSettlementAmount = 0;

    const items = wallets.map(w => {
      const balance = toNumber(w.balance);
      const available = toNumber(w.available);
      const reserved = toNumber(w.reserved);
      const pending = pendingMap.get(w.id) ?? { count: 0, amount: 0 };

      totalBalance += balance;
      availableBalance += available;
      reservedBalance += reserved;
      pendingSettlementAmount += pending.amount;

      return {
        id: w.id,
        merchantId: w.merchantId,
        merchant: w.merchant,
        currency: w.currency,
        label: w.label,
        type: w.type,
        balance,
        available,
        reserved,
        pendingSettlementCount: pending.count,
        pendingSettlementAmount: pending.amount,
        createdAt: w.createdAt
      };
    });

    return res.status(200).json({
      success: true,
      data: {
        totalBalance: toNumber(totalBalance),
        availableBalance: toNumber(availableBalance),
        reservedBalance: toNumber(reservedBalance),
        pendingSettlementAmount: toNumber(pendingSettlementAmount),
        wallets: items
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_WALLETS_ERROR', message: error?.message || 'Erro ao listar carteiras.' }
    });
  }
};

export const getTreasuryOverview = getWallets;

/*
 * GET /api/v1/admin/settlements
 */
export const getSettlements = async (req: Request, res: Response) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'pendente';
    const merchantId = typeof req.query.merchantId === 'string' ? req.query.merchantId.trim() : '';
    const currency = typeof req.query.currency === 'string' ? req.query.currency.trim().toUpperCase() : '';
    const limit = toPositiveInt(req.query.limit, 50, 200);

    const where: Prisma.WalletMovementWhereInput = {
      type: 'payment',
      direction: 'in'
    };

    if (status && status !== 'all') where.status = status;
    if (merchantId && isUuid(merchantId)) where.merchantId = merchantId;
    if (currency) where.currency = currency;

    const movements = await prisma.walletMovement.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        walletId: true,
        merchantId: true,
        currency: true,
        type: true,
        direction: true,
        amount: true,
        status: true,
        reference: true,
        metadata: true,
        createdAt: true,
        wallet: {
          select: {
            id: true,
            currency: true,
            merchant: { select: { id: true, name: true, email: true } }
          }
        }
      }
    });

    return res.status(200).json({
      success: true,
      data: {
        items: movements.map(m => ({
          id: m.id,
          walletId: m.walletId,
          merchantId: m.merchantId,
          merchant: m.wallet?.merchant ?? null,
          currency: m.currency,
          amount: toNumber(m.amount),
          status: m.status,
          reference: m.reference,
          metadata: m.metadata,
          createdAt: m.createdAt
        })),
        totalAmount: toNumber(movements.reduce((acc, m) => acc + Number(m.amount), 0))
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_SETTLEMENTS_ERROR', message: error?.message || 'Erro ao listar liquidações.' }
    });
  }
};

/*
 * POST /api/v1/admin/settlements/release
 * Manually releases pending payment movements into wallet.available atomically.
 * Body: { movementIds?: string[], walletId?: string, merchantId?: string }
 */
export const releaseSettlements = async (req: Request, res: Response) => {
  try {
    const body = req.body ?? {};
    const movementIds: string[] = Array.isArray(body.movementIds)
      ? body.movementIds.filter((v: unknown) => typeof v === 'string' && isUuid(v))
      : [];
    const walletId = typeof body.walletId === 'string' && isUuid(body.walletId) ? body.walletId : undefined;
    const merchantId = typeof body.merchantId === 'string' && isUuid(body.merchantId) ? body.merchantId : undefined;

    if (movementIds.length === 0 && !walletId && !merchantId) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'BAD_REQUEST',
          message: 'Informe movementIds, walletId ou merchantId para liberar liquidações.'
        }
      });
    }

    const result = await releasePendingSettlements({ movementIds, walletId, merchantId });

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_SETTLEMENT_RELEASE_ERROR', message: error?.message || 'Erro ao liberar liquidações.' }
    });
  }
};

/*
 * GET /api/v1/admin/gateways
 * Platform-wide gateway configurations — ALWAYS redacted, never leaks secrets.
 */
export const getGateways = async (_req: Request, res: Response) => {
  try {
    const vaults = await prisma.gatewayVault.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        merchantId: true,
        storeId: true,
        provider: true,
        credentialsCipher: true,
        isActive: true,
        createdAt: true,
        merchant: { select: { id: true, name: true, email: true } },
        store: { select: { id: true, storeCode: true, name: true } }
      }
    });

    return res.status(200).json({
      success: true,
      data: {
        items: vaults.map(v => redactAdminGateway(v)),
        total: vaults.length,
        activeCount: vaults.filter(v => v.isActive).length
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_GATEWAYS_ERROR', message: error?.message || 'Erro ao listar gateways.' }
    });
  }
};

/*
 * GET /api/v1/admin/revenue (backward compatible alias of overview revenue metrics)
 */
export const getRevenue = async (_req: Request, res: Response) => {
  try {
    const grouped = await prisma.transaction.groupBy({
      by: ['currency'],
      where: { status: 'succeeded' },
      _count: { _all: true },
      _sum: { amount: true, fee: true }
    });

    const totalFees = grouped.reduce((acc, g) => acc + Number(g._sum.fee ?? 0), 0);
    const totalVolume = grouped.reduce((acc, g) => acc + Number(g._sum.amount ?? 0), 0);

    return res.status(200).json({
      success: true,
      data: {
        total: toNumber(totalFees),
        totalVolume: toNumber(totalVolume),
        metrics: grouped.map(g => ({
          currency: g.currency.toUpperCase(),
          count: g._count._all,
          volume: toNumber(Number(g._sum.amount ?? 0)),
          fees: toNumber(g._sum.fee)
        }))
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_REVENUE_ERROR', message: error?.message || 'Erro ao carregar receitas.' }
    });
  }
};

/*
 * GET /api/v1/admin/health
 */
export const getHealth = async (_req: Request, res: Response) => {
  const startedAt = Date.now();
  let dbStatus: 'up' | 'down' = 'up';
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    dbStatus = 'down';
  }

  return res.status(dbStatus === 'up' ? 200 : 503).json({
    success: true,
    data: {
      status: dbStatus === 'up' ? 'ONLINE' : 'DEGRADED',
      engine: 'XPay',
      database: { status: dbStatus, latencyMs: Date.now() - startedAt },
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString()
    }
  });
};

/*
 * POST /api/v1/admin/keys/generate
 * Generates a real hashed API key for a store (only returns plaintext once).
 */
export const generateApiKey = async (req: Request, res: Response) => {
  try {
    const storeId = typeof req.body?.storeId === 'string' ? req.body.storeId.trim() : '';
    const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : 'Admin Generated Key';
    const environment = req.body?.environment === 'live' ? 'live' : 'test';
    const scopes = Array.isArray(req.body?.scopes) && req.body.scopes.length > 0
      ? req.body.scopes.map((s: unknown) => String(s))
      : ['payments:write', 'payments:read'];

    if (!storeId || !isUuid(storeId)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_STORE_ID', message: 'storeId válido é obrigatório.' }
      });
    }

    const rawKey = `xp_${environment}_${crypto.randomBytes(24).toString('hex')}`;
    const keyHash = hashApiKey(rawKey);
    const keyPrefix = rawKey.slice(0, 14);

    const created = await prisma.apiKey.create({
      data: { storeId, name, keyHash, keyPrefix, scopes, environment },
      select: { id: true, storeId: true, name: true, keyPrefix: true, environment: true, scopes: true, createdAt: true }
    });

    return res.status(201).json({
      success: true,
      data: {
        ...created,
        key: rawKey
      }
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      error: { code: 'ADMIN_KEY_GENERATE_ERROR', message: error?.message || 'Erro ao gerar API key.' }
    });
  }
};
