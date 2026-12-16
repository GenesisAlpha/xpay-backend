import { NextFunction, Request, Response } from "express";

/**
 * CSRF protection middleware using double-submit cookie pattern.
 *
 * Applies to state-changing methods (POST, PUT, PATCH, DELETE) on public
 * endpoints. Authenticated endpoints (API key or JWT) are exempt because
 * the caller already proves possession of a secret.
 *
 * The client must send the same value in both:
 *   - Cookie: x-csrf-token
 *   - Header: X-CSRF-Token
 *
 * The server compares them and rejects if they differ or are missing.
 */

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// Public path prefixes that require CSRF protection on state-changing methods
const CSRF_PROTECTED_PREFIXES = [
  "/api/v1/auth",
  "/api/v1/checkout",
  "/api/v1/payments",
];

function isCsrfProtectedPath(path: string): boolean {
  return CSRF_PROTECTED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isAuthenticated(req: Request): boolean {
  // API key authentication
  if (req.headers["x-api-key"]) return true;
  // Bearer token authentication
  const auth = req.headers["authorization"];
  if (auth && auth.startsWith("Bearer ")) return true;
  return false;
}

export function csrfProtection(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Only protect state-changing methods
  if (!STATE_CHANGING_METHODS.has(req.method)) {
    return next();
  }

  // Only protect public paths
  if (!isCsrfProtectedPath(req.path)) {
    return next();
  }

  // Skip if already authenticated (API key or JWT)
  if (isAuthenticated(req)) {
    return next();
  }

  const cookieToken = req.cookies?.["x-csrf-token"];
  const headerToken = req.headers["x-csrf-token"];

  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    res.status(403).json({
      success: false,
      error: {
        code: "CSRF_TOKEN_MISMATCH",
        message: "CSRF token validation failed",
      },
    });
    return;
  }

  return next();
}

export function generateCsrfToken(req: Request, res: Response): string {
  const token =
    req.cookies?.["x-csrf-token"] ??
    require("crypto").randomBytes(32).toString("hex");

  res.cookie("x-csrf-token", token, {
    httpOnly: false, // client JS needs to read it
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 24 * 60 * 60 * 1000, // 24h
  });

  return token;
}
