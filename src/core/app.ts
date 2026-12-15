/*
 * Import order matters: loading env first guarantees dotenv is
 * applied and required variables are validated before anything
 * else touches process.env.
 */
import './env';

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import cron from 'node-cron';
import { PrismaClient } from '@prisma/client';

import authRoutes from '../modules/auth/routes/auth.routes';
import checkoutRoutes from '../modules/checkout/routes/checkout.routes';
import paymentRoutes from '../modules/payments/routes/payments.routes';
import aiRoutes from '../modules/ai/routes/ai.routes';

import analyticsRoutes from '../modules/analytics/routes/analytics.routes';
import financeRoutes from '../modules/finance/routes/finance.routes';
import payoutStatementRoutes from '../modules/payout-statements/routes/payout-statements.routes';
import walletRoutes from '../modules/wallet/routes/wallet.routes';
import transactionRoutes from '../modules/transactions/routes/transactions.routes';
import treasuryRoutes from '../modules/treasury/routes/treasury.routes';
import riskRoutes from '../modules/risk/routes/risk.routes';
import merchantRoutes from '../modules/merchant/routes/merchant.routes';
import gatewayRoutes from '../modules/gateway/routes/gateway.routes';
import commerceRoutes from '../modules/commerce/routes/commerce.routes';
import publicPaymentLinkRoutes from '../modules/commerce/routes/public-payment-links.routes';
import developerRoutes from '../modules/developer/routes/developer.routes';
import adminRoutes from '../modules/admin/routes/admin.routes';
import commercialRoutes, { adminCommercialRoutes } from '../modules/commercial/routes/commercial.routes';
import stripeCompatRoutes from '../modules/stripe-compat/routes/stripe-compat.routes';
import payoutRequestsRoutes from '../modules/payout-requests/routes/payout-requests.routes';
import storeControlRoutes from '../modules/store-control/routes/store-control.routes';
import controlPlaneRoutes from '../modules/control-plane/control-plane.routes';
import commercialExec001Routes from '../modules/commercial/exec001-commercial.routes';
import marketplaceRoutes from '../modules/marketplace/marketplace.routes';
import observerRoutes from '../modules/observer/observer.routes';
import observerAdminRoutes from '../modules/observer/observer-admin.routes';
import {
  getMerchantObserverAnalyticalSummary,
  reconcileStripeObserverPayments
} from '../modules/observer/stripe-observer-binding.service';

import { authMiddleware } from '../middleware/auth.middleware';
import {
  checkoutRateLimiter,
  paymentsRateLimiter,
  publicAiRateLimiter
} from '../middleware/rate-limit.middleware';
import { processSettlements } from './jobs/settlement.job';
import { handleStripeWebhook } from '../modules/payments/controllers/stripe.webhook';
import { env } from './env';
import { logger } from './utils/logger';

const prisma = new PrismaClient();

const app = express();

app.set('trust proxy', 1);

app.use(helmet());
app.use(cookieParser());

/*
 * CORS. When CORS_ORIGINS is set, only those origins are allowed.
 * When unset, every origin is accepted (development default) and a
 * warning is logged in production.
 */
const corsOrigins = env.corsOrigins;

app.use(
  cors({
    origin(origin, callback) {
      if (corsOrigins.length === 0) {
        if (env.isProduction) {
          logger.warn('cors_wildcard_in_production', {
            hint: 'Set CORS_ORIGINS to the dashboard/checkout origins.'
          });
        }

        return callback(null, true);
      }

      if (!origin || corsOrigins.includes(origin)) {
        return callback(null, true);
      }

      return callback(new Error('Origin not allowed by CORS'));
    },

    credentials: true,

    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],

    allowedHeaders: ['Authorization', 'Content-Type', 'x-api-key', 'Accept', 'Idempotency-Key', 'Stripe-Version', 'X-Store-Id']
  })
);

/* Note: Auth uses stateless Bearer JWT / API keys (no auth cookies), and
 * csrfProtection had no token-issuing endpoint — enforcing double-submit CSRF
 * cookies broke /api/v1/auth/* and /api/v1/checkout/initiate with 403. */

/*
 * Stripe webhook endpoint.
 *
 * MUST be registered before express.json() so the handler receives
 * the raw body required for signature verification.
 */
app.post(
  '/api/v1/payments/webhooks/stripe',
  express.raw({ type: 'application/json', limit: '256kb' }),
  handleStripeWebhook
);

/* Legacy Stripe webhook path preserved (e.g. /webhook/stripe/xpay_live_vivachurch) */
app.post(
  '/webhook/stripe/:alias',
  express.raw({ type: 'application/json', limit: '256kb' }),
  handleStripeWebhook
);

app.use(
  express.json({
    limit: '256kb'
  })
);

app.use((req, res, next) => {
  const startedAt = Date.now();

  res.on('finish', () => {
    logger.info('http_request', {
      method: req.method,
      // Log matched templates only. Query strings and dynamic URL segments can contain secrets.
      path: typeof req.route?.path === 'string' ? req.route.path : 'unmatched',
      status: res.statusCode,
      durationMs: Date.now() - startedAt
    });
  });

  next();
});

/*
|--------------------------------------------------------------------------
| CRON JOBS
|--------------------------------------------------------------------------
*/

const settlementCronEnabled =
  String(process.env.XPAYMENTS_SETTLEMENT_CRON_ENABLED ?? 'false')
    .trim()
    .toLowerCase() === 'true';

if (settlementCronEnabled) {
  cron.schedule('0 0 * * *', () => {
    logger.info('cron_settlement_started');

    processSettlements().catch(error =>
      logger.error('cron_settlement_failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    );
  });

  logger.info('cron_settlement_enabled', { schedule: '0 0 * * *' });
} else {
  logger.info('cron_settlement_disabled', {
    hint: 'Settlements released manually (XPAYMENTS_SETTLEMENT_CRON_ENABLED != true).'
  });
}

const observerReconcileEnabled =
  String(process.env.STRIPE_OBSERVER_RECONCILIATION_ENABLED ?? 'true')
    .trim()
    .toLowerCase() === 'true';

if (observerReconcileEnabled && env.nodeEnv !== 'test' && (process.env.STRIPE_SECRET_KEY ?? '').trim().length > 0) {
  cron.schedule('*/5 * * * *', () => {
    reconcileStripeObserverPayments({ lookbackHours: 24 }).catch(error =>
      logger.error('cron_observer_reconcile_failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    );
  });
  logger.info('cron_observer_reconcile_enabled', { schedule: '*/5 * * * *' });
}

/*
|--------------------------------------------------------------------------
| HEALTH CHECKS
|--------------------------------------------------------------------------
*/

app.get('/api/health', async (req, res) => {
  const startedAt = Date.now();

  let dbStatus = 'up';

  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    dbStatus = 'down';
  }

  const body = {
    success: true,
    version: '3.1.0',
    engine: 'XPAY',
    status: dbStatus === 'up' ? 'ONLINE' : 'DEGRADED',
    checks: {
      database: {
        status: dbStatus,
        latencyMs: Date.now() - startedAt
      }
    },
    uptimeSeconds: Math.floor(process.uptime())
  };

  res.status(dbStatus === 'up' ? 200 : 503).json(body);
});

/*
|--------------------------------------------------------------------------
| PUBLIC API
|--------------------------------------------------------------------------
*/

app.use('/api/v1/marketplace', checkoutRateLimiter, marketplaceRoutes);
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/checkout', checkoutRateLimiter, checkoutRoutes);
app.use('/api/v1/payment-links', checkoutRateLimiter, publicPaymentLinkRoutes);
app.use('/api/v1/payments', paymentsRateLimiter, paymentRoutes);

/*
|--------------------------------------------------------------------------
| STRIPE-COMPATIBLE S2S API (/api/stripe/v1)
|--------------------------------------------------------------------------
*/
app.use(
  '/api/stripe/v1',
  paymentsRateLimiter,
  express.urlencoded({ extended: true, limit: '256kb' }),
  stripeCompatRoutes
);

/*
|--------------------------------------------------------------------------
| XPIA PUBLIC API
|--------------------------------------------------------------------------
|
| Public endpoint used by the landing page /support. Has validation,
| payload limits and an internal rate limit.
|
*/

app.use('/api/v1/ai', publicAiRateLimiter, aiRoutes);

/*
|--------------------------------------------------------------------------
| PRIVATE API
|--------------------------------------------------------------------------
*/

const api = express.Router();

api.use(authMiddleware);

api.use('/merchant', merchantRoutes);
api.use('/gateway-vault', gatewayRoutes);
api.use('/transactions', transactionRoutes);
api.use('/wallets', walletRoutes);
api.use('/analytics', analyticsRoutes);
api.use('/finance', financeRoutes);
api.use('/payout-statements', payoutStatementRoutes);
api.use('/payout-requests', payoutRequestsRoutes);
api.use('/risk', riskRoutes);
api.use('/treasury', treasuryRoutes);
api.use('/commercial', commercialRoutes);
api.get('/observer/live-summary', async (req: any, res) => {
  try {
    const data = await getMerchantObserverAnalyticalSummary(req.merchantId);
    return res.json({ success: true, data });
  } catch {
    return res.status(500).json({ success: false, error: { code: 'OBSERVER_SUMMARY_ERROR' } });
  }
});
api.use('/observer', observerRoutes);
api.use('/admin/observer', observerAdminRoutes);
api.use('/admin/commercial', adminCommercialRoutes);

api.use('/', commerceRoutes);
api.use('/', developerRoutes);
api.use('/', storeControlRoutes);
api.use('/', adminRoutes);

app.use('/api/v1', api);

/*--------------------------------------------------------------
| EXEC-001 CONTROL PLANE & COMMERCIAL
|--------------------------------------------------------------|
| Control plane: provider accounts, observer requests, routing studio,
| fee policies, license scopes, payment attempts, platform billing,
| risk cases, merchant communications.
| Commercial: merchant-scoped licenses/billing + admin-scoped grants.
--------------------------------------------------------------*/
app.use('/api/v1/control-plane', controlPlaneRoutes);
app.use('/api/v1/commercial-exec001', commercialExec001Routes);

/*
|--------------------------------------------------------------------------
| BOOT & GRACEFUL SHUTDOWN
|--------------------------------------------------------------------------
*/

const server = app.listen(env.port, () => {
  logger.info('server_started', {
    port: env.port,
    nodeEnv: env.nodeEnv,
    version: '3.1.0'
  });
});

async function shutdown(signal: string) {
  logger.info('server_shutdown_started', { signal });

  server.close(async () => {
    try {
      await prisma.$disconnect();
    } catch {
      /* already disconnected */
    }

    logger.info('server_shutdown_completed');
    process.exit(0);
  });

  /*
   * Force-exit if connections refuse to drain.
   */
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

export default app;
