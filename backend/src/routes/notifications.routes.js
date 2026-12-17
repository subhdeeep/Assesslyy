
import express from 'express';
import { query } from '../config/db.js';
import { auth } from '../middleware/auth.js';

const router = express.Router();

router.use(auth);

// Get notifications
router.get('/', async (req, res, next) => {
  try {
    const notifications = await query(
      `SELECT *
       FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.user.id],
    );

    res.json({ notifications });
  } catch (error) {
    next(error);
  }
});

// Get unread count
router.get('/unread-count', async (req, res, next) => {
  try {
    const rows = await query(
      `SELECT COUNT(*) AS count
       FROM notifications
       WHERE user_id = ? AND read_at IS NULL`,
      [req.user.id],
    );

    res.json({ count: Number(rows[0].count) });
  } catch (error) {
    next(error);
  }
});

// Mark all notifications as read
router.post('/read-all', async (req, res, next) => {
  try {
    await query(
      `UPDATE notifications
       SET read_at = NOW()
       WHERE user_id = ? AND read_at IS NULL`,
      [req.user.id],
    );

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Mark one notification as read
router.patch('/:id/read', async (req, res, next) => {
  try {
    await query(
      `UPDATE notifications
       SET read_at = NOW()
       WHERE id = ? AND user_id = ? AND read_at IS NULL`,
      [req.params.id, req.user.id],
    );

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

// Delete one notification
router.delete('/:id', async (req, res, next) => {
  try {
    await query(
      `DELETE FROM notifications
       WHERE id = ? AND user_id = ?`,
      [req.params.id, req.user.id],
    );

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

export default router;
