import express from 'express';
import { query } from '../config/db.js';
import { auth } from '../middleware/auth.js';

const router = express.Router();
router.use(auth);

const DEFAULT_PREFERENCES = {
  new_assessment: true,
  deadline_reminder: true,
  result_published: true,
  teacher_feedback: true,
  submission_received: true
};
const PREFERENCE_KEYS = Object.keys(DEFAULT_PREFERENCES);

function asBoolean(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') return !['', '0', 'false', 'no', 'off'].includes(value.trim().toLowerCase());
  return Boolean(value);
}

function normalize(row = {}) {
  return Object.fromEntries(PREFERENCE_KEYS.map((key) => [key, asBoolean(row[key], DEFAULT_PREFERENCES[key])]));
}

router.get('/notifications', async (req, res, next) => {
  try {
    let rows = await query('SELECT * FROM notification_preferences WHERE user_id=?', [req.user.id]);
    if (!rows[0]) {
      await query('INSERT IGNORE INTO notification_preferences(user_id) VALUES(?)', [req.user.id]);
      rows = await query('SELECT * FROM notification_preferences WHERE user_id=?', [req.user.id]);
    }
    res.json({ preferences: normalize(rows[0]) });
  } catch (e) { next(e); }
});

router.put('/notifications', async (req, res, next) => {
  try {
    const currentRows = await query('SELECT * FROM notification_preferences WHERE user_id=? LIMIT 1', [req.user.id]);
    const current = normalize(currentRows[0] || DEFAULT_PREFERENCES);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const preferences = Object.fromEntries(PREFERENCE_KEYS.map((key) => [
      key,
      asBoolean(body[key], current[key])
    ]));

    await query(
      `INSERT INTO notification_preferences(user_id,new_assessment,deadline_reminder,result_published,teacher_feedback,submission_received)
       VALUES(?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE
         new_assessment=VALUES(new_assessment),
         deadline_reminder=VALUES(deadline_reminder),
         result_published=VALUES(result_published),
         teacher_feedback=VALUES(teacher_feedback),
         submission_received=VALUES(submission_received)`,
      [req.user.id, ...PREFERENCE_KEYS.map((key) => preferences[key])]
    );
    res.json({ preferences });
  } catch (e) { next(e); }
});

export default router;
