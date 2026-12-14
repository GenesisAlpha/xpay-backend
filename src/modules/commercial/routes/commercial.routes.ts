import { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import prisma from '../../../core/prisma';
import { logger } from '../../../core/utils/logger';
import { requireAdmin, type AuthRequest } from '../../../middleware/auth.middleware';
import {
  billingKinds,
  CommercialError,
  commercialService,
  featureCodes,
  licenseStatuses
} from '../services/commercial.service';

const commercial = commercialService(prisma);
const id = z.uuid();
const offset = z.string().regex(/^\d{1,6}$/).default('0').transform(Number);
const planCode = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_-]{1,39}$/);
const featureCode = z.enum(featureCodes);
const date = z.iso.datetime({ offset: true }).transform(value => new Date(value));

const planInput = z.strictObject({
  code: planCode,
  name: z.string().trim().min(1).max(100),
  billingKind: z.enum(billingKinds),
  featureCodes: z.array(featureCode).min(1).max(featureCodes.length)
}).refine(plan => (plan.code === 'FREE') === (plan.billingKind === 'FREE'), {
  path: ['billingKind'],
  message: 'O tipo FREE é reservado ao plano FREE.'
}).refine(plan => new Set(plan.featureCodes).size === plan.featureCodes.length, {
  path: ['featureCodes'],
  message: 'Não repita códigos de recursos.'
});

const grantInput = z.strictObject({
  merchantId: id,
  storeId: id.optional(),
  planCode: planCode.refine(code => code !== 'FREE', 'O plano FREE é automático.'),
  planVersion: z.number().int().positive().max(2147483647),
  validFrom: date.optional(),
  validUntil: date.optional()
}).refine(license => !license.validUntil || license.validUntil > (license.validFrom ?? new Date()), {
  path: ['validUntil'],
  message: 'O fim da validade deve ser posterior ao início.'
});

function actorId(req: AuthRequest) {
  const parsed = id.safeParse(req.merchantId ?? req.user?.id);
  if (!parsed.success) throw new CommercialError(401, 'UNAUTHENTICATED', 'Autenticação obrigatória.');
  return parsed.data;
}

const sendError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof z.ZodError) {
    res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_COMMERCIAL_REQUEST',
        message: 'Parâmetros comerciais inválidos.',
        fields: error.issues.map(issue => ({ path: issue.path, message: issue.message }))
      }
    });
  } else if (error instanceof CommercialError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
  } else {
    logger.error('commercial_request_failed', { errorName: error instanceof Error ? error.name : 'unknown' });
    res.status(500).json({
      success: false,
      error: { code: 'COMMERCIAL_REQUEST_FAILED', message: 'Não foi possível concluir a operação comercial.' }
    });
  }
};

const router = Router();
const scopeQuery = z.strictObject({ storeId: id.optional() });
const pageQuery = z.strictObject({ offset });

router.get('/plans', async (req: AuthRequest, res) => {
  const page = pageQuery.parse(req.query);
  await commercial.entitlements(actorId(req));
  res.json({ success: true, data: await commercial.listPlans(false, page.offset) });
});

router.get('/entitlements', async (req: AuthRequest, res) => {
  const { storeId } = scopeQuery.parse(req.query);
  res.json({ success: true, data: await commercial.entitlements(actorId(req), storeId) });
});

router.get('/entitlements/:featureCode', async (req: AuthRequest, res) => {
  const { storeId } = scopeQuery.parse(req.query);
  const feature = featureCode.parse(req.params.featureCode);
  res.json({ success: true, data: await commercial.requireFeature(actorId(req), feature, storeId) });
});

router.get('/catalog-export', async (req: AuthRequest, res) => {
  const page = pageQuery.parse(req.query);
  res.json({ success: true, data: await commercial.exportCatalog(actorId(req), page.offset) });
});

router.use(sendError);

export const adminCommercialRoutes = Router();
adminCommercialRoutes.use(requireAdmin);

adminCommercialRoutes.get('/plans', async (req, res) => {
  const page = pageQuery.parse(req.query);
  res.json({ success: true, data: await commercial.listPlans(true, page.offset) });
});

adminCommercialRoutes.post('/plans', async (req: AuthRequest, res) => {
  const input = planInput.parse(req.body);
  res.status(201).json({ success: true, data: await commercial.publishPlan(actorId(req), input) });
});

adminCommercialRoutes.get('/licenses', async (req, res) => {
  const query = z.strictObject({ merchantId: id, offset }).parse(req.query);
  res.json({ success: true, data: await commercial.listLicenses(query.merchantId, query.offset) });
});

adminCommercialRoutes.post('/licenses', async (req: AuthRequest, res) => {
  const input = grantInput.parse(req.body);
  res.status(201).json({ success: true, data: await commercial.grantLicense(actorId(req), input) });
});

adminCommercialRoutes.patch('/licenses/:id/status', async (req: AuthRequest, res) => {
  const { status } = z.strictObject({ status: z.enum(licenseStatuses) }).parse(req.body);
  const licenseId = id.parse(req.params.id);
  res.json({ success: true, data: await commercial.setLicenseStatus(actorId(req), licenseId, status) });
});

adminCommercialRoutes.get('/audit', async (req, res) => {
  const page = pageQuery.parse(req.query);
  res.json({ success: true, data: await commercial.listAudit(page.offset) });
});

adminCommercialRoutes.use(sendError);

export default router;
