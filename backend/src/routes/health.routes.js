import { Router } from 'express';
const router = Router();
router.get('/', (_, res) => res.json({ ok: true, service: 'assessly-api' }));
export default router;
