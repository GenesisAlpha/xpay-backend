import type { Request, Response } from 'express';
import { z } from 'zod';
import { env } from '../../../core/env';
import type { AuthRequest } from '../../../middleware/auth.middleware';
import {
  createPaymentLinkInput,
  editPaymentLinkInput,
  paymentLinkCode,
  redeemPaymentLinkInput,
  redemptionKey
} from '../services/payment-link-policy';
import {
  createPaymentLink,
  describePublicPaymentLink,
  editPaymentLink,
  listPaymentLinks,
  presentManagedLink,
  redeemPaymentLink
} from '../services/payment-link.service';

function fail(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ success: false, error: { code, message } });
}

function checkoutBase() {
  const enabled = process.env.XPAYMENTS_PAYMENT_LINKS_ENABLED ?? (env.isProduction ? 'false' : 'true');
  if (enabled !== 'true') return null;
  try {
    const url = new URL(env.checkoutBaseUrl);
    if (url.protocol !== 'https:' && (env.isProduction || url.protocol !== 'http:')) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function unavailable(res: Response) {
  return fail(res, 503, 'PAYMENT_LINKS_UNAVAILABLE', 'Payment links are unavailable.');
}

const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50)
});

export async function getPaymentLinks(req: AuthRequest, res: Response) {
  const merchantId = req.merchantId;
  if (!merchantId) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required.');
  const base = checkoutBase();
  if (!base) return unavailable(res);

  const query = listQuery.safeParse(req.query);
  if (!query.success) return fail(res, 400, 'INVALID_PAGINATION', 'Use a valid page and limit.');
  const { page, limit } = query.data;
  const [links, total] = await listPaymentLinks(merchantId, page, limit);
  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({
    success: true,
    data: { items: links.map(link => presentManagedLink(link, base)), total, page, limit }
  });
}

export async function postPaymentLink(req: AuthRequest, res: Response) {
  const merchantId = req.merchantId;
  if (!merchantId) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required.');
  const base = checkoutBase();
  if (!base) return unavailable(res);

  const input = createPaymentLinkInput.safeParse(req.body);
  if (!input.success) return fail(res, 400, 'INVALID_PAYMENT_LINK', 'Check store, pricing and expiration fields.');
  const link = await createPaymentLink(merchantId, input.data);
  if (!link) return fail(res, 404, 'STORE_UNAVAILABLE', 'The selected store is unavailable.');
  if (link === 'currency_mismatch') return fail(res, 409, 'STORE_CURRENCY_MISMATCH', 'Use the currency configured for the store.');
  return res.status(201).json({ success: true, data: presentManagedLink(link, base) });
}

export async function patchPaymentLink(req: AuthRequest, res: Response) {
  const merchantId = req.merchantId;
  if (!merchantId) return fail(res, 401, 'UNAUTHORIZED', 'Authentication required.');
  const base = checkoutBase();
  if (!base) return unavailable(res);

  const id = z.uuid().safeParse(req.params.id);
  const input = editPaymentLinkInput.safeParse(req.body);
  if (!id.success || !input.success) return fail(res, 400, 'INVALID_PAYMENT_LINK', 'Check the link and editable fields.');

  const link = await editPaymentLink(merchantId, id.data, input.data);
  if (!link) return fail(res, 404, 'LINK_NOT_FOUND', 'Payment link not found.');
  return res.json({ success: true, data: presentManagedLink(link, base) });
}

export async function getPublicPaymentLink(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!checkoutBase()) return unavailable(res);

  const code = paymentLinkCode.safeParse(req.params.code);
  const link = code.success ? await describePublicPaymentLink(code.data) : null;
  if (!link) return fail(res, 404, 'LINK_UNAVAILABLE', 'Payment link unavailable.');
  return res.json({ success: true, data: link });
}

export async function postPublicPaymentLinkRedemption(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const base = checkoutBase();
  if (!base) return unavailable(res);

  const code = paymentLinkCode.safeParse(req.params.code);
  if (!code.success) return fail(res, 404, 'LINK_UNAVAILABLE', 'Payment link unavailable.');
  const key = redemptionKey.safeParse(req.get('idempotency-key'));
  const input = redeemPaymentLinkInput.safeParse(req.body ?? {});
  if (!key.success || !input.success) {
    return fail(res, 400, 'INVALID_REDEMPTION', 'Provide a valid idempotency key and amount.');
  }

  const result = await redeemPaymentLink(code.data, key.data, input.data.amountMinor, base);
  switch (result.status) {
    case 'unavailable': return fail(res, 404, 'LINK_UNAVAILABLE', 'Payment link unavailable.');
    case 'conflict': return fail(res, 409, 'REDEMPTION_CONFLICT', 'The request already has a different amount.');
    case 'bad_amount': return fail(res, 400, 'INVALID_AMOUNT', 'Use an amount allowed for this link.');
    default:
      return res.status(result.status === 'created' ? 201 : 200).json({
        success: true,
        data: {
          sessionId: result.session.id,
          expiresAt: result.session.expiresAt.toISOString()
        }
      });
  }
}
