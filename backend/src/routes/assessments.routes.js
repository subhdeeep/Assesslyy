import express from 'express';
import { query, pool } from '../config/db.js';
import { auth, requireRole } from '../middleware/auth.js';
import { getAssessmentQuestionSnapshots, snapshotQuestion, recalcTotalMarks, ALL_QUESTION_TYPES } from '../services/assessment.service.js';
import { studentHasAssessmentClass, studentHasInProgressAssessment } from '../services/class-management.service.js';
import { toUtcMysql, assertChronological } from '../utils/datetime.js';
import { finalizeSubmission } from '../services/submission.service.js';

const router = express.Router();
router.use(auth);
const PUBLIC_STUDENT_STATUSES = ['published', 'active', 'closed', 'evaluated', 'results_published'];
const STARTABLE_STUDENT_STATUSES = new Set(['published', 'active']);

function parseDurationMinutes(value) {
  if (value === null || value === undefined || value === '') return null;
  const raw = String(value).trim();
  if (/^\d{1,3}:\d{2}$/.test(raw)) {
    const [hours, minutes] = raw.split(':').map(Number);
    if (minutes > 59) {
      const error = new Error('Duration minutes must be between 00 and 59.');
      error.status = 400;
      throw error;
    }
    const total = hours * 60 + minutes;
    return total > 0 ? total : null;
  }
  const total = Number(raw);
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.round(total);
}

function normalizeClassIds(body) {
  const raw = Array.isArray(body?.classIds) ? body.classIds : [body?.classId];
  return [...new Set(raw.map(Number).filter(Boolean))];
}

async function assertOwnedClasses(classIds, teacherId, connection = null) {
  if (!classIds.length) {
    const error = new Error('Select at least one class for this question paper.');
    error.status = 400;
    throw error;
  }
  const placeholders = classIds.map(() => '?').join(',');
  const sql = `SELECT id FROM classes WHERE teacher_id=? AND id IN (${placeholders})${connection ? ' FOR UPDATE' : ''}`;
  const rows = connection
    ? (await connection.execute(sql, [teacherId, ...classIds]))[0]
    : await query(sql, [teacherId, ...classIds]);
  const owned = new Set(rows.map((r) => Number(r.id)));
  if (owned.size !== classIds.length) {
    const error = new Error('One or more selected classes are unavailable. Check that they belong to you.');
    error.status = 403;
    throw error;
  }
}

async function attachTargets(assessment) {
  const targetClasses = await query(
    `SELECT c.id,c.name,c.section,c.batch_year,c.class_code
     FROM assessment_classes ac
     JOIN classes c ON c.id=ac.class_id
     WHERE ac.assessment_id=?
     ORDER BY c.name,c.section,c.batch_year`,
    [assessment.id]
  );
  assessment.target_classes = targetClasses;
  assessment.class_ids = targetClasses.map((c) => Number(c.id));
  assessment.class_name = targetClasses.map((c) => c.name).join(', ') || assessment.class_name || '';
  return assessment;
}


router.get('/', async (req, res, next) => {
  try {
    let rows;

    if (req.user.role === 'teacher') {
      rows = await query(`
        SELECT
          a.id,
          a.class_id,
          a.title,
          a.total_marks,
          a.deadline,
          a.start_at,
          a.duration_minutes,
          a.attempts_allowed,
          at.name AS assessment_type_name,
          a.randomize_questions,
          a.randomize_options,
          a.negative_marking,
          a.auto_submit,
          a.result_visibility,
          a.status,
          a.created_at,

          COALESCE(
            (
              SELECT GROUP_CONCAT(
                DISTINCT tc.name ORDER BY tc.name SEPARATOR ', '
              )
              FROM assessment_classes ac
              JOIN classes tc ON tc.id=ac.class_id
              WHERE ac.assessment_id=a.id
            ),
            c.name,
            'Unassigned'
          ) AS class_name,

          (
            SELECT COUNT(DISTINCT ac.class_id)
            FROM assessment_classes ac
            WHERE ac.assessment_id=a.id
          ) AS target_class_count,

          COALESCE(
            (
              SELECT GROUP_CONCAT(
                DISTINCT ac.class_id ORDER BY ac.class_id SEPARATOR ','
              )
              FROM assessment_classes ac
              WHERE ac.assessment_id=a.id
            ),
            CAST(a.class_id AS CHAR)
          ) AS class_ids_csv,

          (
            SELECT COUNT(*)
            FROM assessment_questions aq
            WHERE aq.assessment_id=a.id
          ) AS question_count,

          (
            SELECT COUNT(*)
            FROM submissions sub
            WHERE sub.assessment_id=a.id
          ) AS submission_count

        FROM assessments a
        LEFT JOIN assessment_types at ON at.id=a.assessment_type_id
        LEFT JOIN classes c ON c.id=a.class_id

        WHERE a.teacher_id=?
        ${req.query.draftOnly === '1' ? "AND a.status='draft'" : ''}

        ORDER BY a.created_at DESC
      `, [req.user.id]);


    } else {
      const userId = req.user.id;

      rows = await query(`
        SELECT
          a.id,
          a.title,
          a.total_marks,
          a.start_at,
          a.deadline,
          a.duration_minutes,
          a.allow_early_access,
          a.status,
          a.created_at,

          COALESCE(
            (
              SELECT GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ', ')
              FROM assessment_classes ac
              JOIN classes c ON c.id=ac.class_id
              JOIN class_members cm
                ON cm.class_id=ac.class_id
                AND cm.student_id=?
                AND cm.status='active'
              WHERE ac.assessment_id=a.id
            ),
            ''
          ) AS class_name,

          (SELECT COUNT(*)
            FROM assessment_questions aq
            WHERE aq.assessment_id=a.id) AS question_count,

          (SELECT sx.id
            FROM submissions sx
            WHERE sx.assessment_id=a.id AND sx.student_id=?
            ORDER BY sx.attempt_number DESC, sx.id DESC
            LIMIT 1) AS submission_id,

          (SELECT sx.status
            FROM submissions sx
            WHERE sx.assessment_id=a.id AND sx.student_id=?
            ORDER BY sx.attempt_number DESC, sx.id DESC
            LIMIT 1) AS submission_status,

          (SELECT sx.submitted_at
            FROM submissions sx
            WHERE sx.assessment_id=a.id AND sx.student_id=?
            ORDER BY sx.attempt_number DESC, sx.id DESC
            LIMIT 1) AS submitted_at,

          (SELECT sx.attempt_number
            FROM submissions sx
            WHERE sx.assessment_id=a.id AND sx.student_id=?
            ORDER BY sx.attempt_number DESC, sx.id DESC
            LIMIT 1) AS attempt_number,

          (SELECT COUNT(*)
            FROM submissions sx
            WHERE sx.assessment_id=a.id AND sx.student_id=?
          ) AS attempt_count,

          EXISTS(
            SELECT 1
            FROM assessment_retake_grants rg
            WHERE rg.assessment_id=a.id
              AND rg.student_id=?
              AND rg.attempt_number=COALESCE(
                (SELECT MAX(sx.attempt_number)
                 FROM submissions sx
                 WHERE sx.assessment_id=a.id
                   AND sx.student_id=?), 0
              ) + 1
              AND rg.used_at IS NULL
          ) AS retake_available,

          (SELECT r.id
            FROM results r
            WHERE r.submission_id=(
              SELECT sx.id
              FROM submissions sx
              WHERE sx.assessment_id=a.id
                AND sx.student_id=?
              ORDER BY sx.attempt_number DESC, sx.id DESC
              LIMIT 1
            )
            AND r.published_at IS NOT NULL
            LIMIT 1
          ) AS result_id

        FROM assessments a

        WHERE a.status IN (
          'published',
          'active',
          'closed',
          'evaluated',
          'results_published'
        )

        AND EXISTS(
          SELECT 1
          FROM assessment_classes ac
          JOIN class_members cm
            ON cm.class_id=ac.class_id
            AND cm.student_id=?
            AND cm.status='active'
          WHERE ac.assessment_id=a.id
        )

        ORDER BY
          CASE WHEN EXISTS(
            SELECT 1
            FROM assessment_retake_grants rg
            WHERE rg.assessment_id=a.id
              AND rg.student_id=?
              AND rg.attempt_number=COALESCE(
                (SELECT MAX(sx.attempt_number)
                 FROM submissions sx
                 WHERE sx.assessment_id=a.id
                   AND sx.student_id=?), 0
              ) + 1
              AND rg.used_at IS NULL
          ) THEN 0 ELSE 1 END,
          a.deadline IS NULL,
          a.deadline,
          a.created_at DESC
      `, [
        userId, userId, userId, userId,
        userId, userId, userId, userId,
        userId, userId, userId, userId
      ]);
    }


    res.json({ assessments: rows });

  } catch (e) {
    next(e);
  }
});


router.post('/', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  let transactionStarted = false;
  try {
    const { title, classId, classIds, totalMarks = 0, type = 'QUIZ', deadline = null, startAt = null, description = '', durationMinutes = null, attemptsAllowed = 1, randomizeQuestions = false, randomizeOptions = false, negativeMarking = false, autoSubmit = false, resultVisibility = 'teacher_publish' } = req.body;
    if (!title) return res.status(400).json({ message: 'Title is required' });
    const selectedIds = [...new Set((Array.isArray(classIds) ? classIds : [classId]).map(Number).filter(Boolean))];
    const startUtc = toUtcMysql(startAt, 'start time');
    const deadlineUtc = toUtcMysql(deadline, 'deadline');
    const normalizedDuration = parseDurationMinutes(durationMinutes);
    assertChronological(startUtc, deadlineUtc);
    await conn.beginTransaction();
    transactionStarted = true;
    if (selectedIds.length) await assertOwnedClasses(selectedIds, req.user.id, conn);
    const [types] = await conn.execute('SELECT id FROM assessment_types WHERE code=? LIMIT 1', [type]);
    const t = types[0];
    const [r] = await conn.execute(`INSERT INTO assessments(class_id,teacher_id,assessment_type_id,title,description,total_marks,start_at,deadline,duration_minutes,attempts_allowed,randomize_questions,randomize_options,negative_marking,auto_submit,result_visibility,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft')`, [selectedIds[0] || null, req.user.id, t?.id || null, title, description, Number(totalMarks) || 0, startUtc, deadlineUtc, normalizedDuration, Math.max(1, Math.min(10, Number(attemptsAllowed) || 1)), !!randomizeQuestions, !!randomizeOptions, !!negativeMarking, !!autoSubmit, ['immediate', 'teacher_publish', 'delayed'].includes(resultVisibility) ? resultVisibility : 'teacher_publish']);
    for (const classIdValue of selectedIds) await conn.execute('INSERT INTO assessment_classes(assessment_id,class_id) VALUES(?,?)', [r.insertId, classIdValue]);
    await conn.commit();
    transactionStarted = false;
    res.status(201).json({ id: r.insertId, classIds: selectedIds });
  } catch (e) { if (transactionStarted) try { await conn.rollback() } catch { } next(e); }
  finally { conn.release(); }
});

router.post('/from-question-bank', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const questionIds = [...new Set((Array.isArray(req.body?.questionIds) ? req.body.questionIds : []).map(Number).filter(Boolean))];
    if (!questionIds.length) return res.status(400).json({ message: 'Select at least one Question Bank question.' });
    if (questionIds.length > 100) return res.status(400).json({ message: 'A paper can contain at most 100 questions.' });

    const placeholders = questionIds.map(() => '?').join(',');
    const bankRows = await query(`
      SELECT qb.question_id,qb.default_marks,q.type
      FROM question_bank qb
      JOIN questions q ON q.id=qb.question_id
      WHERE qb.owner_id=? AND qb.archived_at IS NULL AND qb.question_id IN (${placeholders})
      ORDER BY FIELD(qb.question_id, ${placeholders})
    `, [req.user.id, ...questionIds, ...questionIds]);
    if (bankRows.length !== questionIds.length) return res.status(403).json({ message: 'One or more selected questions are not in your Question Bank.' });

    const title = String(req.body?.title || 'Untitled Question Paper').trim().slice(0, 220) || 'Untitled Question Paper';
    const type = String(req.body?.type || 'QUIZ').trim();
    const assessmentType = (await query('SELECT id FROM assessment_types WHERE code=? LIMIT 1', [type]))[0];

    await conn.beginTransaction();
    const [assessment] = await conn.execute(`INSERT INTO assessments(class_id,teacher_id,assessment_type_id,title,total_marks,status)
      VALUES(NULL,?,?,?,?, 'draft')`, [req.user.id, assessmentType?.id || null, title, 0]);

    let total = 0;
    for (const row of bankRows) {
      const marks = Math.max(1, Number(row.default_marks) || 1);
      await snapshotQuestion(conn, assessment.insertId, row.question_id, marks);
      total += marks;
    }
    await conn.execute('UPDATE assessments SET total_marks=? WHERE id=?', [total, assessment.insertId]);
    await conn.commit();
    res.status(201).json({ id: assessment.insertId, questionCount: bankRows.length, totalMarks: total });
  } catch (e) {
    try { await conn.rollback(); } catch { }
    next(e);
  } finally { conn.release(); }
});

router.patch('/:id', requireRole('teacher'), async (req, res, next) => {
  try {
    const a = (await query('SELECT id,status FROM assessments WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!a) return res.status(404).json({ message: 'Assessment not found' });
    if (['published', 'active', 'closed', 'evaluated', 'results_published'].includes(a.status)) return res.status(400).json({ message: 'Published assessments cannot be structurally edited.' });
    const startUtc = toUtcMysql(req.body.startAt, 'start time');
    const deadlineUtc = toUtcMysql(req.body.deadline, 'deadline');
    const normalizedDuration = parseDurationMinutes(req.body.durationMinutes);
    assertChronological(startUtc, deadlineUtc);
    const totalMarks = Number(req.body.totalMarks);
    const current = (await query('SELECT total_marks FROM assessments WHERE id=?', [req.params.id]))[0];
    const typeCode = String(req.body.type || '').trim();
    const assessmentType = typeCode ? (await query('SELECT id FROM assessment_types WHERE code=? LIMIT 1', [typeCode]))[0] : null;
    await query(`UPDATE assessments SET assessment_type_id=COALESCE(?,assessment_type_id),title=COALESCE(?,title),description=COALESCE(?,description),start_at=?,deadline=?,duration_minutes=?,total_marks=?,attempts_allowed=?,randomize_questions=?,randomize_options=?,negative_marking=?,auto_submit=?,result_visibility=? WHERE id=?`, [assessmentType?.id || null, req.body.title ?? null, req.body.description ?? null, startUtc, deadlineUtc, normalizedDuration, Number.isFinite(totalMarks) && totalMarks > 0 ? totalMarks : Number(current?.total_marks || 0), Math.max(1, Math.min(10, Number(req.body.attemptsAllowed) || 1)), !!req.body.randomizeQuestions, !!req.body.randomizeOptions, !!req.body.negativeMarking, !!req.body.autoSubmit, ['immediate', 'teacher_publish', 'delayed'].includes(req.body.resultVisibility) ? req.body.resultVisibility : 'teacher_publish', req.params.id]);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.put('/:id/classes', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const assessment = (await query('SELECT id,status FROM assessments WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!assessment) return res.status(404).json({ message: 'Assessment not found' });
    if (['published', 'active', 'closed', 'evaluated', 'results_published'].includes(assessment.status)) return res.status(400).json({ message: 'Published assessments cannot change assigned classes.' });
    const classIds = normalizeClassIds(req.body);
    await conn.beginTransaction();
    await assertOwnedClasses(classIds, req.user.id, conn);
    await conn.execute('DELETE FROM assessment_classes WHERE assessment_id=?', [assessment.id]);
    for (const classId of classIds) await conn.execute('INSERT INTO assessment_classes(assessment_id,class_id) VALUES(?,?)', [assessment.id, classId]);
    await conn.execute('UPDATE assessments SET class_id=? WHERE id=?', [classIds[0], assessment.id]);
    await conn.commit();
    res.json({ ok: true, classIds });
  } catch (e) { await conn.rollback(); next(e); } finally { conn.release(); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const a = (await query(`SELECT a.*,COALESCE((SELECT GROUP_CONCAT(DISTINCT c2.name ORDER BY c2.name SEPARATOR ', ') FROM assessment_classes ac2 JOIN classes c2 ON c2.id=ac2.class_id WHERE ac2.assessment_id=a.id),'Unassigned') class_name,at.code assessment_type_code,at.name assessment_type_name FROM assessments a LEFT JOIN assessment_types at ON at.id=a.assessment_type_id WHERE a.id=?`, [req.params.id]))[0];
    if (!a) return res.status(404).json({ message: 'Assessment not found' });
    const teacherAccess = req.user.role === 'teacher' && a.teacher_id === req.user.id;
    if (req.user.role === 'teacher' && !teacherAccess) return res.status(403).json({ message: 'Forbidden' });
    if (req.user.role === 'student') {
      const member = await studentHasAssessmentClass(query, a.id, req.user.id);
      const inProgress = await studentHasInProgressAssessment(query, a.id, req.user.id);
      if ((!member || !PUBLIC_STUDENT_STATUSES.includes(a.status)) && !inProgress) return res.status(403).json({ message: 'Assessment is not available' });
    }
    await attachTargets(a);
    const questions = await getAssessmentQuestionSnapshots(a.id, teacherAccess);
    res.json({ assessment: a, questions });
  } catch (e) { next(e); }
});

router.post('/:id/questions', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const a = (await query('SELECT id,status FROM assessments WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!a) return res.status(404).json({ message: 'Assessment not found' });
    if (a.status !== 'draft') return res.status(400).json({ message: 'Only draft assessments can be edited.' });
    const { questionId, questionText, type = 'short_answer', difficulty = 'medium', correctAnswer = '', explanation = '', options = [], marks = 1 } = req.body;
    await conn.beginTransaction();
    let qid = questionId;
    if (!qid) {
      if (!questionText) return res.status(400).json({ message: 'Question text is required' });
      if (!ALL_QUESTION_TYPES.has(type)) return res.status(400).json({ message: 'Unsupported question type' });
      const [qr] = await conn.execute('INSERT INTO questions(teacher_id,type,question_text,difficulty,correct_answer,explanation,source_type) VALUES(?,?,?,?,?,?,\'manual\')', [req.user.id, type, questionText, difficulty, correctAnswer || null, explanation || null]);
      qid = qr.insertId;
      for (let i = 0; i < options.length; i++) await conn.execute('INSERT INTO question_options(question_id,option_text,is_correct,display_order) VALUES(?,?,?,?)', [qid, options[i].text, !!options[i].isCorrect, i]);
      await conn.execute("INSERT INTO question_bank(question_id,owner_id,visibility) VALUES(?,?, 'private')", [qid, req.user.id]);
    } else {
      const owned = (await query(`SELECT q.id FROM questions q JOIN question_bank qb ON qb.question_id=q.id AND qb.owner_id=? AND qb.archived_at IS NULL WHERE q.id=? AND q.teacher_id=? LIMIT 1`, [req.user.id, qid, req.user.id]))[0];
      if (!owned) return res.status(403).json({ message: 'Question is not in your active Question Bank.' });
    }
    const already = (await query('SELECT id FROM assessment_questions WHERE assessment_id=? AND question_id=?', [a.id, qid]))[0];
    if (already) { await conn.rollback(); return res.status(409).json({ message: 'That question is already in this assessment.' }); }
    await snapshotQuestion(conn, a.id, qid, Number(marks) || 1);
    await recalcTotalMarks(a.id, conn);
    await conn.commit();
    res.status(201).json({ ok: true, questionId: qid });
  } catch (e) { await conn.rollback(); next(e); } finally { conn.release(); }
});

router.patch('/:id/questions/:questionId', requireRole('teacher'), async (req, res, next) => {
  try {
    const row = (await query(`SELECT aq.id FROM assessment_questions aq JOIN assessments a ON a.id=aq.assessment_id WHERE aq.assessment_id=? AND aq.question_id=? AND a.teacher_id=? AND a.status='draft'`, [req.params.id, req.params.questionId, req.user.id]))[0];
    if (!row) return res.status(404).json({ message: 'Question is not in this draft assessment' });
    const marks = Number(req.body.marks);
    if (!Number.isFinite(marks) || marks <= 0) return res.status(400).json({ message: 'Marks must be greater than zero.' });
    await query('UPDATE assessment_questions SET marks=? WHERE id=?', [marks, row.id]);
    await recalcTotalMarks(req.params.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.delete('/:id/questions/:questionId', requireRole('teacher'), async (req, res, next) => {
  try {
    const own = (await query('SELECT aq.id FROM assessment_questions aq JOIN assessments a ON a.id=aq.assessment_id WHERE aq.assessment_id=? AND aq.question_id=? AND a.teacher_id=? AND a.status=\'draft\'', [req.params.id, req.params.questionId, req.user.id]))[0];
    if (!own) return res.status(404).json({ message: 'Question is not in this draft assessment' });
    await query('DELETE FROM assessment_questions WHERE id=?', [own.id]);
    await recalcTotalMarks(req.params.id);
    res.json({ ok: true });
  } catch (e) { next(e); }
});

router.post('/:id/questions/reorder', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const assessment = (await query('SELECT id,status FROM assessments WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!assessment) return res.status(404).json({ message: 'Assessment not found' });
    if (assessment.status !== 'draft') return res.status(400).json({ message: 'Only draft assessments can be reordered.' });
    const order = Array.isArray(req.body.questionIds) ? req.body.questionIds.map(Number).filter(Boolean) : [];
    const currentRows = await query('SELECT question_id FROM assessment_questions WHERE assessment_id=? ORDER BY display_order,question_number', [assessment.id]);
    const currentIds = currentRows.map(r => Number(r.question_id));
    if (!order.length || order.length !== currentIds.length || !currentIds.every(questionId => order.includes(questionId)) || new Set(order).size !== order.length) return res.status(400).json({ message: 'Question order must contain every paper question exactly once.' });
    await conn.beginTransaction();
    for (let i = 0; i < order.length; i++) await conn.execute('UPDATE assessment_questions SET display_order=?, question_number=? WHERE assessment_id=? AND question_id=?', [i, i + 1, assessment.id, order[i]]);
    await conn.commit();
    res.json({ ok: true });
  } catch (e) { await conn.rollback(); next(e); } finally { conn.release(); }
});

router.post('/:id/publish', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [assessmentRows] = await conn.execute(
      'SELECT id,title,status FROM assessments WHERE id=? AND teacher_id=? FOR UPDATE',
      [req.params.id, req.user.id]
    );
    const assessment = assessmentRows[0];
    if (!assessment) {
      await conn.rollback();
      return res.status(404).json({ message: 'Assessment not found.' });
    }
    if (!['draft', 'teacher_reviewed', 'ai_generated'].includes(assessment.status)) {
      await conn.rollback();
      return res.status(409).json({ message: 'This question paper is already published or can no longer be published.' });
    }

    const title = String(req.body.title || '').trim().slice(0, 220);
    if (!title) {
      await conn.rollback();
      return res.status(400).json({ message: 'Enter a question paper title.' });
    }
    const classIds = normalizeClassIds(req.body);
    await assertOwnedClasses(classIds, req.user.id, conn);

    const startUtc = toUtcMysql(req.body.startAt, 'start time');
    const deadlineUtc = toUtcMysql(req.body.deadline, 'deadline');
    const durationMinutes = parseDurationMinutes(req.body.durationMinutes);
    if (!startUtc) {
      await conn.rollback();
      return res.status(400).json({ message: 'Select the exam date and time.' });
    }
    if (!durationMinutes) {
      await conn.rollback();
      return res.status(400).json({ message: 'Enter a valid exam duration greater than zero.' });
    }
    assertChronological(startUtc, deadlineUtc);

    const [questionRows] = await conn.execute(
      'SELECT COUNT(*) question_count,COALESCE(SUM(marks),0) total_marks FROM assessment_questions WHERE assessment_id=?',
      [assessment.id]
    );
    const questionCount = Number(questionRows[0]?.question_count || 0);
    const totalMarks = Number(questionRows[0]?.total_marks || 0);
    if (!questionCount || totalMarks <= 0) {
      await conn.rollback();
      return res.status(400).json({ message: 'Add at least one question with positive marks before publishing.' });
    }

    const typeCode = String(req.body.type || '').trim();
    const [typeRows] = typeCode
      ? await conn.execute('SELECT id FROM assessment_types WHERE code=? LIMIT 1', [typeCode])
      : [[]];
    if (typeCode && !typeRows[0]) {
      await conn.rollback();
      return res.status(400).json({ message: 'Choose a valid examination type.' });
    }

    await conn.execute('DELETE FROM assessment_classes WHERE assessment_id=?', [assessment.id]);
    for (const classId of classIds) {
      await conn.execute('INSERT INTO assessment_classes(assessment_id,class_id) VALUES(?,?)', [assessment.id, classId]);
    }

    await conn.execute(`
      UPDATE assessments SET class_id=?,assessment_type_id=COALESCE(?,assessment_type_id),title=?,
        start_at=?,deadline=?,duration_minutes=?,total_marks=?,attempts_allowed=1,
        randomize_questions=0,randomize_options=0,negative_marking=?,auto_submit=1,
        allow_early_access=?,result_visibility=?,status='published'
      WHERE id=? AND teacher_id=?
    `, [
      classIds[0], typeRows[0]?.id || null, title, startUtc, deadlineUtc, durationMinutes, totalMarks,
      Boolean(req.body.negativeMarking),
      req.body.allowEarlyAccess === true ? 1 : 0,
      ['immediate', 'teacher_publish', 'delayed'].includes(req.body.resultVisibility) ? req.body.resultVisibility : 'teacher_publish',
      assessment.id, req.user.id
    ]);

    for (const classId of classIds) {
      await conn.execute('INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)', [
        req.user.id, 'class', classId, 'assessment_published', JSON.stringify({ assessmentId: Number(assessment.id), title })
      ]);
    }

    const placeholders = classIds.map(() => '?').join(',');
    const [students] = await conn.execute(`
      SELECT DISTINCT cm.student_id
      FROM class_members cm
      LEFT JOIN notification_preferences np ON np.user_id=cm.student_id
      WHERE cm.class_id IN (${placeholders}) AND cm.status='active' AND COALESCE(np.new_assessment,1)=1
    `, classIds);
    for (const student of students) {
      await conn.execute(
        'INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)',
        [student.student_id, 'new_assessment', 'New assessment published', `${title} is now available.`, JSON.stringify({ assessmentId: assessment.id })]
      );
    }

    await conn.commit();
    res.json({ ok: true, classCount: classIds.length, questionCount, totalMarks });
  } catch (e) {
    try { await conn.rollback(); } catch { }
    next(e);
  } finally {
    conn.release();
  }
});

router.post('/:id/end', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [assessmentRows] = await conn.execute(
      'SELECT id,title,status,teacher_id FROM assessments WHERE id=? AND teacher_id=? LIMIT 1 FOR UPDATE',
      [req.params.id, req.user.id]
    );
    const assessment = assessmentRows[0];

    if (!assessment) {
      await conn.rollback();
      return res.status(404).json({ message: 'Assessment not found.' });
    }
    if (!['published', 'active'].includes(assessment.status)) {
      await conn.rollback();
      return res.status(409).json({ message: assessment.status === 'closed' ? 'This exam has already ended.' : 'Only a published or active exam can be ended.' });
    }

    const [activeAttempts] = await conn.execute(
      "SELECT id FROM submissions WHERE assessment_id=? AND status='in_progress' ORDER BY id FOR UPDATE",
      [assessment.id]
    );

    await conn.execute(
      "UPDATE assessments SET status='closed' WHERE id=? AND teacher_id=? AND status IN ('published','active')",
      [assessment.id, req.user.id]
    );

    let endedAttempts = 0;
    for (const attempt of activeAttempts) {
      const result = await finalizeSubmission(conn, attempt.id, { now: new Date(), force: true });
      if (result?.changed) endedAttempts += 1;
    }

    const [students] = await conn.execute(`
      SELECT DISTINCT cm.student_id
      FROM assessment_classes ac
      JOIN class_members cm ON cm.class_id=ac.class_id AND cm.status='active'
      WHERE ac.assessment_id=?
    `, [assessment.id]);
    for (const student of students) {
      await conn.execute(
        'INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)',
        [
          student.student_id,
          'assessment_ended',
          'Assessment ended by teacher',
          `${assessment.title} has been ended by your teacher. Any active attempt was submitted automatically.`,
          JSON.stringify({ assessmentId: Number(assessment.id), endedEarly: true })
        ]
      );
    }

    await conn.execute(
      'INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)',
      [req.user.id, 'assessment', assessment.id, 'assessment_ended_early', JSON.stringify({ previousStatus: assessment.status, endedAttempts, endedAt: new Date().toISOString() })]
    );

    await conn.commit();
    return res.json({ ok: true, status: 'closed', endedAttempts, notifiedStudents: students.length });
  } catch (error) {
    try { await conn.rollback(); } catch { }
    next(error);
  } finally {
    conn.release();
  }
});

router.post('/:id/start', requireRole('student'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [assessmentRows] = await conn.execute(
      'SELECT * FROM assessments WHERE id=? FOR UPDATE',
      [req.params.id]
    );
    const a = assessmentRows[0];
    if (!a) {
      await conn.rollback();
      return res.status(404).json({ message: 'Assessment not found' });
    }

    const [latestRows] = await conn.execute(`
      SELECT * FROM submissions
      WHERE assessment_id=? AND student_id=?
      ORDER BY attempt_number DESC LIMIT 1 FOR UPDATE
    `, [a.id, req.user.id]);
    const latest = latestRows[0] || null;
    let submission = latest;
    let isRetake = false;
    const now = Date.now();

    // Resume an active attempt instead of creating another one.
    // Timed attempts use the configured duration measured from their own start,
    // including attempts created before this per-student timer rule was applied.
    if (latest?.status === 'in_progress') {
      const durationMinutes = Number(a.duration_minutes || 0);
      if (durationMinutes > 0 && Number(latest.deadline_override) !== 1) {
        await conn.execute(
          `UPDATE submissions
           SET deadline_at=TIMESTAMPADD(MINUTE, ?, started_at),deadline_override=1
           WHERE id=? AND status='in_progress'`,
          [durationMinutes, latest.id]
        );
        const [updatedRows] = await conn.execute(
          'SELECT * FROM submissions WHERE id=? LIMIT 1',
          [latest.id]
        );
        submission = updatedRows[0] || latest;
      }
      await conn.commit();
    } else {
      // A new attempt (first attempt or teacher-authorized retake) requires
      // current active class membership. Existing in-progress attempts can
      // still be resumed above without creating a new attempt.
      const [members] = await conn.execute(`
        SELECT c.id
        FROM assessment_classes ac
        JOIN classes c ON c.id=ac.class_id
        JOIN class_members cm ON cm.class_id=c.id AND cm.student_id=? AND cm.status='active'
        JOIN users u ON u.id=cm.student_id AND u.role='student' AND u.status='active'
        WHERE ac.assessment_id=? LIMIT 1 FOR UPDATE
      `, [req.user.id, a.id]);
      if (!members[0]) {
        await conn.rollback();
        return res.status(403).json({ message: 'You are not enrolled in an active class assigned this assessment.' });
      }

      const nextAttemptNumber = latest ? Number(latest.attempt_number) + 1 : 1;
      let grant = null;

      if (latest) {
        const [grantRows] = await conn.execute(`
          SELECT id,attempt_number FROM assessment_retake_grants
          WHERE assessment_id=? AND student_id=? AND attempt_number=? AND used_at IS NULL
          LIMIT 1 FOR UPDATE
        `, [a.id, req.user.id, nextAttemptNumber]);
        grant = grantRows[0] || null;
        if (!grant) {
          await conn.rollback();
          return res.status(409).json({
            message: 'You have already used your available attempt. Ask your teacher to grant another retake.',
            submissionId: latest.id
          });
        }
        isRetake = true;
      } else {
        if (!STARTABLE_STUDENT_STATUSES.has(a.status)) {
          await conn.rollback();
          return res.status(400).json({ message: 'This assessment is not currently open for a new attempt.' });
        }
        if (a.start_at && new Date(a.start_at).getTime() > now && Number(a.allow_early_access) !== 1) {
          await conn.rollback();
          return res.status(400).json({ message: `This assessment opens at ${new Date(a.start_at).toLocaleString()}.` });
        }
        if (a.deadline && new Date(a.deadline).getTime() <= now) {
          await conn.rollback();
          return res.status(400).json({ message: 'The assessment deadline has passed.' });
        }
      }

      // A timed attempt receives its own duration from the moment the student
      // starts, regardless of whether it is an Early Access attempt or a regular
      // attempt. The assessment deadline controls the last time a new attempt
      // may begin; it does not shorten or extend an attempt already in progress.
      let deadlineAt = null;
      let deadlineOverride = 0;
      const sharedDeadline = a.deadline ? new Date(a.deadline).getTime() : null;
      const assessmentAlreadyClosed = !STARTABLE_STUDENT_STATUSES.has(a.status);
      const durationMinutes = Number(a.duration_minutes || 0);

      if (durationMinutes > 0) {
        // The insert below calculates this from the database's started_at time,
        // avoiding clock or timezone drift between the Node.js and MySQL servers.
        deadlineAt = null;
        // Mark the personal deadline as authoritative so later checks ignore
        // the assessment-wide deadline for this active attempt.
        deadlineOverride = 1;
      } else if (isRetake && assessmentAlreadyClosed) {
        // A self-paced, teacher-authorized retake after closure has no timer and
        // must not inherit the old assessment-wide deadline.
        deadlineOverride = 1;
      } else if (Number.isFinite(sharedDeadline) && sharedDeadline > now) {
        // Self-paced assessments still use the published assessment deadline.
        deadlineAt = a.deadline;
      } else if (isRetake && Number.isFinite(sharedDeadline) && sharedDeadline <= now) {
        deadlineOverride = 1;
      }

      const [created] = durationMinutes > 0
        ? await conn.execute(`
            INSERT INTO submissions(assessment_id,student_id,attempt_number,started_at,deadline_at,deadline_override,last_saved_at)
            VALUES(?,?,?,NOW(),TIMESTAMPADD(MINUTE, ?, NOW()),1,NOW())
          `, [a.id, req.user.id, nextAttemptNumber, durationMinutes])
        : await conn.execute(`
            INSERT INTO submissions(assessment_id,student_id,attempt_number,started_at,deadline_at,deadline_override,last_saved_at)
            VALUES(?,?,?,NOW(),?,?,NOW())
          `, [a.id, req.user.id, nextAttemptNumber, deadlineAt, deadlineOverride]);
      submission = (await conn.execute(
        'SELECT * FROM submissions WHERE id=? LIMIT 1',
        [created.insertId]
      ))[0][0];
      if (!submission) {
        await conn.rollback();
        return res.status(503).json({ message: 'Your attempt could not be confirmed. Please retry.' });
      }

      if (grant) {
        await conn.execute(
          'UPDATE assessment_retake_grants SET used_at=NOW(),used_submission_id=? WHERE id=? AND used_at IS NULL',
          [submission.id, grant.id]
        );
      }
      await conn.commit();
    }

    const questions = await getAssessmentQuestionSnapshots(a.id, false);
    if (a.randomize_questions) questions.sort(() => Math.random() - 0.5);
    if (a.randomize_options) for (const q of questions) q.options.sort(() => Math.random() - 0.5);
    const answers = await query(
      'SELECT question_id,answer_text,selected_option,code_answer,attachment_id,is_marked_for_review FROM student_answers WHERE submission_id=?',
      [submission.id]
    );
    const classRows = await query(
      `SELECT DISTINCT c.name FROM assessment_classes ac JOIN classes c ON c.id=ac.class_id WHERE ac.assessment_id=? ORDER BY c.name`,
      [a.id]
    );
    res.json({
      server_now: Date.now(),
      submission: { ...submission, retake: Number(submission.attempt_number) > 1 },
      assessment: { ...a, effective_deadline: Number(submission.deadline_override) === 1 ? submission.deadline_at : (submission.deadline_at || a.deadline), class_name: classRows.map(x => x.name).join(', ') },
      questions,
      answers
    });
  } catch (e) {
    try { await conn.rollback(); } catch { }
    next(e);
  } finally {
    conn.release();
  }
});

export default router;
