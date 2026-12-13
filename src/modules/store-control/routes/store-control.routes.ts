import { Router } from 'express';
import * as ctrl from '../controllers/store-control.controller';

const router = Router();

router.get('/store-control/stores', ctrl.listStoreControlStores);
router.get('/stores/:storeId/integration', ctrl.getStoreIntegration);
router.get('/stores/:storeId/routing-preview', ctrl.previewCheckoutRouting);
router.get('/stores/:storeId/payment-methods', ctrl.listStorePaymentMethods);
router.put('/stores/:storeId/payment-methods/:methodId', ctrl.updateStorePaymentMethod);

router.get('/webhooks/v2', ctrl.listWebhooksV2);
router.post('/webhooks/v2', ctrl.createWebhookV2);
router.put('/webhooks/v2/:id', ctrl.updateWebhookV2);
router.post('/webhooks/v2/:id/reveal', ctrl.revealWebhookV2Secret);
router.delete('/webhooks/v2/:id', ctrl.deleteWebhookV2);

export default router;
