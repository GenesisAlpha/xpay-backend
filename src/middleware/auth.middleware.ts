import { Request, Response, NextFunction } from 'express';
import prisma from '../core/prisma';
import { matchesSessionCredentials, verifySessionToken } from '../modules/auth/credentials';

export interface AuthRequest extends Request {
  user?: any;
  merchantId?: string;
}

export const resolveMerchantRole = (tier?: string | null): 'ADMIN' | 'MERCHANT' =>
  tier === 'TIER_A_PLATFORM' ? 'ADMIN' : 'MERCHANT';

type ActiveMerchant = { id: string; email: string; tier: string; mustChangePassword: boolean };
const verifiedMerchants = new WeakMap<Request, ActiveMerchant>();

async function authenticate(request: AuthRequest, res: Response, next: NextFunction, allowPendingPassword: boolean) {
  const header = request.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
  const decoded = verifySessionToken(token);
  if (!decoded) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' }
    });
  }

  let merchant = verifiedMerchants.get(request);
  try {
    if (!merchant) {
      const current = await prisma.merchant.findUnique({
        where: { id: decoded.id },
        select: { id: true, email: true, tier: true, status: true, mustChangePassword: true, passwordHash: true }
      });
      if (!current || current.status !== 'active' || !matchesSessionCredentials(decoded, current.passwordHash)) {
        return res.status(401).json({
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sessão inválida ou expirada.' }
        });
      }
      const { id, email, tier, mustChangePassword } = current;
      merchant = { id, email, tier, mustChangePassword };
      verifiedMerchants.set(request, merchant);
    }
  } catch {
    return res.status(503).json({
      success: false,
      error: { code: 'AUTH_UNAVAILABLE', message: 'Não foi possível verificar a sessão. Tente novamente.' }
    });
  }

  if (merchant.mustChangePassword && !allowPendingPassword) {
    return res.status(403).json({
      success: false,
      error: { code: 'PASSWORD_CHANGE_REQUIRED', message: 'Atualize a senha provisória antes de continuar.' }
    });
  }

  request.user = { ...merchant, role: resolveMerchantRole(merchant.tier) };
  request.merchantId = merchant.id;
  next();
}

export const authMiddleware = (req: Request, res: Response, next: NextFunction) =>
  authenticate(req, res, next, false);

export const authForPasswordManagement = (req: Request, res: Response, next: NextFunction) =>
  authenticate(req, res, next, true);

export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
  const merchant = verifiedMerchants.get(req);
  if (!merchant) {
    return res.status(401).json({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Autenticação obrigatória.' }
    });
  }

  if (merchant.mustChangePassword || resolveMerchantRole(merchant.tier) !== 'ADMIN') {
    return res.status(403).json({
      success: false,
      error: { code: 'FORBIDDEN', message: 'Acesso restrito a administradores da plataforma.' }
    });
  }

  next();
};
