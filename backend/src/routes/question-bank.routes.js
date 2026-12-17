import express from 'express';
import { query, pool } from '../config/db.js';
import { auth, requireRole } from '../middleware/auth.js';

const router = express.Router();
router.use(auth, requireRole('teacher'));

const TYPES = ['mcq', 'multiple_select', 'true_false', 'fill_blank', 'short_answer', 'long_answer', 'coding'];

router.get('/', async (req, res, next) => {
  try {
    const rows = await query(`
      SELECT q.id,q.type,q.question_text,q.difficulty,q.source_type,q.correct_answer,q.explanation,q.created_at,
             qb.topic,qb.module,qb.visibility,qb.default_marks,COUNT(DISTINCT aq.assessment_id) usage_count
      FROM questions q
      JOIN question_bank qb ON qb.question_id=q.id AND qb.owner_id=?
      LEFT JOIN assessment_questions aq ON aq.question_id=q.id
      GROUP BY q.id,q.type,q.question_text,q.difficulty,q.source_type,q.correct_answer,q.explanation,q.created_at,qb.topic,qb.module,qb.visibility,qb.default_marks
      ORDER BY q.created_at DESC
    `, [req.user.id]);
    for (const row of rows) {
      row.options = await query(
        'SELECT id,option_text,is_correct FROM question_options WHERE question_id=? ORDER BY display_order',
        [row.id]
      );
    }
    return res.json({ questions: rows });
  } catch (error) {
    return next(error);
  }
});

router.post('/', async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const {
      type = 'short_answer', questionText, difficulty = 'medium', correctAnswer = '',
      explanation = '', options = [], topic = '', module = '', marks = 1
    } = req.body;
    if (!questionText) return res.status(400).json({ message: 'Question text is required' });
    const qtype = TYPES.includes(type) ? type : 'short_answer';
    await conn.beginTransaction();
    const [q] = await conn.execute(
      "INSERT INTO questions(teacher_id,type,question_text,difficulty,correct_answer,explanation,source_type) VALUES(?,?,?,?,?,?, 'manual')",
      [req.user.id, qtype, questionText, difficulty, correctAnswer, explanation]
    );
    for (let i = 0; i < options.length; i++) {
      const option = options[i];
      if (!String(option.text || '').trim()) continue;
      await conn.execute(
        'INSERT INTO question_options(question_id,option_text,is_correct,display_order) VALUES(?,?,?,?)',
        [q.insertId, option.text, !!option.isCorrect, i]
      );
    }
    await conn.execute(
      "INSERT INTO question_bank(question_id,owner_id,topic,module,visibility,default_marks) VALUES(?,?,?,?, 'private',?)",
      [q.insertId, req.user.id, topic || null, module || null, Math.max(1, Number(marks) || 1)]
    );
    await conn.commit();
    return res.status(201).json({ id: q.insertId });
  } catch (error) {
    try { await conn.rollback(); } catch { }
    return next(error);
  } finally {
    conn.release();
  }
});

router.put('/:id', async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const q = (await query(
      'SELECT q.id FROM questions q JOIN question_bank qb ON qb.question_id=q.id AND qb.owner_id=? WHERE q.id=? LIMIT 1',
      [req.user.id, req.params.id]
    ))[0];
    if (!q) return res.status(404).json({ message: 'Question not found in your Question Bank.' });
    const {
      type = 'short_answer', questionText, difficulty = 'medium', correctAnswer = '',
      explanation = '', options = [], topic = '', module = '', marks = 1
    } = req.body;
    if (!questionText) return res.status(400).json({ message: 'Question text is required' });
    await conn.beginTransaction();
    const qtype = TYPES.includes(type) ? type : 'short_answer';
    await conn.execute(
      'UPDATE questions SET type=?,question_text=?,difficulty=?,correct_answer=?,explanation=? WHERE id=?',
      [qtype, questionText, difficulty, correctAnswer, explanation, req.params.id]
    );
    await conn.execute(
      'UPDATE question_bank SET topic=?,module=?,default_marks=? WHERE question_id=? AND owner_id=?',
      [topic || null, module || null, Math.max(1, Number(marks) || 1), req.params.id, req.user.id]
    );
    await conn.execute('DELETE FROM question_options WHERE question_id=?', [req.params.id]);
    for (let i = 0; i < options.length; i++) {
      const option = options[i];
      if (!String(option.text || '').trim()) continue;
      await conn.execute(
        'INSERT INTO question_options(question_id,option_text,is_correct,display_order) VALUES(?,?,?,?)',
        [req.params.id, option.text, !!option.isCorrect, i]
      );
    }
    await conn.commit();
    return res.json({ ok: true });
  } catch (error) {
    try { await conn.rollback(); } catch { }
    return next(error);
  } finally {
    conn.release();
  }
});

// Remove questions from this teacher's Question Bank without damaging existing papers.
// A question record is permanently deleted only when it has no paper, student, evaluation,
// or other-owner Question Bank references.
router.post('/bulk-delete', async (req, res, next) => {
  const ids = Array.isArray(req.body?.ids)
    ? [...new Set(req.body.ids.map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))]
    : [];
  if (!ids.length) return res.status(400).json({ message: 'No Question Bank questions were supplied for removal.' });

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const placeholders = ids.map(() => '?').join(',');

    // Lock the active Question Bank links first. The original question IDs are retained
    // separately so existing assessment/student foreign keys are never removed by this step.
    const [bankLinks] = await conn.execute(
      `SELECT id, question_id
       FROM question_bank
       WHERE owner_id=? AND question_id IN (${placeholders})
       FOR UPDATE`,
      [req.user.id, ...ids]
    );
    const ownedIds = [...new Set(bankLinks.map((row) => Number(row.question_id)))];
    if (!ownedIds.length) {
      await conn.commit();
      return res.json({
        ok: true,
        removedFromBankCount: 0,
        permanentlyDeletedCount: 0,
        preservedCount: 0,
        missingCount: ids.length,
        totalCount: ids.length,
      });
    }

    const ownedPlaceholders = ownedIds.map(() => '?').join(',');
    const [usageRows] = await conn.execute(
      `SELECT q.id, q.teacher_id,
              (SELECT COUNT(*) FROM assessment_questions aq WHERE aq.question_id=q.id) AS paper_usage,
              (SELECT COUNT(*) FROM student_answers sa WHERE sa.question_id=q.id) AS answer_usage,
              (SELECT COUNT(*) FROM evaluations e WHERE e.question_id=q.id) AS evaluation_usage,
              (SELECT COUNT(*) FROM question_bank qb_other
                WHERE qb_other.question_id=q.id AND qb_other.owner_id<>?) AS other_owner_usage
       FROM questions q
       WHERE q.id IN (${ownedPlaceholders})
       FOR UPDATE`,
      [req.user.id, ...ownedIds]
    );

    const usageById = new Map(usageRows.map((row) => [
      Number(row.id),
      row,
    ]));
    const preservedIds = [];
    const permanentlyDeletedIds = [];
    for (const questionId of ownedIds) {
      const usage = usageById.get(questionId);
      if (!usage) continue;
      const isReferenced =
        Number(usage.paper_usage || 0) > 0 ||
        Number(usage.answer_usage || 0) > 0 ||
        Number(usage.evaluation_usage || 0) > 0 ||
        Number(usage.other_owner_usage || 0) > 0 ||
        Number(usage.teacher_id || 0) !== Number(req.user.id);
      (isReferenced ? preservedIds : permanentlyDeletedIds).push(questionId);
    }

    // Remove the teacher's Question Bank links for every requested active question.
    // This is what makes used questions disappear from this page while keeping their
    // original records intact for papers, submissions, and results.
    await conn.execute(
      `DELETE FROM question_bank
       WHERE owner_id=? AND question_id IN (${ownedPlaceholders})`,
      [req.user.id, ...ownedIds]
    );

    // Only unreferenced questions with no other owner's bank link are safe to destroy.
    if (permanentlyDeletedIds.length) {
      const deletePlaceholders = permanentlyDeletedIds.map(() => '?').join(',');
      await conn.execute(
        `DELETE FROM questions WHERE id IN (${deletePlaceholders})`,
        permanentlyDeletedIds
      );
    }

    await conn.commit();
    return res.json({
      ok: true,
      removedFromBankCount: ownedIds.length,
      permanentlyDeletedCount: permanentlyDeletedIds.length,
      preservedCount: preservedIds.length,
      missingCount: ids.length - ownedIds.length,
      totalCount: ids.length,
    });
  } catch (error) {
    try { await conn.rollback(); } catch { }
    return next(error);
  } finally {
    conn.release();
  }
});

router.delete('/:id', async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [ownedRows] = await conn.execute(
      `SELECT id, question_id
       FROM question_bank
       WHERE question_id=? AND owner_id=?
       LIMIT 1
       FOR UPDATE`,
      [req.params.id, req.user.id]
    );
    if (!ownedRows.length) {
      await conn.rollback();
      return res.status(404).json({ message: 'Question not found in your active Question Bank.' });
    }

    const questionId = Number(ownedRows[0].question_id);
    const [usageRows] = await conn.execute(
      `SELECT q.id, q.teacher_id,
              (SELECT COUNT(*) FROM assessment_questions aq WHERE aq.question_id=q.id) AS paper_usage,
              (SELECT COUNT(*) FROM student_answers sa WHERE sa.question_id=q.id) AS answer_usage,
              (SELECT COUNT(*) FROM evaluations e WHERE e.question_id=q.id) AS evaluation_usage,
              (SELECT COUNT(*) FROM question_bank qb_other
                WHERE qb_other.question_id=q.id AND qb_other.owner_id<>?) AS other_owner_usage
       FROM questions q
       WHERE q.id=?
       FOR UPDATE`,
      [req.user.id, questionId]
    );
    const usage = usageRows[0] || {};
    const isReferenced =
      Number(usage.paper_usage || 0) > 0 ||
      Number(usage.answer_usage || 0) > 0 ||
      Number(usage.evaluation_usage || 0) > 0 ||
      Number(usage.other_owner_usage || 0) > 0 ||
      Number(usage.teacher_id || 0) !== Number(req.user.id);

    // Always remove this teacher's Question Bank link. Preserve the underlying record
    // whenever it is still referenced by any paper, student answer, evaluation, or owner.
    await conn.execute(
      'DELETE FROM question_bank WHERE owner_id=? AND question_id=?',
      [req.user.id, questionId]
    );
    if (!isReferenced) {
      await conn.execute('DELETE FROM questions WHERE id=?', [questionId]);
    }

    await conn.commit();
    return res.json({
      ok: true,
      removedFromBank: true,
      permanentlyDeleted: !isReferenced,
      preservedForReferences: isReferenced,
    });
  } catch (error) {
    try { await conn.rollback(); } catch { }
    return next(error);
  } finally {
    conn.release();
  }
});

export default router;
