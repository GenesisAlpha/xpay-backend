import { Request, Response } from 'express';
import type { Merchant } from '@prisma/client';
import bcrypt from 'bcryptjs';
import prisma from '../../../core/prisma';
import { resolveMerchantRole, type AuthRequest } from '../../../middleware/auth.middleware';
import { issueSessionToken, matchesSessionCredentials, normalizeEmail, validEmail, validNewPassword, verifySessionToken } from '../credentials';

const serializeMerchant = (merchant: Merchant) => ({
  id: merchant.id,
  name: merchant.name,
  email: merchant.email,
  role: resolveMerchantRole(merchant.tier),
  tier: merchant.tier,
  status: merchant.status,
  kycStatus: merchant.kycStatus,
  mustChangePassword: merchant.mustChangePassword
});

const session = (merchant: Merchant) => ({
  token: issueSessionToken(merchant.id, resolveMerchantRole(merchant.tier), merchant.passwordHash),
  merchant: serializeMerchant(merchant)
});

const unauthorized = (res: Response) => res.status(401).json({
  success: false,
  error: { code: 'UNAUTHORIZED', message: 'Credenciais inválidas ou sessão expirada.' }
});

const unavailable = (res: Response) => res.status(503).json({
  success: false,
  error: { code: 'AUTH_UNAVAILABLE', message: 'Não foi possível concluir a operação. Tente novamente.' }
});

const duplicateRegistration = (res: Response) => res.status(400).json({
  success: false,
  error: { code: 'CONFLICT', message: 'Não foi possível registar este endereço.' }
});

async function findLoginMerchant(email: string, normalized: string) {
  const exact = await prisma.merchant.findUnique({ where: { email } });
  if (exact) return exact;
  const matches = await prisma.merchant.findMany({
    where: { email: { equals: normalized, mode: 'insensitive' } },
    take: 2
  });
  return matches.length === 1 ? matches[0] : null;
}

export const login = async (req: Request, res: Response) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
  const password: unknown = req.body?.password;
  const normalized = normalizeEmail(email);
  if (!validEmail(normalized) || typeof password !== 'string' || !password) return unauthorized(res);

  try {
    const merchant = await findLoginMerchant(email, normalized);
    if (!merchant || merchant.status !== 'active' || !(await bcrypt.compare(password, merchant.passwordHash))) {
      return unauthorized(res);
    }

    return res.json({ success: true, data: session(merchant) });
  } catch {
    return unavailable(res);
  }
};

/* API v3.1 renews an existing 24-hour JWT in place. */
export const refresh = async (req: Request, res: Response) => {
  const decoded = verifySessionToken(req.body?.refreshToken);
  if (!decoded) return unauthorized(res);

  try {
    const merchant = await prisma.merchant.findUnique({ where: { id: decoded.id } });
    if (!merchant || merchant.status !== 'active' || !matchesSessionCredentials(decoded, merchant.passwordHash)) return unauthorized(res);

    return res.json({ success: true, data: session(merchant) });
  } catch {
    return unavailable(res);
  }
};

export const register = async (req: Request, res: Response) => {
  const email = normalizeEmail(req.body?.email);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const companyName = typeof req.body?.companyName === 'string' ? req.body.companyName.trim() : '';
  const password: unknown = req.body?.password;

  if (!validEmail(email) || name.length < 2 || name.length > 100 || companyName.length > 120) {
    return res.status(400).json({
      success: false,
      error: { code: 'BAD_REQUEST', message: 'Informe um nome, e-mail e dados de organização válidos.' }
    });
  }

  if (!validNewPassword(password, 8)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_PASSWORD', message: 'A senha deve ter pelo menos 8 caracteres e no máximo 72 bytes em UTF-8.' }
    });
  }

  try {
    const existingMerchant = await prisma.merchant.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true }
    });
    if (existingMerchant) return duplicateRegistration(res);

    const passwordHash = await bcrypt.hash(password, 12);
    const merchant = await prisma.$transaction(async (tx) => {
      const newMerchant = await tx.merchant.create({
        data: { email, name, company: companyName, passwordHash, status: 'active' }
      });

      await tx.wallet.create({
        data: { merchantId: newMerchant.id, currency: 'EUR', label: 'Conta Principal (EUR)', type: 'fiat' }
      });

      return newMerchant;
    });

    return res.status(201).json({ success: true, data: session(merchant) });
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2002') return duplicateRegistration(res);
    return unavailable(res);
  }
};

export const me = async (req: AuthRequest, res: Response) => {
  const merchantId = req.user?.id;
  if (!merchantId) return unauthorized(res);

  try {
    const merchant = await prisma.merchant.findUnique({ where: { id: merchantId } });
    if (!merchant || merchant.status !== 'active') return unauthorized(res);

    return res.json({ success: true, data: { merchant: serializeMerchant(merchant) } });
  } catch {
    return unavailable(res);
  }
};

export const changePassword = async (req: AuthRequest, res: Response) => {
  const merchantId = req.user?.id;
  if (!merchantId) return unauthorized(res);

  const currentPassword: unknown = req.body?.currentPassword;
  const newPassword: unknown = req.body?.newPassword;

  if (typeof currentPassword !== 'string' || !currentPassword || !validNewPassword(newPassword, 10)) {
    return res.status(400).json({
      success: false,
      error: { code: 'INVALID_PASSWORD', message: 'Informe a senha atual e uma nova senha com pelo menos 10 caracteres e no máximo 72 bytes em UTF-8.' }
    });
  }

  if (currentPassword === newPassword) {
    return res.status(400).json({
      success: false,
      error: { code: 'SAME_PASSWORD', message: 'A nova senha deve ser diferente da atual.' }
    });
  }

  try {
    const merchant = await prisma.merchant.findUnique({ where: { id: merchantId } });
    if (!merchant || merchant.status !== 'active') return unauthorized(res);
    if (!(await bcrypt.compare(currentPassword, merchant.passwordHash))) {
      return res.status(401).json({
        success: false,
        error: { code: 'INVALID_CURRENT_PASSWORD', message: 'Senha atual incorreta.' }
      });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    const updated = await prisma.merchant.updateMany({
      where: { id: merchant.id, passwordHash: merchant.passwordHash, status: 'active' },
      data: { passwordHash, mustChangePassword: false }
    });
    if (updated.count !== 1) return unauthorized(res);

    return res.json({
      success: true,
      data: { ...session({ ...merchant, passwordHash, mustChangePassword: false }), message: 'Senha atualizada com sucesso.' }
    });
  } catch {
    return unavailable(res);
  }
};

export const logout = (_req: Request, res: Response) => res.json({ success: true, data: { message: 'Sessão terminada.' } });
