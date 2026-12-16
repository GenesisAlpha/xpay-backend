import { Router } from 'express';
import * as ctrl from '../controllers/auth.controller';
import * as recoveryCtrl from '../controllers/password-recovery.controller';
import { authForPasswordManagement } from '../../../middleware/auth.middleware';
import { authRateLimiter } from '../../../middleware/rate-limit.middleware';

const router = Router();
router.post('/login', authRateLimiter, ctrl.login);
router.post('/register', authRateLimiter, ctrl.register);
router.post('/refresh', ctrl.refresh);
router.post('/forgot', authRateLimiter, recoveryCtrl.forgotPassword);
router.post('/reset', authRateLimiter, recoveryCtrl.resetPassword);
router.post('/change-password', authForPasswordManagement, authRateLimiter, ctrl.changePassword);
router.post('/logout', ctrl.logout);
router.get('/me', authForPasswordManagement, ctrl.me);

export default router;
