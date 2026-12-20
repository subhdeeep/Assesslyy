import express from 'express';
import { query, pool } from '../config/db.js';
import { auth, requireRole } from '../middleware/auth.js';
import { MANUAL_TYPES } from '../services/assessment.service.js';
import { calculateResultMetrics, publishImmediateResult } from '../services/submission.service.js';
import { isEmailConfigured, sendMail } from '../services/email.service.js';
import { suggestWrittenAnswerMarks } from '../services/ai.service.js';

const router = express.Router();
router.use(auth, requireRole('teacher'));


function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function formatAssessmentDateTime(value) {
  if (!value) return 'Not specified';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return 'Not specified';

  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: true
  }).format(date);
}


router.post('/assessment/:assessmentId/reminders', async (req, res, next) => {
  try {
    const assessment = (await query(`
      SELECT id, title, start_at, deadline
      FROM assessments
      WHERE id=? AND teacher_id=?
      LIMIT 1
    `, [req.params.assessmentId, req.user.id]))[0];

    if (!assessment) {
      return res.status(404).json({ message: 'Assessment not found.' });
    }

    if (!isEmailConfigured()) {
      return res.status(503).json({
        message: 'Email delivery is not configured. Set up SMTP in backend/.env first.'
      });
    }

    const subject = String(
      req.body.subject || `Assessment Reminder: ${assessment.title}`
    ).trim().slice(0, 180);

    const body = String(req.body.message || '').trim().slice(0, 5000);

    if (!subject) return res.status(400).json({ message: 'Enter an email subject.' });
    if (!body) return res.status(400).json({ message: 'Enter a reminder message.' });

    const recipients = await query(`
      SELECT DISTINCT
        u.id,
        u.email,
        COALESCE(NULLIF(sp.full_name,''),u.email) AS student_name
      FROM assessment_classes ac
      JOIN class_members cm
        ON cm.class_id=ac.class_id AND cm.status='active'
      JOIN users u
        ON u.id=cm.student_id
        AND u.role='student'
        AND u.status='active'
      LEFT JOIN student_profiles sp ON sp.user_id=u.id
      WHERE ac.assessment_id=?
        AND NOT EXISTS (
          SELECT 1
          FROM submissions s
          WHERE s.assessment_id=ac.assessment_id
            AND s.student_id=cm.student_id
            AND s.attempt_number=1
            AND s.status IN ('submitted','evaluating','evaluated')
        )
      ORDER BY student_name ASC,u.email ASC
      LIMIT 500
    `, [assessment.id]);

    if (!recipients.length) {
      return res.json({
        requested: 0,
        sent: 0,
        failed: 0,
        message: 'Every enrolled student has already submitted.'
      });
    }

    const teacherName =
      (await query(
        'SELECT full_name FROM teacher_profiles WHERE user_id=? LIMIT 1',
        [req.user.id]
      ))[0]?.full_name || 'Your Teacher';

    const startTime = formatAssessmentDateTime(assessment.start_at);
    const deadline = formatAssessmentDateTime(assessment.deadline);

    let sent = 0;
    const failures = [];

    for (let offset = 0; offset < recipients.length; offset += 8) {
      const batch = recipients.slice(offset, offset + 8);

      const outcomes = await Promise.all(batch.map(async student => {
        try {
          const personalized = body
            .replaceAll('{{studentName}}', student.student_name)
            .replaceAll('{{assessmentTitle}}', assessment.title)
            .replaceAll('{{startTime}}', startTime)
            .replaceAll('{{deadline}}', deadline)
            .replaceAll('{{teacherName}}', teacherName);

          const messageHtml = escapeHtml(personalized)

            .replace(/\n/g, '<br>');

          const textBody = `${personalized}

ASSESSMENT SCHEDULE
Assessment: ${assessment.title}
Starting Time: ${startTime}
Submission Deadline: ${deadline}

Best wishes!
${teacherName}
Assessly – Academic Assessment Platform`;

          const htmlBody = `
            <div style="margin:0;padding:30px 12px;background:#f3f6fb;font-family:Arial,Helvetica,sans-serif;color:#263449;">
              <div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">

                <div style="background:#10243b;padding:25px 30px;">
                  <div style="font-size:23px;font-weight:700;color:#ffffff;">
                    Assessly
                  </div>
                  <div style="font-size:13px;color:#c5d5e7;margin-top:6px;">
                    Academic Assessment Platform
                  </div>
                </div>

                <div style="padding:30px;">
                  <h2 style="font-size:21px;color:#172b45;margin:0 0 20px;">
                    Assessment Reminder
                  </h2>

                  <div style="font-size:14px;line-height:1.8;color:#36465a;">
                    ${messageHtml}
                  </div>

                  <div style="margin:25px 0;padding:20px;background:#f5f8fc;border:1px solid #e1e8f0;border-radius:9px;">
                    <div style="font-size:16px;font-weight:700;color:#172b45;margin-bottom:15px;">
                      Assessment Schedule
                    </div>

                    <p style="margin:10px 0;font-size:14px;">
                      <strong>Assessment:</strong>
                      ${escapeHtml(assessment.title)}
                    </p>

                    <p style="margin:10px 0;font-size:14px;">
                      <strong>Starting Time:</strong>
                      ${escapeHtml(startTime)}
                    </p>

                    <p style="margin:10px 0;font-size:14px;">
                      <strong>Submission Deadline:</strong>
                      <span style="color:#c2410c;font-weight:700;">
                        ${escapeHtml(deadline)}
                      </span>
                    </p>
                  </div>

                  <p style="font-size:14px;line-height:1.7;color:#36465a;">
                    We wish you the very best with your assessment.
                    Stay focused, manage your time well, and have a productive day!
                  </p>

                  <div style="margin-top:25px;border-top:1px solid #e5eaf0;padding-top:20px;font-size:14px;line-height:1.7;">
                    <strong style="color:#172b45;">Best Regards,</strong><br>
                    ${escapeHtml(teacherName)}<br>
                    <span style="color:#718096;">Assessly Team</span>
                  </div>
                </div>

                <div style="background:#f8fafc;padding:16px 25px;text-align:center;font-size:12px;color:#8491a3;">
                  This is an automated assessment reminder from Assessly.
                </div>

              </div>
            </div>
          `;

          await sendMail({
            to: student.email,
            subject,
            text: textBody,
            html: htmlBody
          });

          return { sent: true };

        } catch (error) {
          return {
            sent: false,
            failure: {
              email: student.email,
              message: String(error?.message || 'Email failed').slice(0, 240)
            }
          };
        }
      }));

      sent += outcomes.filter(item => item.sent).length;
      failures.push(
        ...outcomes.filter(item => !item.sent).map(item => item.failure)
      );
    }

    if (!sent && failures.length) {
      return res.status(502).json({
        message: 'No reminder emails could be delivered. Check SMTP configuration.',
        requested: recipients.length,
        sent,
        failed: failures.length,
        failures
      });
    }

    res.json({
      requested: recipients.length,
      sent,
      failed: failures.length,
      failures
    });

  } catch (error) {
    next(error);
  }
});


router.post('/submissions/:submissionId/questions/:questionId/suggest', async (req, res, next) => {
  try {
    const row = (await query(`
      SELECT s.id submission_id,s.status submission_status,aq.question_id,aq.snapshot_type type,
             aq.snapshot_question_text question_text,aq.snapshot_correct_answer reference_answer,
             aq.snapshot_explanation explanation,aq.marks,sa.answer_text,sa.code_answer,sa.attachment_id,
             e.ai_suggested_marks,e.ai_suggested_feedback
      FROM submissions s
      JOIN assessments a ON a.id=s.assessment_id
      JOIN assessment_questions aq ON aq.assessment_id=s.assessment_id AND aq.question_id=?
      LEFT JOIN student_answers sa ON sa.submission_id=s.id AND sa.question_id=aq.question_id
      LEFT JOIN evaluations e ON e.submission_id=s.id AND e.question_id=aq.question_id
      WHERE s.id=? AND a.teacher_id=? LIMIT 1
    `, [req.params.questionId, req.params.submissionId, req.user.id]))[0];
    if (!row) return res.status(404).json({ message: 'Evaluation item not found.' });
    if (!MANUAL_TYPES.has(row.type)) return res.status(400).json({ message: 'AI marking suggestions are only available for written and coding questions.' });
    if (row.submission_status === 'in_progress') return res.status(409).json({ message: 'The student has not submitted this attempt yet.' });
    const answer = String(row.answer_text || row.code_answer || '').trim();
    if (!answer && !row.attachment_id) return res.status(400).json({ message: 'The student did not provide a written answer to evaluate.' });
    if (!answer && row.attachment_id) return res.status(400).json({ message: 'This answer is an attachment. Download and review it manually; AI suggestions for uploaded answer files are not supported yet.' });

    const suggestion = await suggestWrittenAnswerMarks({
      questionText: row.question_text,
      answerText: answer,
      referenceAnswer: row.reference_answer || '',
      explanation: row.explanation || '',
      questionType: row.type,
      maxMarks: row.marks
    });
    await query(
      'UPDATE evaluations SET ai_suggested_marks=?,ai_suggested_feedback=? WHERE submission_id=? AND question_id=?',
      [suggestion.suggestedMarks, suggestion.feedback || null, row.submission_id, row.question_id]
    );
    res.json({ suggestion, maxMarks: Number(row.marks), isProvisional: true });
  } catch (e) { next(e); }
});

async function writeRetakeNotification(conn, studentId, assessment, attemptNumber, scope) {
  const [preferences] = await conn.execute(
    'SELECT new_assessment FROM notification_preferences WHERE user_id=? LIMIT 1',
    [studentId]
  );
  if (Number(preferences[0]?.new_assessment ?? 1) !== 1) return;
  const message = scope === 'all'
    ? `Your teacher has granted you Attempt #${attemptNumber} for ${assessment.title}. Your previous attempt and its result are preserved.`
    : `Your teacher has granted you another attempt for ${assessment.title}. You can now start Attempt #${attemptNumber}. Your previous work is preserved.`;
  await conn.execute(
    'INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)',
    [studentId, 'assessment_retake_granted', 'Another attempt is available', message, JSON.stringify({ assessmentId: Number(assessment.id), attemptNumber, scope })]
  );
}

router.patch('/assessment/:assessmentId/retake-policy', async (req, res, next) => {
  try {
    const policy = req.body?.resultPolicy;
    if (!['highest', 'latest'].includes(policy)) {
      return res.status(400).json({ message: 'Choose highest or latest attempt as the final result policy.' });
    }
    const owned = (await query(
      'SELECT id FROM assessments WHERE id=? AND teacher_id=? LIMIT 1',
      [req.params.assessmentId, req.user.id]
    ))[0];
    if (!owned) return res.status(404).json({ message: 'Assessment not found.' });
    await query(
      'UPDATE assessments SET retake_result_policy=? WHERE id=? AND teacher_id=?',
      [policy, req.params.assessmentId, req.user.id]
    );
    await query(
      'INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)',
      [req.user.id, 'assessment', req.params.assessmentId, 'retake_result_policy_updated', JSON.stringify({ resultPolicy: policy })]
    );
    res.json({ ok: true, resultPolicy: policy });
  } catch (error) { next(error); }
});

router.post('/assessment/:assessmentId/retake', async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [assessmentRows] = await conn.execute(
      'SELECT id,title FROM assessments WHERE id=? AND teacher_id=? FOR UPDATE',
      [req.params.assessmentId, req.user.id]
    );
    const assessment = assessmentRows[0];
    if (!assessment) {
      await conn.rollback();
      return res.status(404).json({ message: 'Assessment not found.' });
    }
    const studentId = Number(req.body?.studentId);
    if (!Number.isSafeInteger(studentId) || studentId <= 0) {
      await conn.rollback();
      return res.status(400).json({ message: 'Select a valid student.' });
    }
    const [membershipRows] = await conn.execute(`
      SELECT cm.student_id
      FROM assessment_classes ac
      JOIN class_members cm ON cm.class_id=ac.class_id AND cm.status='active'
      JOIN users u ON u.id=cm.student_id AND u.role='student' AND u.status='active'
      WHERE ac.assessment_id=? AND cm.student_id=?
      LIMIT 1 FOR UPDATE
    `, [assessment.id, studentId]);
    if (!membershipRows[0]) {
      await conn.rollback();
      return res.status(404).json({ message: 'This student is not an active member of a class assigned to the assessment.' });
    }
    const [latestRows] = await conn.execute(`
      SELECT id,attempt_number,status FROM submissions
      WHERE assessment_id=? AND student_id=?
      ORDER BY attempt_number DESC LIMIT 1 FOR UPDATE
    `, [assessment.id, studentId]);
    const latest = latestRows[0];
    if (!latest) {
      await conn.rollback();
      return res.status(409).json({ message: 'This student has not attempted the assessment yet. They can use their first attempt normally.' });
    }
    if (latest.status === 'in_progress') {
      await conn.rollback();
      return res.status(409).json({ message: 'This student already has an attempt in progress. Wait until it is submitted before granting another attempt.' });
    }
    const nextAttempt = Number(latest.attempt_number) + 1;
    const [existingRows] = await conn.execute(`
      SELECT id FROM assessment_retake_grants
      WHERE assessment_id=? AND student_id=? AND attempt_number=? AND used_at IS NULL
      LIMIT 1 FOR UPDATE
    `, [assessment.id, studentId, nextAttempt]);
    if (existingRows[0]) {
      await conn.rollback();
      return res.status(409).json({ message: `Attempt #${nextAttempt} is already available to this student.` });
    }
    await conn.execute(`
      INSERT INTO assessment_retake_grants(assessment_id,student_id,attempt_number,granted_by,grant_scope)
      VALUES(?,?,?,?,'individual')
    `, [assessment.id, studentId, nextAttempt, req.user.id]);
    await writeRetakeNotification(conn, studentId, assessment, nextAttempt, 'individual');
    await conn.execute(
      'INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)',
      [req.user.id, 'assessment', assessment.id, 'individual_retake_granted', JSON.stringify({ studentId, attemptNumber: nextAttempt, previousSubmissionId: latest.id })]
    );
    await conn.commit();
    res.json({ ok: true, granted: 1, studentId, attemptNumber: nextAttempt });
  } catch (error) {
    try { await conn.rollback(); } catch { }
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'This retake has already been granted.' });
    next(error);
  } finally { conn.release(); }
});

router.post('/assessment/:assessmentId/retake-all', async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [assessmentRows] = await conn.execute(
      'SELECT id,title FROM assessments WHERE id=? AND teacher_id=? FOR UPDATE',
      [req.params.assessmentId, req.user.id]
    );
    const assessment = assessmentRows[0];
    if (!assessment) {
      await conn.rollback();
      return res.status(404).json({ message: 'Assessment not found.' });
    }
    const [students] = await conn.execute(`
      SELECT cm.student_id,
        (SELECT s.id FROM submissions s WHERE s.assessment_id=? AND s.student_id=cm.student_id ORDER BY s.attempt_number DESC LIMIT 1) latest_submission_id,
        (SELECT s.attempt_number FROM submissions s WHERE s.assessment_id=? AND s.student_id=cm.student_id ORDER BY s.attempt_number DESC LIMIT 1) latest_attempt_number,
        (SELECT s.status FROM submissions s WHERE s.assessment_id=? AND s.student_id=cm.student_id ORDER BY s.attempt_number DESC LIMIT 1) latest_status
      FROM assessment_classes ac
      JOIN class_members cm ON cm.class_id=ac.class_id AND cm.status='active'
      JOIN users u ON u.id=cm.student_id AND u.role='student' AND u.status='active'
      WHERE ac.assessment_id=?
      GROUP BY cm.student_id
      ORDER BY cm.student_id
    `, [assessment.id, assessment.id, assessment.id, assessment.id]);

    let granted = 0;
    let skippedInProgress = 0;
    let skippedNoAttempt = 0;
    let skippedAlreadyAvailable = 0;
    const grantedStudents = [];
    for (const student of students) {
      if (!student.latest_submission_id) { skippedNoAttempt += 1; continue; }
      if (student.latest_status === 'in_progress') { skippedInProgress += 1; continue; }
      const nextAttempt = Number(student.latest_attempt_number) + 1;
      const [existingRows] = await conn.execute(`
        SELECT id FROM assessment_retake_grants
        WHERE assessment_id=? AND student_id=? AND attempt_number=? AND used_at IS NULL
        LIMIT 1 FOR UPDATE
      `, [assessment.id, student.student_id, nextAttempt]);
      if (existingRows[0]) { skippedAlreadyAvailable += 1; continue; }
      await conn.execute(`
        INSERT INTO assessment_retake_grants(assessment_id,student_id,attempt_number,granted_by,grant_scope)
        VALUES(?,?,?,?,'all')
      `, [assessment.id, student.student_id, nextAttempt, req.user.id]);
      await writeRetakeNotification(conn, student.student_id, assessment, nextAttempt, 'all');
      grantedStudents.push({ studentId: Number(student.student_id), attemptNumber: nextAttempt });
      granted += 1;
    }
    await conn.execute(
      'INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)',
      [req.user.id, 'assessment', assessment.id, 'class_retake_all_granted', JSON.stringify({ granted, skippedInProgress, skippedNoAttempt, skippedAlreadyAvailable, students: grantedStudents })]
    );
    await conn.commit();
    res.json({ ok: true, granted, skippedInProgress, skippedNoAttempt, skippedAlreadyAvailable });
  } catch (error) {
    try { await conn.rollback(); } catch { }
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'One or more retake permissions were already granted. Refresh the submissions page and try again.' });
    next(error);
  } finally { conn.release(); }
});


router.get('/assessment/:assessmentId/submissions', async (req, res, next) => {
  try {
    const assessmentId = req.params.assessmentId;

    // Assessment information and assigned classes
    const assessment = (await query(`
      SELECT
        a.id,
        a.title,
        a.total_marks,
        a.status,
        a.retake_result_policy,
        COALESCE(
          (
            SELECT GROUP_CONCAT(
              DISTINCT c.name ORDER BY c.name SEPARATOR ', '
            )
            FROM assessment_classes ac
            JOIN classes c ON c.id=ac.class_id
            WHERE ac.assessment_id=a.id
          ),
          ''
        ) AS class_name
      FROM assessments a
      WHERE a.id=? AND a.teacher_id=?
      LIMIT 1
    `, [assessmentId, req.user.id]))[0];

    if (!assessment) {
      return res.status(404).json({ message: 'Assessment not found.' });
    }

    // Latest submission and evaluation details for each enrolled student
    const rows = await query(`
      SELECT DISTINCT
        cm.student_id,
        sp.full_name AS student_name,
        u.email,

        (SELECT sx.id
         FROM submissions sx
         WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
         ORDER BY sx.attempt_number DESC, sx.id DESC
         LIMIT 1) AS submission_id,

        (SELECT sx.status
         FROM submissions sx
         WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
         ORDER BY sx.attempt_number DESC, sx.id DESC
         LIMIT 1) AS submission_status,

        (SELECT sx.attempt_number
         FROM submissions sx
         WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
         ORDER BY sx.attempt_number DESC, sx.id DESC
         LIMIT 1) AS attempt_number,

        (SELECT sx.started_at
         FROM submissions sx
         WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
         ORDER BY sx.attempt_number DESC, sx.id DESC
         LIMIT 1) AS started_at,

        (SELECT sx.submitted_at
         FROM submissions sx
         WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
         ORDER BY sx.attempt_number DESC, sx.id DESC
         LIMIT 1) AS submitted_at,

        (SELECT COUNT(*)
         FROM submissions sx
         WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
        ) AS attempt_count,

        EXISTS(
          SELECT 1
          FROM assessment_retake_grants rg
          WHERE rg.assessment_id=?
            AND rg.student_id=cm.student_id
            AND rg.attempt_number=COALESCE(
              (
                SELECT MAX(sx.attempt_number)
                FROM submissions sx
                WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
              ), 0
            ) + 1
            AND rg.used_at IS NULL
        ) AS retake_available,

        COALESCE(
          (
            SELECT SUM(
              CASE WHEN e.is_auto_graded=1 AND e.graded=1
              THEN e.awarded_marks ELSE 0 END
            )
            FROM evaluations e
            WHERE e.submission_id=(
              SELECT sx.id
              FROM submissions sx
              WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
              ORDER BY sx.attempt_number DESC, sx.id DESC
              LIMIT 1
            )
          ), 0
        ) AS auto_score,

        COALESCE(
          (
            SELECT SUM(
              CASE WHEN e.graded=1 THEN e.awarded_marks ELSE 0 END
            )
            FROM evaluations e
            WHERE e.submission_id=(
              SELECT sx.id
              FROM submissions sx
              WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
              ORDER BY sx.attempt_number DESC, sx.id DESC
              LIMIT 1
            )
          ), 0
        ) AS graded_score,

        (
          SELECT COUNT(*)
          FROM evaluations e
          WHERE e.submission_id=(
            SELECT sx.id
            FROM submissions sx
            WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
            ORDER BY sx.attempt_number DESC, sx.id DESC
            LIMIT 1
          )
          AND e.graded=0
        ) AS pending_count,

        (SELECT r.id
         FROM results r
         WHERE r.submission_id=(
           SELECT sx.id
           FROM submissions sx
           WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
           ORDER BY sx.attempt_number DESC, sx.id DESC
           LIMIT 1
         )
         AND r.published_at IS NOT NULL
         ORDER BY r.id DESC
         LIMIT 1) AS result_id,

        (SELECT r.obtained_marks
         FROM results r
         WHERE r.submission_id=(
           SELECT sx.id
           FROM submissions sx
           WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
           ORDER BY sx.attempt_number DESC, sx.id DESC
           LIMIT 1
         )
         AND r.published_at IS NOT NULL
         ORDER BY r.id DESC
         LIMIT 1) AS obtained_marks,

        (SELECT r.percentage
         FROM results r
         WHERE r.submission_id=(
           SELECT sx.id
           FROM submissions sx
           WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
           ORDER BY sx.attempt_number DESC, sx.id DESC
           LIMIT 1
         )
         AND r.published_at IS NOT NULL
         ORDER BY r.id DESC
         LIMIT 1) AS percentage,

        (SELECT r.published_at
         FROM results r
         WHERE r.submission_id=(
           SELECT sx.id
           FROM submissions sx
           WHERE sx.assessment_id=? AND sx.student_id=cm.student_id
           ORDER BY sx.attempt_number DESC, sx.id DESC
           LIMIT 1
         )
         AND r.published_at IS NOT NULL
         ORDER BY r.id DESC
         LIMIT 1) AS published_at

      FROM assessment_classes ac
      JOIN class_members cm
        ON cm.class_id=ac.class_id AND cm.status='active'
      JOIN users u
        ON u.id=cm.student_id
        AND u.role='student'
        AND u.status='active'
      JOIN student_profiles sp
        ON sp.user_id=cm.student_id

      WHERE ac.assessment_id=?
      ORDER BY sp.full_name
    `, Array(16).fill(assessment.id));

    // All attempts, without outer GROUP BY
    const attempts = await query(`
      SELECT
        s.id AS submission_id,
        s.student_id,
        s.attempt_number,
        s.status AS submission_status,
        s.started_at,
        s.submitted_at,

        COALESCE(
          (
            SELECT SUM(
              CASE WHEN e.is_auto_graded=1 AND e.graded=1
              THEN e.awarded_marks ELSE 0 END
            )
            FROM evaluations e
            WHERE e.submission_id=s.id
          ), 0
        ) AS auto_score,

        (
          SELECT COUNT(*)
          FROM evaluations e
          WHERE e.submission_id=s.id AND e.graded=0
        ) AS pending_count,

        (SELECT r.id FROM results r
         WHERE r.submission_id=s.id AND r.published_at IS NOT NULL
         ORDER BY r.id DESC LIMIT 1) AS result_id,

        (SELECT r.obtained_marks FROM results r
         WHERE r.submission_id=s.id AND r.published_at IS NOT NULL
         ORDER BY r.id DESC LIMIT 1) AS obtained_marks,

        (SELECT r.percentage FROM results r
         WHERE r.submission_id=s.id AND r.published_at IS NOT NULL
         ORDER BY r.id DESC LIMIT 1) AS percentage,

        (SELECT r.published_at FROM results r
         WHERE r.submission_id=s.id AND r.published_at IS NOT NULL
         ORDER BY r.id DESC LIMIT 1) AS published_at

      FROM submissions s
      WHERE s.assessment_id=?
      ORDER BY s.student_id, s.attempt_number DESC, s.id DESC
    `, [assessment.id]);

    const attemptsByStudent = new Map();

    for (const attempt of attempts) {
      const key = String(attempt.student_id);

      if (!attemptsByStudent.has(key)) {
        attemptsByStudent.set(key, []);
      }

      attemptsByStudent.get(key).push(attempt);
    }

    const submissions = rows.map(row => ({
      ...row,
      attempts: attemptsByStudent.get(String(row.student_id)) || []
    }));

    res.json({ assessment, submissions });

  } catch (e) {
    console.error('[ASSESSMENT SUBMISSIONS ERROR]', e);
    next(e);
  }
});



router.get('/pending', async (req, res, next) => {
  try {
    const rows = await query(`
      SELECT
        s.id,
        s.attempt_number,
        s.status,
        s.submitted_at,
        a.id AS assessment_id,
        a.title,
        a.total_marks,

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

        sp.full_name AS student_name,

        COALESCE(
          (
            SELECT SUM(
              CASE WHEN e.graded=1 THEN e.awarded_marks ELSE 0 END
            )
            FROM evaluations e
            WHERE e.submission_id=s.id
          ), 0
        ) AS obtained_marks,

        (
          SELECT COUNT(*)
          FROM evaluations e
          WHERE e.submission_id=s.id
            AND e.graded=0
        ) AS pending_count

      FROM submissions s

      JOIN assessments a ON a.id=s.assessment_id
      JOIN student_profiles sp ON sp.user_id=s.student_id

      WHERE a.teacher_id=?
        AND s.status IN ('evaluating','evaluated','submitted')

        AND NOT EXISTS (
          SELECT 1
          FROM results r
          WHERE r.submission_id=s.id
        )

        AND EXISTS (
          SELECT 1
          FROM evaluations e
          WHERE e.submission_id=s.id
            AND e.graded=0
        )

      ORDER BY pending_count DESC, s.submitted_at DESC
    `, [req.user.id]);

    res.json({ submissions: rows });
  } catch (e) {
    next(e);
  }
});


router.put('/submissions/:submissionId/questions/:questionId', async (req, res, next) => {
  const conn = await pool.getConnection();
  let transactionStarted = false;
  try {
    await conn.beginTransaction();
    transactionStarted = true;
    const [ownsRows] = await conn.execute(`
      SELECT s.id,s.student_id,s.status submission_status,aq.snapshot_type type,aq.marks,a.teacher_id,e.awarded_marks,e.feedback,e.graded
      FROM submissions s
      JOIN assessments a ON a.id=s.assessment_id
      JOIN assessment_questions aq ON aq.assessment_id=a.id AND aq.question_id=?
      LEFT JOIN evaluations e ON e.submission_id=s.id AND e.question_id=aq.question_id
      WHERE s.id=? AND a.teacher_id=?
      FOR UPDATE
    `, [req.params.questionId, req.params.submissionId, req.user.id]);
    const owns = ownsRows[0];
    if (!owns) return res.status(404).json({ message: 'Evaluation item not found' });
    if (owns.submission_status === 'in_progress') return res.status(409).json({ message: 'The student has not submitted this attempt yet.' });
    if (!MANUAL_TYPES.has(owns.type)) return res.status(400).json({ message: 'This question type is auto-graded and does not require teacher marking.' });
    const awarded = Number(req.body.awardedMarks);
    if (!Number.isFinite(awarded) || awarded < 0 || awarded > Number(owns.marks)) {
      return res.status(400).json({ message: `Marks must be between 0 and ${owns.marks}.` });
    }

    const nextFeedback = String(req.body.feedback || '').trim().slice(0, 4000);
    const previousMarks = Number(owns.awarded_marks ?? 0);
    const previousFeedback = String(owns.feedback || '').trim();
    const previouslyGraded = Number(owns.graded) === 1 || owns.graded === true;
    const valuesChanged = previousMarks !== awarded || previousFeedback !== nextFeedback;
    const correctionReason = String(req.body.reason || '').trim().slice(0, 500);

    if (previouslyGraded && valuesChanged && correctionReason.length < 5) {
      return res.status(400).json({ message: 'Enter a correction reason (at least 5 characters) before saving revised marks.' });
    }

    await conn.execute(`
      INSERT INTO evaluations(submission_id,question_id,evaluator_id,max_marks,awarded_marks,feedback,graded,is_auto_graded)
      VALUES(?,?,?,?,?,?,1,0)
      ON DUPLICATE KEY UPDATE awarded_marks=VALUES(awarded_marks),feedback=VALUES(feedback),graded=1,is_auto_graded=0,evaluator_id=VALUES(evaluator_id),max_marks=VALUES(max_marks)
    `, [req.params.submissionId, req.params.questionId, req.user.id, owns.marks, awarded, nextFeedback || null]);

    if (!previouslyGraded || valuesChanged) {
      const action = previouslyGraded ? 'marks_corrected' : 'marks_updated';
      const oldValue = {
        questionId: Number(req.params.questionId),
        awardedMarks: previousMarks,
        feedback: previousFeedback || null
      };
      const newValue = {
        questionId: Number(req.params.questionId),
        awardedMarks: awarded,
        feedback: nextFeedback || null
      };
      await conn.execute(
        `INSERT INTO audit_logs(user_id,entity_type,entity_id,action,old_value,new_value,reason) VALUES(?,?,?,?,?,?,?)`,
        [req.user.id, 'evaluation', req.params.submissionId, action, JSON.stringify(oldValue), JSON.stringify(newValue), previouslyGraded ? correctionReason : null]
      );
    }
    if (nextFeedback && nextFeedback !== String(owns.feedback || '').trim()) {
      const [studentPrefRows] = await conn.execute('SELECT teacher_feedback FROM notification_preferences WHERE user_id=? LIMIT 1', [owns.student_id]);
      if (Number(studentPrefRows[0]?.teacher_feedback ?? 1) === 1) {
        const [assessmentRows] = await conn.execute(`SELECT a.title,aq.snapshot_question_text FROM submissions s JOIN assessments a ON a.id=s.assessment_id JOIN assessment_questions aq ON aq.assessment_id=s.assessment_id AND aq.question_id=? WHERE s.id=? LIMIT 1`, [req.params.questionId, req.params.submissionId]);
        const assessment = assessmentRows[0];
        await conn.execute(
          'INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)',
          [owns.student_id, 'teacher_feedback', 'New teacher feedback', `${assessment?.title || 'Your assessment'}: your teacher added feedback to an answer.`, JSON.stringify({ submissionId: Number(req.params.submissionId), questionId: Number(req.params.questionId) })]
        );
      }
    }
    const [remainingRows] = await conn.execute('SELECT COUNT(*) n FROM evaluations WHERE submission_id=? AND graded=0', [req.params.submissionId]);
    const remaining = Number(remainingRows[0]?.n || 0);
    await conn.execute('UPDATE submissions SET status=? WHERE id=?', [remaining === 0 ? 'evaluated' : 'evaluating', req.params.submissionId]);

    let resultRevised = false;
    if (remaining === 0) {
      const [publishedRows] = await conn.execute(
        'SELECT id,student_id,assessment_id,result_id FROM results WHERE submission_id=? AND published_at IS NOT NULL FOR UPDATE',
        [req.params.submissionId]
      );

      if (publishedRows[0]) {
        const [scoreRows] = await conn.execute(
          'SELECT COALESCE(SUM(awarded_marks),0) obtained FROM evaluations WHERE submission_id=? AND graded=1',
          [req.params.submissionId]
        );
        const [assessmentRows] = await conn.execute(
          'SELECT a.total_marks,a.title FROM assessments a JOIN submissions s ON s.assessment_id=a.id WHERE s.id=? LIMIT 1',
          [req.params.submissionId]
        );
        const metrics = calculateResultMetrics(assessmentRows[0]?.total_marks, scoreRows[0]?.obtained);
        await conn.execute(
          'UPDATE results SET total_marks=?,obtained_marks=?,percentage=?,grade=? WHERE id=?',
          [metrics.total, metrics.obtained, metrics.percentage, metrics.grade, publishedRows[0].id]
        );

        if (previouslyGraded && valuesChanged) {
          const [studentPrefRows] = await conn.execute(
            'SELECT result_published FROM notification_preferences WHERE user_id=? LIMIT 1',
            [owns.student_id]
          );
          if (Number(studentPrefRows[0]?.result_published ?? 1) === 1) {
            await conn.execute(
              'INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)',
              [
                owns.student_id,
                'result_corrected',
                'Your result was corrected',
                `${assessmentRows[0]?.title || 'Your assessment'}: your teacher updated your marks or feedback. Your current score is ${metrics.obtained}/${metrics.total} (${metrics.percentage}%).`,
                JSON.stringify({ submissionId: Number(req.params.submissionId), resultId: publishedRows[0].result_id })
              ]
            );
          }
        }
        resultRevised = previouslyGraded && valuesChanged;
      } else {
        await publishImmediateResult(conn, req.params.submissionId);
      }
    }

    await conn.commit();
    transactionStarted = false;
    res.json({ ok: true, remaining, resultRevised });
  } catch (e) { if (transactionStarted) { await conn.rollback(); transactionStarted = false; } next(e); }
  finally { if (transactionStarted) await conn.rollback(); conn.release(); }
});

router.post('/submissions/:submissionId/publish-result', async (req, res, next) => {
  const conn = await pool.getConnection();
  let transactionStarted = false;
  try {
    await conn.beginTransaction();
    transactionStarted = true;
    const [submissionRows] = await conn.execute(`
      SELECT s.id,s.assessment_id,s.student_id,s.status,a.teacher_id,a.total_marks,a.title
      FROM submissions s JOIN assessments a ON a.id=s.assessment_id
      WHERE s.id=? AND a.teacher_id=? FOR UPDATE
    `, [req.params.submissionId, req.user.id]);
    const submission = submissionRows[0];
    if (!submission) return res.status(404).json({ message: 'Submission not found' });
    if (submission.status === 'in_progress') return res.status(409).json({ message: 'The student has not submitted this attempt yet.' });
    const [pendingRows] = await conn.execute('SELECT COUNT(*) n FROM evaluations WHERE submission_id=? AND graded=0', [submission.id]);
    const pending = Number(pendingRows[0].n);
    if (pending) return res.status(400).json({ message: `${pending} written question(s) still need grading.` });
    const [scoreRows] = await conn.execute('SELECT COALESCE(SUM(awarded_marks),0) n FROM evaluations WHERE submission_id=? AND graded=1', [submission.id]);
    const { obtained, total, percentage, grade } = calculateResultMetrics(submission.total_marks, scoreRows[0].n);
    const resultId = `ASL-${submission.id}`;
    const remarks = String(req.body.remarks || '').trim().slice(0, 2000) || null;
    await conn.execute(`INSERT INTO results(submission_id,student_id,assessment_id,total_marks,obtained_marks,percentage,grade,remarks,result_id,published_at) VALUES(?,?,?,?,?,?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE total_marks=VALUES(total_marks),obtained_marks=VALUES(obtained_marks),percentage=VALUES(percentage),grade=VALUES(grade),remarks=VALUES(remarks),published_at=NOW()`, [submission.id, submission.student_id, submission.assessment_id, total, obtained, percentage, grade, remarks, resultId]);
    await conn.execute("UPDATE submissions SET status='evaluated' WHERE id=?", [submission.id]);
    const [prefRows] = await conn.execute('SELECT result_published FROM notification_preferences WHERE user_id=?', [submission.student_id]);
    const pref = prefRows[0];
    if (Number(pref?.result_published ?? 1) === 1) {
      const [existingRows] = await conn.execute("SELECT id FROM notifications WHERE user_id=? AND type='result_published' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.submissionId'))=CAST(? AS CHAR) LIMIT 1", [submission.student_id, submission.id]);
      if (!existingRows.length) await conn.execute('INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)', [submission.student_id, 'result_published', 'Result published', `${submission.title}: ${obtained}/${total} (${percentage}%).`, JSON.stringify({ resultId, submissionId: submission.id })]);
    }
    await conn.commit();
    transactionStarted = false;
    res.json({ ok: true, resultId, obtained, total, percentage, grade });
  } catch (e) { if (transactionStarted) { await conn.rollback(); transactionStarted = false; } next(e); }
  finally { if (transactionStarted) await conn.rollback(); conn.release(); }
});

export default router;
