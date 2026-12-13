import { Router } from 'express';
import { getPublicPaymentLink, postPublicPaymentLinkRedemption } from '../controllers/payment-links.controller';

const router = Router();
router.get('/:code', getPublicPaymentLink);
router.post('/:code/redeem', postPublicPaymentLinkRedemption);

export default router;
