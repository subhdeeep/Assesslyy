import express from 'express';
import { query, pool } from '../config/db.js';
import { auth, requireRole } from '../middleware/auth.js';
import { gradeSubmission } from '../services/submission.service.js';

const router = express.Router();
router.use(auth);

router.post('/:id/answers', requireRole('student'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [submissionRows] = await conn.execute(`SELECT s.id,s.assessment_id,s.status,s.deadline_at,s.deadline_override,a.deadline,a.duration_minutes,s.started_at
      FROM submissions s JOIN assessments a ON a.id=s.assessment_id
      WHERE s.id=? AND s.student_id=? AND s.status='in_progress' FOR UPDATE`, [req.params.id, req.user.id]);
    const sub = submissionRows[0];
    if (!sub) { await conn.rollback(); return res.status(404).json({ message: 'Active submission not found' }); }
    const now = Date.now();
    const personalDeadlineMs = Number(sub.deadline_override) !== 1 && Number(sub.duration_minutes) > 0 && sub.started_at
      ? new Date(sub.started_at).getTime() + Number(sub.duration_minutes) * 60_000
      : null;
    const effectiveDeadline = Number(sub.deadline_override) === 1
      ? sub.deadline_at
      : (personalDeadlineMs !== null ? personalDeadlineMs : (sub.deadline_at || sub.deadline));
    const deadlineMs = effectiveDeadline == null
      ? null
      : (typeof effectiveDeadline === 'number' ? effectiveDeadline : new Date(effectiveDeadline).getTime());
    const deadlineExpired = deadlineMs !== null && Number.isFinite(deadlineMs) && deadlineMs <= now;
    if (deadlineExpired) {
      await conn.rollback();
      return res.status(400).json({ message: 'The assessment deadline has passed.' });
    }

    const { questionId, answerText = null, selectedOption = null, codeAnswer = null, attachmentId = null, markedForReview = false } = req.body;
    const [aqRows] = await conn.execute('SELECT id FROM assessment_questions WHERE assessment_id=? AND question_id=?', [sub.assessment_id, questionId]);
    if (!aqRows[0]) { await conn.rollback(); return res.status(400).json({ message: 'Question does not belong to this assessment.' }); }
    if (attachmentId) { const [fileRows] = await conn.execute("SELECT id FROM files WHERE id=? AND owner_id=? AND status='ready'", [attachmentId, req.user.id]); if (!fileRows[0]) { await conn.rollback(); return res.status(400).json({ message: 'Attachment is not valid.' }); } }
    await conn.execute(`INSERT INTO student_answers(submission_id,question_id,answer_text,selected_option,code_answer,attachment_id,is_marked_for_review)
      VALUES(?,?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE answer_text=VALUES(answer_text),selected_option=VALUES(selected_option),code_answer=VALUES(code_answer),attachment_id=COALESCE(VALUES(attachment_id),attachment_id),is_marked_for_review=VALUES(is_marked_for_review),saved_at=CURRENT_TIMESTAMP`, [sub.id, questionId, answerText, selectedOption, codeAnswer, attachmentId, !!markedForReview]);
    await conn.execute('UPDATE submissions SET last_saved_at=NOW() WHERE id=?', [sub.id]);
    await conn.commit();
    res.json({ ok: true, savedAt: new Date().toISOString() });
  } catch (e) { try { await conn.rollback() } catch { } next(e); }
  finally { conn.release(); }
});

router.post('/:id/submit', requireRole('student'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [submissionRows] = await conn.execute(`SELECT s.*,a.teacher_id,a.title,a.deadline,a.duration_minutes
      FROM submissions s JOIN assessments a ON a.id=s.assessment_id
      WHERE s.id=? AND s.student_id=? FOR UPDATE`, [req.params.id, req.user.id]);
    const sub = submissionRows[0];
    if (!sub) { await conn.rollback(); return res.status(404).json({ message: 'Submission not found' }); }
    if (sub.status !== 'in_progress') {
      await conn.rollback();
      return res.json({ ok: true, alreadySubmitted: true, submissionId: sub.id, status: sub.status });
    }
    const now = Date.now();
    const personalDeadlineMs = Number(sub.deadline_override) !== 1 && Number(sub.duration_minutes) > 0 && sub.started_at
      ? new Date(sub.started_at).getTime() + Number(sub.duration_minutes) * 60_000
      : null;
    const effectiveDeadline = Number(sub.deadline_override) === 1
      ? sub.deadline_at
      : (personalDeadlineMs !== null ? personalDeadlineMs : (sub.deadline_at || sub.deadline));
    const deadlineMs = effectiveDeadline == null
      ? null
      : (typeof effectiveDeadline === 'number' ? effectiveDeadline : new Date(effectiveDeadline).getTime());
    const deadlineExpired = deadlineMs !== null && Number.isFinite(deadlineMs) && deadlineMs <= now;
    const expired = Boolean(deadlineExpired);
    const { objectiveScore, manualCount } = await gradeSubmission(conn, sub.id, sub.teacher_id);
    const [transition] = await conn.execute(`UPDATE submissions SET status=?,submitted_at=NOW(),last_saved_at=NOW() WHERE id=? AND status='in_progress'`, [manualCount ? 'evaluating' : 'evaluated', sub.id]);
    if (Number(transition?.affectedRows || 0) !== 1) { await conn.rollback(); return res.status(409).json({ message: 'Submission state changed before it could be finalized.' }) }
    if (expired) await conn.execute(`UPDATE assessments SET status='closed' WHERE id=? AND status IN ('published','active') AND deadline IS NOT NULL AND deadline<=NOW()`, [sub.assessment_id]);
    if (!manualCount) {
      const { publishImmediateResult } = await import('../services/submission.service.js');
      await publishImmediateResult(conn, sub.id);
    }
    const [prefRows] = await conn.execute('SELECT submission_received FROM notification_preferences WHERE user_id=?', [sub.teacher_id]);
    if (Number(prefRows[0]?.submission_received ?? 1) === 1) await conn.execute('INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)', [sub.teacher_id, 'submission', expired ? 'Assessment auto-submitted' : 'New submission', `${sub.title} was ${expired ? 'automatically submitted when the time window ended' : 'submitted by a student'}. ${manualCount} written question(s) require review.`, JSON.stringify({ submissionId: sub.id })]);
    await conn.commit();
    res.json({ ok: true, objectiveScore, manualCount, autoSubmitted: expired });
  } catch (e) { try { await conn.rollback(); } catch { } next(e); } finally { conn.release(); }
});


router.get('/history', requireRole('student'), async (req, res, next) => {
  try {
    const rows = await query(`
      SELECT
        s.id,
        s.attempt_number,
        s.status,
        s.started_at,
        s.deadline_at,
        s.submitted_at,
        s.last_saved_at,

        a.id AS assessment_id,
        a.title,
        a.total_marks,
        a.deadline,
        a.retake_result_policy,

        COALESCE(
          (
            SELECT GROUP_CONCAT(
              DISTINCT c2.name ORDER BY c2.name SEPARATOR ', '
            )
            FROM assessment_classes ac2
            JOIN classes c2 ON c2.id=ac2.class_id
            WHERE ac2.assessment_id=a.id
          ),
          'Unassigned'
        ) AS class_name,

        (
          SELECT COUNT(*)
          FROM submissions sx
          WHERE sx.assessment_id=a.id
            AND sx.student_id=s.student_id
        ) AS attempt_count,

        EXISTS(
          SELECT 1
          FROM assessment_retake_grants rg
          WHERE rg.assessment_id=a.id
            AND rg.student_id=s.student_id
            AND rg.attempt_number=(
              SELECT COALESCE(MAX(sx.attempt_number),0)+1
              FROM submissions sx
              WHERE sx.assessment_id=a.id
                AND sx.student_id=s.student_id
            )
            AND rg.used_at IS NULL
        ) AS retake_available,

        (
          SELECT r.obtained_marks
          FROM results r
          WHERE r.submission_id=s.id
            AND r.published_at IS NOT NULL
          ORDER BY r.published_at DESC, r.id DESC
          LIMIT 1
        ) AS obtained_marks,

        (
          SELECT r.percentage
          FROM results r
          WHERE r.submission_id=s.id
            AND r.published_at IS NOT NULL
          ORDER BY r.published_at DESC, r.id DESC
          LIMIT 1
        ) AS percentage,

        (
          SELECT COUNT(*)
          FROM evaluations e
          WHERE e.submission_id=s.id
            AND e.graded=0
        ) AS pending_count,

        (
          SELECT r.id
          FROM results r
          WHERE r.submission_id=s.id
            AND r.published_at IS NOT NULL
          ORDER BY r.published_at DESC, r.id DESC
          LIMIT 1
        ) AS result_id,

        (
          SELECT r.published_at
          FROM results r
          WHERE r.submission_id=s.id
            AND r.published_at IS NOT NULL
          ORDER BY r.published_at DESC, r.id DESC
          LIMIT 1
        ) AS published_at

      FROM submissions s
      JOIN assessments a ON a.id=s.assessment_id

      WHERE s.student_id=?

      ORDER BY COALESCE(s.submitted_at,s.started_at) DESC
    `, [req.user.id]);

    res.json({ history: rows });

  } catch (e) {
    next(e);
  }
});


router.get('/:id', async (req, res, next) => {
  try {
    let submission;
    const isStudent = req.user.role === 'student';
    if (isStudent) {
      submission = (await query(`SELECT s.*,a.title,a.total_marks,a.deadline,a.teacher_id,COALESCE((SELECT GROUP_CONCAT(DISTINCT c2.name ORDER BY c2.name SEPARATOR ', ') FROM assessment_classes ac2 JOIN classes c2 ON c2.id=ac2.class_id WHERE ac2.assessment_id=a.id),'Unassigned') class_name,r.id result_id,r.published_at
        FROM submissions s JOIN assessments a ON a.id=s.assessment_id
        LEFT JOIN results r ON r.submission_id=s.id AND r.student_id=? AND r.published_at IS NOT NULL
        WHERE s.id=? AND s.student_id=?`, [req.user.id, req.params.id, req.user.id]))[0];
    } else {
      submission = (await query(`SELECT s.*,a.title,a.total_marks,a.deadline,a.teacher_id,COALESCE((SELECT GROUP_CONCAT(DISTINCT c2.name ORDER BY c2.name SEPARATOR ', ') FROM assessment_classes ac2 JOIN classes c2 ON c2.id=ac2.class_id WHERE ac2.assessment_id=a.id),'Unassigned') class_name,sp.full_name student_name,u.email student_email,r.id result_id,r.published_at
        FROM submissions s JOIN assessments a ON a.id=s.assessment_id
        JOIN student_profiles sp ON sp.user_id=s.student_id JOIN users u ON u.id=s.student_id
        LEFT JOIN results r ON r.submission_id=s.id
        WHERE s.id=? AND a.teacher_id=?`, [req.params.id, req.user.id]))[0];
    }
    if (!submission) return res.status(404).json({ message: 'Submission not found' });

    const includeAnswers = !isStudent;
    const questions = await query(`SELECT aq.id assessment_question_id,aq.question_id id,aq.question_number,aq.marks,aq.display_order,
      aq.snapshot_type type,aq.snapshot_question_text question_text,
      sa.answer_text,sa.selected_option,sa.code_answer,sa.attachment_id,sa.is_marked_for_review
      ${includeAnswers ? ',aq.snapshot_correct_answer correct_answer,aq.snapshot_explanation explanation,e.awarded_marks,e.feedback,e.graded,e.is_auto_graded,e.ai_suggested_marks,e.ai_suggested_feedback' : ',CASE WHEN r.id IS NOT NULL THEN aq.snapshot_explanation ELSE NULL END explanation,CASE WHEN r.id IS NOT NULL THEN e.awarded_marks ELSE NULL END awarded_marks,CASE WHEN r.id IS NOT NULL THEN e.feedback ELSE NULL END feedback,CASE WHEN r.id IS NOT NULL THEN e.graded ELSE NULL END graded,CASE WHEN r.id IS NOT NULL THEN e.is_auto_graded ELSE NULL END is_auto_graded'}
      FROM assessment_questions aq
      LEFT JOIN student_answers sa ON sa.question_id=aq.question_id AND sa.submission_id=?
      LEFT JOIN evaluations e ON e.question_id=aq.question_id AND e.submission_id=?
      LEFT JOIN results r ON r.submission_id=?
      WHERE aq.assessment_id=? ORDER BY aq.display_order`, [submission.id, submission.id, submission.id, submission.assessment_id]);

    for (const q of questions) {
      q.options = await query(`SELECT id,option_text${includeAnswers || submission.result_id ? ',is_correct' : ''} FROM assessment_question_options WHERE assessment_question_id=? ORDER BY display_order`, [q.assessment_question_id]);
      if (q.attachment_id) q.attachment = (await query('SELECT id,original_name,mime_type,size_bytes FROM files WHERE id=?', [q.attachment_id]))[0] || null;
    }
    const result = submission.result_id ? (await query('SELECT * FROM results WHERE id=?', [submission.result_id]))[0] : null;

    // Correction details are visible to teachers reviewing the submission and
    // to the student only after that attempt's result has been published.
    let correctionHistory = [];
    if (!isStudent || result) {
      const historyRows = await query(`
        SELECT al.id,al.old_value,al.new_value,al.reason,al.created_at,
               COALESCE(NULLIF(tp.full_name,''),u.email,'Teacher') teacher_name
        FROM audit_logs al
        LEFT JOIN users u ON u.id=al.user_id
        LEFT JOIN teacher_profiles tp ON tp.user_id=al.user_id
        WHERE al.entity_type='evaluation'
          AND al.entity_id=?
          AND al.action='marks_corrected'
        ORDER BY al.created_at DESC,al.id DESC
      `, [submission.id]);

      const questionMeta = new Map(questions.map((question, index) => [
        String(question.id),
        { questionNumber: index + 1, questionText: question.question_text }
      ]));

      const parseAuditValue = value => {
        if (!value) return {};
        if (typeof value === 'object') return value;
        try { return JSON.parse(value); } catch { return {}; }
      };

      correctionHistory = historyRows.map(row => {
        const oldValue = parseAuditValue(row.old_value);
        const newValue = parseAuditValue(row.new_value);
        const questionId = Number(newValue.questionId || oldValue.questionId || 0);
        const meta = questionMeta.get(String(questionId)) || {};
        return {
          id: Number(row.id),
          questionId,
          questionNumber: meta.questionNumber || null,
          questionText: meta.questionText || '',
          previousMarks: Number(oldValue.awardedMarks ?? 0),
          correctedMarks: Number(newValue.awardedMarks ?? 0),
          previousFeedback: oldValue.feedback || '',
          correctedFeedback: newValue.feedback || '',
          reason: row.reason || '',
          teacherName: row.teacher_name || 'Teacher',
          createdAt: row.created_at
        };
      });
    }

    res.json({ submission, questions, result, correctionHistory });
  } catch (e) { next(e); }
});

export default router;
