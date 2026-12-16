import { Router } from 'express';

import {
  chat,
  chatRateLimiter,
  status
} from '../controllers/ai.controller';

const router = Router();

router.get('/status', status);
router.post('/chat', chatRateLimiter, chat);

export default router;
