import { Router } from 'express';
import { authMiddleware, requireAdmin } from '../../middleware/auth.middleware';
import prisma from '../../core/prisma';
import Exec001CommercialService from './exec001-commercial.service';

/**
 * Commercial Routes â€” XPAY commercial billing, licenses and communications.
 *
 * Two route groups:
 *   /api/v1/commercial-exec001/merchant  â€” merchant-scoped (own licenses/orders)
 *   /api/v1/commercial-exec001/admin     â€” admin-scoped (all merchants)
 */

const router = Router();

router.use(authMiddleware);

/* ---------------------------------------------------------------
 * Merchant-scoped route
 * --------------------------------------------------------------- */
const merchantRouter = Router();

merchantRouter.get('/licenses', async (req, res) => {
  try {
    const result = await Exec001CommercialService.listMyLicenses(req as any);
    if (!result.success) {
      return res.status(401).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

merchantRouter.get('/licenses/:id', async (req, res) => {
  try {
    const result = await Exec001CommercialService.getLicenseScope(req as any, req.params.id);
    if (!result.success) {
      return res.status(404).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

merchantRouter.get('/billing/orders', async (req, res) => {
  try {
    const result = await Exec001CommercialService.listMyBillingOrders(req as any);
    if (!result.success) {
      return res.status(401).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

merchantRouter.post('/billing/orders', async (req, res) => {
  if(process.env.XPAY_LEGACY_BILLING_ENABLED !== 'true') return res.status(503).json({success:false,error:{code:'BILLING_DISABLED'}});
  try {
    const result = await Exec001CommercialService.createBillingOrder(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

merchantRouter.post('/billing/orders/:id/declare-payment', async (req, res) => {
  if(process.env.XPAY_LEGACY_BILLING_ENABLED !== 'true') return res.status(503).json({success:false,error:{code:'BILLING_DISABLED'}});
  const marketplaceOrder = await prisma.marketplaceRequest.findFirst({where:{billingOrderId:String(req.params.id)},select:{id:true}});
  if(marketplaceOrder) return res.status(409).json({success:false,error:{code:'MARKETPLACE_ORDER_USE_MARKETPLACE_API'}});
  try {
    const result = await Exec001CommercialService.declarePayment(req as any, req.params.id, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

merchantRouter.post('/billing/orders/:id/confirm-payment', async (req, res) => {
  if(process.env.XPAY_LEGACY_BILLING_ENABLED !== 'true') return res.status(503).json({success:false,error:{code:'BILLING_DISABLED'}});
  const marketplaceOrder = await prisma.marketplaceRequest.findFirst({where:{billingOrderId:String(req.params.id)},select:{id:true}});
  if(marketplaceOrder) return res.status(409).json({success:false,error:{code:'MARKETPLACE_ORDER_USE_MARKETPLACE_API'}});
  try {
    const result = await Exec001CommercialService.confirmPayment(req as any, req.params.id, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

merchantRouter.get('/plans', async (req, res) => {
  try {
    const { allVersions, offset } = req.query;
    const actorId = (req as any).merchantId || (req as any).user?.id;
    const result = await Exec001CommercialService.listPlans(actorId, allVersions === 'true', Number(offset ?? 0));
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

merchantRouter.get('/entitlements', async (req, res) => {
  try {
    const actorId = (req as any).merchantId || (req as any).user?.id;
    const { storeId } = req.query;
    const result = await Exec001CommercialService.entitlements(actorId, storeId ? String(storeId) : undefined);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

merchantRouter.get('/entitlements/:featureCode', async (req, res) => {
  try {
    const actorId = (req as any).merchantId || (req as any).user?.id;
    const { storeId } = req.query;
    const result = await Exec001CommercialService.requireFeature(actorId, req.params.featureCode, storeId ? String(storeId) : undefined);
    if (!result.success) {
      return res.status(403).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.use('/merchant', merchantRouter);

/* ---------------------------------------------------------------
 * Admin-scoped route
 * --------------------------------------------------------------- */
const adminRouter = Router();
adminRouter.use(requireAdmin);

adminRouter.get('/licenses', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminListLicenseScopes(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.post('/licenses', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminCreateLicenseScope(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.patch('/licenses/:id', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminUpdateLicenseScope(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.get('/billing/orders', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminListBillingOrders(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.post('/billing/orders/:id/approve', async (req, res) => {
  if(process.env.XPAY_LEGACY_BILLING_ENABLED !== 'true') return res.status(503).json({success:false,error:{code:'BILLING_DISABLED'}});
  const marketplaceOrder = await prisma.marketplaceRequest.findFirst({where:{billingOrderId:String(req.params.id)},select:{id:true}});
  if(marketplaceOrder) return res.status(409).json({success:false,error:{code:'MARKETPLACE_ORDER_USE_MARKETPLACE_API'}});
  try {
    const result = await Exec001CommercialService.adminApproveBillingOrder(req as any, req.params.id, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.post('/billing/orders/:id/grant-license', async (req, res) => {
  if(process.env.XPAY_LEGACY_BILLING_ENABLED !== 'true') return res.status(503).json({success:false,error:{code:'BILLING_DISABLED'}});
  const marketplaceOrder = await prisma.marketplaceRequest.findFirst({where:{billingOrderId:String(req.params.id)},select:{id:true}});
  if(marketplaceOrder) return res.status(409).json({success:false,error:{code:'MARKETPLACE_ORDER_USE_MARKETPLACE_API'}});
  try {
    const result = await Exec001CommercialService.adminGrantLicenseFromOrder(req as any, req.params.id);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.get('/billing/rails', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminListBillingRails(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.post('/billing/rails', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminCreateBillingRail(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.get('/risk-cases', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminListRiskCases(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.post('/risk-cases', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminCreateRiskCase(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.patch('/risk-cases/:id/resolve', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminResolveRiskCase(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.post('/risk-holds/:id/release', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminReleaseRiskHold(req as any, req.params.id, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.get('/merchant-communications', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminListMerchantCommunications(req as any);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.post('/merchant-communications', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminCreateMerchantCommunication(req as any, req.body);
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.patch('/merchant-communications/:id/status', async (req, res) => {
  try {
    const result = await Exec001CommercialService.adminUpdateMerchantCommunicationStatus(req as any, req.params.id, req.body);
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.get('/fee/calculate', async (req, res) => {
  try {
    const { merchantId, storeId, routeId, method, currency, amount, flow } = req.query;
    if (!merchantId || !amount) {
      return res.status(400).json({ success: false, error: { code: 'BAD_REQUEST', message: 'merchantId and amount are required.' } });
    }
    const result = await Exec001CommercialService.calculateFee({
      merchantId: String(merchantId),
      storeId: storeId ? String(storeId) : undefined,
      routeId: routeId ? String(routeId) : undefined,
      method: method ? String(method) : undefined,
      currency: currency ? String(currency) : undefined,
      amount: Number(amount),
      flow: flow ? String(flow) : 'transaction'
    });
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.get('/plans', async (req, res) => {
  try {
    const { allVersions, offset } = req.query;
    const actorId = (req as any).merchantId || (req as any).user?.id;
    const result = await Exec001CommercialService.listPlans(actorId, allVersions === 'true', Number(offset ?? 0));
    res.json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.post('/plans', async (req, res) => {
  try {
    const actorId = (req as any).merchantId || (req as any).user?.id;
    const { code, name, billingKind, featureCodes } = req.body;
    if (!code || !name || !billingKind || !Array.isArray(featureCodes)) {
      return res.status(400).json({ success: false, error: { code: 'BAD_REQUEST', message: 'code, name, billingKind and featureCodes are required.' } });
    }
    const result = await Exec001CommercialService.publishPlan(actorId, { code, name, billingKind, featureCodes });
    if (!result.success) {
      return res.status(400).json(result);
    }
    res.status(201).json(result);
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

adminRouter.get('/audit', async (req, res) => {
  try {
    const { offset } = req.query;
    const result = await prisma.commercialAuditEvent.findMany({
      orderBy: { occurredAt: 'desc' },
      take: 100,
      skip: Number(offset ?? 0)
    });
    /* commercialAuditEvent.id is BigInt (bigserial); JSON.stringify throws on BigInt.
     * Convert to string for safe serialization. */
    const serialized = result.map(r => ({ ...r, id: r.id.toString() }));
    res.json({ success: true, data: serialized });
  } catch (error) {
    res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: String(error) } });
  }
});

router.use('/admin', adminRouter);

export default router;







