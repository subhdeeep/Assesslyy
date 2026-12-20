
import express from 'express';
import { query } from '../config/db.js';
import { auth } from '../middleware/auth.js';

const router = express.Router();
router.use(auth);

router.get('/', async (req, res, next) => {
  try {
    const userId = req.user.id;
    const profileTable =
      req.user.role === 'teacher' ? 'teacher_profiles' : 'student_profiles';

    const p = (
      await query(
        `SELECT full_name FROM ${profileTable} WHERE user_id=? LIMIT 1`,
        [userId]
      )
    )[0];

    let stats;
    let assessments;
    let activity;

    if (req.user.role === 'teacher') {
      // Teacher dashboard statistics
      const [s] = await query(`
        SELECT
          (SELECT COUNT(*) FROM classes
            WHERE teacher_id=?) AS classes,

          (SELECT COUNT(*) FROM assessments
            WHERE teacher_id=?) AS assessments,

          (SELECT COUNT(*) FROM submissions sub
            JOIN assessments a ON a.id=sub.assessment_id
            WHERE a.teacher_id=?
            AND sub.status IN ('submitted','evaluating')) AS pending,

          (SELECT COUNT(*) FROM results r
            JOIN assessments a ON a.id=r.assessment_id
            WHERE a.teacher_id=?
            AND r.published_at IS NOT NULL) AS results
      `, [userId, userId, userId, userId]);

      stats = [
        { label: 'Active classes', value: String(s.classes), meta: 'From your database' },
        { label: 'Assessments', value: String(s.assessments), meta: 'Created by you' },
        { label: 'Pending evaluation', value: String(s.pending), meta: 'Submitted work' },
        { label: 'Published results', value: String(s.results), meta: 'Available to students' }
      ];

      // Teacher recent assessments
      assessments = await query(`
        SELECT
          a.*,

          COALESCE(
            (
              SELECT GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ', ')
              FROM assessment_classes ac
              JOIN classes c ON c.id=ac.class_id
              WHERE ac.assessment_id=a.id
            ),
            (
              SELECT c.name FROM classes c
              WHERE c.id=a.class_id
            ),
            'Unassigned'
          ) AS class_name,

          (SELECT COUNT(*)
            FROM assessment_questions aq
            WHERE aq.assessment_id=a.id) AS question_count,

          (SELECT COUNT(*)
            FROM submissions sub
            WHERE sub.assessment_id=a.id) AS submission_count

        FROM assessments a
        WHERE a.teacher_id=?
        ORDER BY a.created_at DESC
        LIMIT 6
      `, [userId]);

    } else {
      // Student dashboard statistics
      const [s] = await query(`
        SELECT
          (SELECT COUNT(*)
            FROM class_members
            WHERE student_id=? AND status='active') AS classes,

          (SELECT COUNT(DISTINCT a.id)
            FROM assessments a
            JOIN assessment_classes ac ON ac.assessment_id=a.id
            JOIN class_members cm ON cm.class_id=ac.class_id
              AND cm.student_id=? AND cm.status='active'
            WHERE
              a.status IN ('published','active')
              OR EXISTS (
                SELECT 1 FROM assessment_retake_grants rg
                WHERE rg.assessment_id=a.id
                  AND rg.student_id=?
                  AND rg.used_at IS NULL
                  AND rg.attempt_number=(
                    SELECT COALESCE(MAX(sx.attempt_number),0)+1
                    FROM submissions sx
                    WHERE sx.assessment_id=a.id
                      AND sx.student_id=?
                  )
              )
          ) AS assessments,

          (SELECT COUNT(*)
            FROM submissions
            WHERE student_id=? AND status='in_progress') AS in_progress,

          (SELECT COUNT(*)
            FROM results
            WHERE student_id=? AND published_at IS NOT NULL) AS results
      `, [userId, userId, userId, userId, userId, userId]);

      stats = [
        { label: 'My classes', value: String(s.classes), meta: 'Active memberships' },
        { label: 'Assigned assessments', value: String(s.assessments), meta: 'Currently available' },
        { label: 'In progress', value: String(s.in_progress), meta: 'Saved attempts' },
        { label: 'Published results', value: String(s.results), meta: 'Ready to view' }
      ];

      // Student upcoming assessments

      // Student upcoming assessments
      assessments = await query(`
        SELECT
          a.*,

          COALESCE(
            (
              SELECT GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ', ')
              FROM assessment_classes ac
              JOIN classes c ON c.id=ac.class_id
              JOIN class_members cm ON cm.class_id=ac.class_id
              WHERE ac.assessment_id=a.id
                AND cm.student_id=?
                AND cm.status='active'
            ),
            ''
          ) AS class_name,

          (SELECT COUNT(*)
            FROM assessment_questions aq
            WHERE aq.assessment_id=a.id) AS question_count,

          (SELECT sx.id
            FROM submissions sx
            WHERE sx.assessment_id=a.id
              AND sx.student_id=?
            ORDER BY sx.attempt_number DESC, sx.id DESC
            LIMIT 1) AS submission_id,

          (SELECT sx.status
            FROM submissions sx
            WHERE sx.assessment_id=a.id
              AND sx.student_id=?
            ORDER BY sx.attempt_number DESC, sx.id DESC
            LIMIT 1) AS submission_status,

          (SELECT MAX(sx.attempt_number)
            FROM submissions sx
            WHERE sx.assessment_id=a.id
              AND sx.student_id=?) AS attempt_number,

          (SELECT COUNT(*)
            FROM submissions sx
            WHERE sx.assessment_id=a.id
              AND sx.student_id=?) AS attempt_count,

          EXISTS(
            SELECT 1
            FROM assessment_retake_grants rg
            WHERE rg.assessment_id=a.id
              AND rg.student_id=?
              AND rg.attempt_number=COALESCE(
                (
                  SELECT MAX(sx.attempt_number)
                  FROM submissions sx
                  WHERE sx.assessment_id=a.id
                    AND sx.student_id=?
                ), 0
              ) + 1
              AND rg.used_at IS NULL
          ) AS retake_available,

          (SELECT sx.submitted_at
            FROM submissions sx
            WHERE sx.assessment_id=a.id
              AND sx.student_id=?
            ORDER BY sx.attempt_number DESC, sx.id DESC
            LIMIT 1) AS submitted_at

        FROM assessments a

        WHERE a.status IN ('published','active','closed')

          AND EXISTS(
            SELECT 1
            FROM assessment_classes ac
            JOIN class_members cm ON cm.class_id=ac.class_id
            WHERE ac.assessment_id=a.id
              AND cm.student_id=?
              AND cm.status='active'
          )

          AND (
            a.status IN ('published','active')
            OR EXISTS(
              SELECT 1
              FROM assessment_retake_grants rg
              WHERE rg.assessment_id=a.id
                AND rg.student_id=?
                AND rg.attempt_number=COALESCE(
                  (
                    SELECT MAX(sx.attempt_number)
                    FROM submissions sx
                    WHERE sx.assessment_id=a.id
                      AND sx.student_id=?
                  ), 0
                ) + 1
                AND rg.used_at IS NULL
            )
          )

        ORDER BY
          a.deadline IS NULL,
          a.deadline,
          a.created_at DESC
        LIMIT 6
      `, [
        userId,
        userId,
        userId,
        userId,
        userId,
        userId,
        userId,
        userId,
        userId,
        userId,
        userId
      ]);

    }

    // Recent activity
    activity = await query(`
      SELECT id, title, message, created_at
      FROM notifications
      WHERE user_id=?
      ORDER BY created_at DESC
      LIMIT 6
    `, [userId]);

    res.json({
      user: {
        ...req.user,
        full_name: p?.full_name || req.user.email
      },
      stats,
      assessments,
      activity
    });

  } catch (e) {
    console.error('[DASHBOARD ERROR]', {
      message: e?.message,
      code: e?.code,
      errno: e?.errno,
      sqlState: e?.sqlState,
      sqlMessage: e?.sqlMessage,
      sql: e?.sql,
      stack: e?.stack
    });

    next(e);
  }
});

export default router;
