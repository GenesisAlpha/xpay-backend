import { Router } from 'express';
import { authMiddleware, requireAdmin } from '../../middleware/auth.middleware';
import ControlPlaneService from './control-plane.service';

const router = Router();

/* All control-plane routes require admin authentication */
router.use(authMiddleware);
router.use(requireAdmin);

/* ---------------------------------------------------------------
 * Provider accounts
 * --------------------------------------------------------------- */
router.get('/provider-accounts', async (req, res) => {
  try {
    const result = await ControlPlaneService.listProviderAccounts(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/provider-accounts', async (req, res) => {
  try {
    const result = await ControlPlaneService.createProviderAccount(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.patch('/provider-accounts/:id', async (req, res) => {
  try {
    const result = await ControlPlaneService.updateProviderAccount(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Stripe provider ingestion (Observer real + auto-provisioning)
 * --------------------------------------------------------------- */
router.post('/provider-accounts/ingest-stripe', async (req, res) => {
  try {
    const result = await ControlPlaneService.ingestStripeProviderAccount(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/provider-accounts/:id/verify-connection', async (req, res) => {
  try {
    const result = await ControlPlaneService.verifyProviderConnection(req as any, req.params.id);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/provider-accounts/:id/discover-capabilities', async (req, res) => {
  try {
    const result = await ControlPlaneService.discoverProviderCapabilities(req as any, req.params.id);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/provider-accounts/:id/webhooks', async (req, res) => {
  try {
    const result = await ControlPlaneService.autoProvisionWebhookEndpoint(req as any, req.params.id, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/provider-event-inbox/process', async (req, res) => {
  try {
    const result = await ControlPlaneService.processProviderEventInbox(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.get('/provider-event-inbox', async (req, res) => {
  try {
    const result = await ControlPlaneService.listProviderEventInbox(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Observer requests
 * --------------------------------------------------------------- */
router.get('/observer-requests', async (req, res) => {
  try {
    const result = await ControlPlaneService.listObserverRequests(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/observer-requests', async (req, res) => {
  try {
    const result = await ControlPlaneService.createObserverRequest(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.patch('/observer-requests/:id/review', async (req, res) => {
  try {
    const result = await ControlPlaneService.reviewObserverRequest(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Routes (routing studio)
 * --------------------------------------------------------------- */
router.get('/routes', async (req, res) => {
  try {
    const result = await ControlPlaneService.listRoutes(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/routes', async (req, res) => {
  try {
    const result = await ControlPlaneService.createRoute(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.patch('/routes/:id/status', async (req, res) => {
  try {
    const result = await ControlPlaneService.updateRouteStatus(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Route versions
 * --------------------------------------------------------------- */
router.get('/routes/:routeId/versions', async (req, res) => {
  try {
    const result = await ControlPlaneService.listRouteVersions(req as any, req.params.routeId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/routes/:routeId/versions', async (req, res) => {
  try {
    const result = await ControlPlaneService.createRouteVersion(req as any, { ...req.body, route_id: req.params.routeId });
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Route grants
 * --------------------------------------------------------------- */
router.get('/route-grants', async (req, res) => {
  try {
    const result = await ControlPlaneService.listRouteGrants(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/route-grants', async (req, res) => {
  try {
    const result = await ControlPlaneService.createRouteGrant(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * License scopes
 * --------------------------------------------------------------- */
router.get('/license-scopes', async (req, res) => {
  try {
    const result = await ControlPlaneService.listLicenseScopes(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/license-scopes', async (req, res) => {
  try {
    const result = await ControlPlaneService.createLicenseScope(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Fee policies
 * --------------------------------------------------------------- */
router.get('/fee-policies', async (req, res) => {
  try {
    const result = await ControlPlaneService.listFeePolicies(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/fee-policies', async (req, res) => {
  try {
    const result = await ControlPlaneService.createFeePolicy(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Payment attempts
 * --------------------------------------------------------------- */
router.get('/payment-attempts', async (req, res) => {
  try {
    const result = await ControlPlaneService.listPaymentAttempts(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/payment-attempts', async (req, res) => {
  try {
    const result = await ControlPlaneService.createPaymentAttempt(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Platform billing orders
 * --------------------------------------------------------------- */
router.get('/platform-billing/orders', async (req, res) => {
  try {
    const result = await ControlPlaneService.listPlatformBillingOrders(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/platform-billing/orders', async (req, res) => {
  try {
    const result = await ControlPlaneService.createPlatformBillingOrder(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/platform-billing/orders/:id/approve', async (req, res) => {
  try {
    const result = await ControlPlaneService.approvePlatformBillingOrder(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Risk cases
 * --------------------------------------------------------------- */
router.get('/risk-cases', async (req, res) => {
  try {
    const result = await ControlPlaneService.listRiskCases(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/risk-cases', async (req, res) => {
  try {
    const result = await ControlPlaneService.createRiskCase(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.patch('/risk-cases/:id/resolve', async (req, res) => {
  try {
    const result = await ControlPlaneService.resolveRiskCase(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

/* ---------------------------------------------------------------
 * Merchant communications
 * --------------------------------------------------------------- */
router.get('/merchant-communications', async (req, res) => {
  try {
    const result = await ControlPlaneService.listMerchantCommunications(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.post('/merchant-communications', async (req, res) => {
  try {
    const result = await ControlPlaneService.createMerchantCommunication(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.patch('/merchant-communications/:id/status', async (req, res) => {
  try {
    const result = await ControlPlaneService.updateMerchantCommunicationStatus(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

export default router;
