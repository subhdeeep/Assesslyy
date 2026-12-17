import express from 'express';
import { query } from '../config/db.js';
import { auth } from '../middleware/auth.js';

const router = express.Router();
router.use(auth);

router.get('/', async (req, res, next) => {
  try {
    const profileTable = req.user.role === 'teacher' ? 'teacher_profiles' : 'student_profiles';
    const p = (await query(`SELECT full_name FROM ${profileTable} WHERE user_id=?`, [req.user.id]))[0];
    let stats;
    let assessments;
    let activity;

    if (req.user.role === 'teacher') {
      const [s] = await query(`
        SELECT
          (SELECT COUNT(*) FROM classes WHERE teacher_id=?) classes,
          (SELECT COUNT(*) FROM assessments WHERE teacher_id=?) assessments,
          (SELECT COUNT(*) FROM submissions s JOIN assessments a ON a.id=s.assessment_id
             WHERE a.teacher_id=? AND s.status IN ('submitted','evaluating')) pending,
          (SELECT COUNT(*) FROM results r JOIN assessments a2 ON a2.id=r.assessment_id
             WHERE a2.teacher_id=? AND r.published_at IS NOT NULL) results
      `, [req.user.id, req.user.id, req.user.id, req.user.id]);

      stats = [
        { label:'Active classes', value:String(s.classes), meta:'From your database' },
        { label:'Assessments', value:String(s.assessments), meta:'Created by you' },
        { label:'Pending evaluation', value:String(s.pending), meta:'Submitted work' },
        { label:'Published results', value:String(s.results), meta:'Available to students' }
      ];

      assessments = await query(`
        SELECT
          a.*,
          COALESCE(GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ', '), 'Unassigned') class_name,
          COUNT(DISTINCT aq.id) question_count,
          COUNT(DISTINCT sub.id) submission_count
        FROM assessments a
        LEFT JOIN assessment_classes ac ON ac.assessment_id=a.id
        LEFT JOIN classes c ON c.id=ac.class_id
        LEFT JOIN assessment_questions aq ON aq.assessment_id=a.id
        LEFT JOIN submissions sub ON sub.assessment_id=a.id
        WHERE a.teacher_id=?
        GROUP BY a.id
        ORDER BY a.created_at DESC
        LIMIT 6
      `, [req.user.id]);

      activity = await query(`SELECT id,title,message,created_at FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 6`, [req.user.id]);
    } else {
      const [s] = await query(`
        SELECT
          (SELECT COUNT(*) FROM class_members WHERE student_id=? AND status='active') classes,
          (SELECT COUNT(DISTINCT a.id)
             FROM assessments a
             JOIN assessment_classes ac ON ac.assessment_id=a.id
             JOIN class_members cm ON cm.class_id=ac.class_id AND cm.student_id=? AND cm.status='active'
            WHERE a.status IN ('published','active') OR EXISTS (
              SELECT 1 FROM assessment_retake_grants rg
              WHERE rg.assessment_id=a.id AND rg.student_id=? AND rg.used_at IS NULL
                AND rg.attempt_number=(SELECT COALESCE(MAX(sx.attempt_number),0)+1 FROM submissions sx WHERE sx.assessment_id=a.id AND sx.student_id=?)
          )) assessments,
          (SELECT COUNT(*) FROM submissions WHERE student_id=? AND status='in_progress') in_progress,
          (SELECT COUNT(*) FROM results WHERE student_id=? AND published_at IS NOT NULL) results
      `, [req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id]);

      stats = [
        { label:'My classes', value:String(s.classes), meta:'Active memberships' },
        { label:'Assigned assessments', value:String(s.assessments), meta:'Currently available' },
        { label:'In progress', value:String(s.in_progress), meta:'Saved attempts' },
        { label:'Published results', value:String(s.results), meta:'Ready to view' }
      ];

      assessments = await query(`
        SELECT
          a.*,
          GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ', ') class_name,
          COUNT(DISTINCT aq.id) question_count,
          s.id submission_id,
          s.status submission_status,
          s.attempt_number,
          (SELECT COUNT(*) FROM submissions sx WHERE sx.assessment_id=a.id AND sx.student_id=cm.student_id) attempt_count,
          EXISTS(SELECT 1 FROM assessment_retake_grants rg
            WHERE rg.assessment_id=a.id AND rg.student_id=cm.student_id
              AND rg.attempt_number=COALESCE(s.attempt_number,0)+1 AND rg.used_at IS NULL) retake_available,
          s.submitted_at
        FROM assessments a
        JOIN assessment_classes ac ON ac.assessment_id=a.id
        JOIN classes c ON c.id=ac.class_id
        JOIN class_members cm ON cm.class_id=ac.class_id AND cm.student_id=? AND cm.status='active'
        LEFT JOIN assessment_questions aq ON aq.assessment_id=a.id
        LEFT JOIN submissions s ON s.id=(SELECT sx.id FROM submissions sx WHERE sx.assessment_id=a.id AND sx.student_id=cm.student_id ORDER BY sx.attempt_number DESC LIMIT 1)
        WHERE a.status IN ('published','active','closed')
          AND (a.status IN ('published','active') OR EXISTS(SELECT 1 FROM assessment_retake_grants rg
            WHERE rg.assessment_id=a.id AND rg.student_id=cm.student_id
              AND rg.attempt_number=COALESCE(s.attempt_number,0)+1 AND rg.used_at IS NULL))
        GROUP BY a.id,s.id,s.status,s.attempt_number,s.submitted_at,cm.student_id
        ORDER BY a.deadline IS NULL,a.deadline,a.created_at DESC
        LIMIT 6
      `, [req.user.id]);

      activity = await query(`SELECT id,title,message,created_at FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 6`, [req.user.id]);
    }

    res.json({
      user:{...req.user, full_name:p?.full_name||req.user.email},
      stats,
      assessments,
      activity
    });
  } catch(e) { next(e); }
});

export default router;
