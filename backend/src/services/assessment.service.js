import { query } from '../config/db.js';

export const AUTO_TYPES = new Set(['mcq', 'multiple_select', 'true_false', 'fill_blank']);
export const MANUAL_TYPES = new Set(['short_answer', 'long_answer', 'coding']);
export const ALL_QUESTION_TYPES = new Set([...AUTO_TYPES, ...MANUAL_TYPES]);

export async function snapshotQuestion(conn, assessmentId, questionId, marks, displayOrder = null, sectionName = null) {
  const [qRows] = await conn.execute('SELECT id,type,question_text,difficulty,explanation,correct_answer FROM questions WHERE id=? LIMIT 1', [questionId]);
  const q = qRows[0];
  if (!q) throw Object.assign(new Error('Question not found'), { status: 404 });
  if (!Number.isFinite(Number(marks)) || Number(marks) <= 0) throw Object.assign(new Error('Question marks must be greater than zero.'), { status: 400 });
  const [options] = await conn.execute('SELECT id,option_text,is_correct,display_order FROM question_options WHERE question_id=? ORDER BY display_order,id', [questionId]);
  if (q.type === 'mcq' && (options.length < 2 || options.filter(o => o.is_correct).length !== 1)) throw Object.assign(new Error('MCQ questions must have at least two options and exactly one correct answer.'), { status: 400 });
  if (q.type === 'multiple_select' && (options.length < 2 || options.filter(o => o.is_correct).length < 1)) throw Object.assign(new Error('Multiple-select questions must have at least two options and at least one correct answer.'), { status: 400 });
  if (q.type === 'true_false' && (options.length !== 2 || options.filter(o => o.is_correct).length !== 1)) throw Object.assign(new Error('True/False questions must contain exactly two options and one correct answer.'), { status: 400 });
  if (q.type === 'fill_blank' && !String(q.correct_answer || '').trim()) throw Object.assign(new Error('Fill-in-the-blank questions need a correct answer.'), { status: 400 });
  let nextOrder = displayOrder;
  if (nextOrder == null) {
    const [rows] = await conn.execute('SELECT COALESCE(MAX(display_order),-1)+1 n FROM assessment_questions WHERE assessment_id=?', [assessmentId]);
    nextOrder = Number(rows[0].n);
  }
  const [numRows] = await conn.execute('SELECT COALESCE(MAX(question_number),0)+1 n FROM assessment_questions WHERE assessment_id=?', [assessmentId]);
  const number = Number(numRows[0].n);
  const [r] = await conn.execute(`INSERT INTO assessment_questions(assessment_id,question_id,question_number,marks,display_order,section_name,snapshot_type,snapshot_question_text,snapshot_difficulty,snapshot_explanation,snapshot_correct_answer)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [assessmentId, questionId, number, marks, nextOrder, sectionName, q.type, q.question_text, q.difficulty, q.explanation, q.correct_answer]);
  for (const [idx, o] of options.entries()) await conn.execute('INSERT INTO assessment_question_options(assessment_question_id,original_option_id,option_text,is_correct,display_order) VALUES(?,?,?,?,?)', [r.insertId, o.id, o.option_text, !!o.is_correct, idx]);
  return r.insertId;
}

export async function getAssessmentQuestionSnapshots(assessmentId, includeAnswers = false) {
  const select = includeAnswers
    ? 'aq.id assessment_question_id,aq.question_id,aq.question_number,aq.marks,aq.display_order,aq.section_name,aq.snapshot_type type,aq.snapshot_question_text question_text,aq.snapshot_difficulty difficulty,aq.snapshot_explanation explanation,aq.snapshot_correct_answer correct_answer'
    : 'aq.id assessment_question_id,aq.question_id,aq.question_number,aq.marks,aq.display_order,aq.section_name,aq.snapshot_type type,aq.snapshot_question_text question_text,aq.snapshot_difficulty difficulty';
  const questions = await query(`SELECT ${select} FROM assessment_questions aq WHERE aq.assessment_id=? ORDER BY aq.display_order,aq.question_number`, [assessmentId]);
  for (const q of questions) q.options = await query(`SELECT id,option_text${includeAnswers ? ',is_correct' : ''} FROM assessment_question_options WHERE assessment_question_id=? ORDER BY display_order,id`, [q.assessment_question_id]);
  return questions;
}

export async function recalcTotalMarks(assessmentId, conn = null) {
  let total;
  if (conn) {
    const [rows] = await conn.execute('SELECT COALESCE(SUM(marks),0) total FROM assessment_questions WHERE assessment_id=?', [assessmentId]);
    total = Number(rows[0]?.total || 0);
    await conn.execute('UPDATE assessments SET total_marks=? WHERE id=?', [total, assessmentId]);
  } else {
    total = Number((await query('SELECT COALESCE(SUM(marks),0) total FROM assessment_questions WHERE assessment_id=?', [assessmentId]))[0]?.total || 0);
    await query('UPDATE assessments SET total_marks=? WHERE id=?', [total, assessmentId]);
  }
  return total;
}
