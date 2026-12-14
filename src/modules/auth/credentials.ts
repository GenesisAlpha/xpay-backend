import jwt from 'jsonwebtoken';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../../core/env';

const TOKEN_TTL = '24h';
const MAX_BCRYPT_BYTES = 72;

export const normalizeEmail = (value: unknown): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

export const validEmail = (email: string): boolean =>
  email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export const validNewPassword = (value: unknown, minimum: number): value is string =>
  typeof value === 'string' && value.length >= minimum && Buffer.byteLength(value, 'utf8') <= MAX_BCRYPT_BYTES;

function passwordVersion(passwordHash: string): string {
  return createHmac('sha256', env.jwtSecret).update('xpay-session-password\0').update(passwordHash).digest('base64url');
}

export function issueSessionToken(id: string, role: string, passwordHash: string): string {
  return jwt.sign({ id, role, pv: passwordVersion(passwordHash) }, env.jwtSecret, { expiresIn: TOKEN_TTL, algorithm: 'HS256' });
}

type SessionClaims = jwt.JwtPayload & { id: string; pv: string };

export function verifySessionToken(token: unknown): SessionClaims | null {
  if (typeof token !== 'string' || !token) return null;
  try {
    const decoded = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] });
    if (typeof decoded !== 'string' && typeof decoded.id === 'string' && decoded.id
        && typeof decoded.pv === 'string' && !decoded.purpose) {
      return { ...decoded, id: decoded.id, pv: decoded.pv };
    }
  } catch {
    // Invalid and expired tokens get the same response from callers.
  }
  return null;
}

export function matchesSessionCredentials(claims: SessionClaims, passwordHash: string): boolean {
  const received = Buffer.from(claims.pv);
  const expected = Buffer.from(passwordVersion(passwordHash));
  return received.length === expected.length && timingSafeEqual(received, expected);
}
