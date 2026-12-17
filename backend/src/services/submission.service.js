const MANUAL_TYPES = new Set(['short_answer', 'long_answer', 'coding']);
const AUTO_TYPES = new Set(['mcq', 'multiple_select', 'true_false', 'fill_blank']);

function sameSet(a, b) {
  const x = [...new Set((a || []).map(Number))].sort((m, n) => m - n);
  const y = [...new Set((b || []).map(Number))].sort((m, n) => m - n);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

export function matchesAcceptedAnswer(answerText, correctAnswer) {
  const normalize = (value) => String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase();
  const submitted = normalize(answerText);
  if (!submitted) return false;
  return String(correctAnswer ?? '').split(/\s*\|\|\s*/).some((answer) => normalize(answer) === submitted);
}

function gradeLabel(percentage) {
  if (percentage >= 90) return 'A+';
  if (percentage >= 80) return 'A';
  if (percentage >= 70) return 'B';
  if (percentage >= 60) return 'C';
  if (percentage >= 50) return 'D';
  return 'F';
}

export function calculateResultMetrics(totalMarks, rawObtainedMarks) {
  const total = Math.max(0, Number(totalMarks) || 0);
  const obtained = Math.max(0, Number(rawObtainedMarks) || 0);
  const percentage = total ? Math.round((obtained / total) * 10000) / 100 : 0;
  return { obtained, total, percentage, grade: gradeLabel(percentage) };
}

export async function publishImmediateResult(conn, submissionId) {
  const [rows] = await conn.execute(`
    SELECT s.id,s.student_id,s.assessment_id,a.title,a.total_marks,a.result_visibility
    FROM submissions s JOIN assessments a ON a.id=s.assessment_id
    WHERE s.id=? LIMIT 1
  `, [submissionId]);
  const sub = rows[0];
  if (!sub || sub.result_visibility !== 'immediate') return null;

  const [pendingRows] = await conn.execute('SELECT COUNT(*) n FROM evaluations WHERE submission_id=? AND graded=0', [submissionId]);
  if (Number(pendingRows[0]?.n || 0) > 0) return null;

  const [scoreRows] = await conn.execute('SELECT COALESCE(SUM(awarded_marks),0) obtained FROM evaluations WHERE submission_id=? AND graded=1', [submissionId]);
  const { obtained, total, percentage, grade } = calculateResultMetrics(sub.total_marks, scoreRows[0]?.obtained);
  const resultId = `ASL-${submissionId}`;

  await conn.execute(`
    INSERT INTO results(submission_id,student_id,assessment_id,total_marks,obtained_marks,percentage,grade,remarks,result_id,published_at)
    VALUES(?,?,?,?,?,?,?,?,?,NOW())
    ON DUPLICATE KEY UPDATE total_marks=VALUES(total_marks),obtained_marks=VALUES(obtained_marks),percentage=VALUES(percentage),grade=VALUES(grade),published_at=NOW()
  `, [submissionId, sub.student_id, sub.assessment_id, total, obtained, percentage, grade, null, resultId]);

  const [pref] = await conn.execute('SELECT result_published FROM notification_preferences WHERE user_id=?', [sub.student_id]);
  if (Number(pref?.[0]?.result_published ?? 1) === 1) {
    const [existing] = await conn.execute(`SELECT id FROM notifications WHERE user_id=? AND type='result_published' AND JSON_UNQUOTE(JSON_EXTRACT(data,'$.submissionId'))=CAST(? AS CHAR) LIMIT 1`, [sub.student_id, submissionId]);
    if (!existing.length) {
      await conn.execute('INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)', [sub.student_id, 'result_published', 'Result published', `${sub.title}: ${obtained}/${total} (${percentage}%).`, JSON.stringify({ resultId, submissionId })]);
    }
  }
  return { resultId, obtained, total, percentage };
}

export async function gradeSubmission(conn, submissionId, teacherId) {
  const [rows] = await conn.execute(`
    SELECT aq.id assessment_question_id,aq.question_id,aq.marks,aq.snapshot_type type,aq.snapshot_correct_answer correct_answer,
           sa.answer_text,sa.selected_option,sa.code_answer,
           a.negative_marking
    FROM assessment_questions aq
    JOIN assessments a ON a.id=aq.assessment_id
    LEFT JOIN student_answers sa ON sa.question_id=aq.question_id AND sa.submission_id=?
    WHERE aq.assessment_id=(SELECT assessment_id FROM submissions WHERE id=?)
    ORDER BY aq.display_order
  `, [submissionId, submissionId]);

  let objectiveScore = 0;
  let manualCount = 0;
  for (const q of rows) {
    const questionId = Number(q.question_id);
    if (MANUAL_TYPES.has(q.type)) {
      manualCount += 1;
      await conn.execute(`
        INSERT INTO evaluations(submission_id,question_id,evaluator_id,max_marks,awarded_marks,graded,is_auto_graded)
        VALUES(?,?,?,?,0,0,0)
        ON DUPLICATE KEY UPDATE max_marks=VALUES(max_marks),evaluator_id=VALUES(evaluator_id)
      `, [submissionId, questionId, teacherId, q.marks]);
      continue;
    }

    const [expectedRows] = await conn.execute('SELECT id FROM assessment_question_options WHERE assessment_question_id=? AND is_correct=1 ORDER BY display_order', [q.assessment_question_id]);
    let correct = false;
    if (q.type === 'mcq' || q.type === 'true_false') {
      correct = !!expectedRows[0] && Number(q.selected_option || 0) === Number(expectedRows[0].id);
    } else if (q.type === 'multiple_select') {
      let answerIds = [];
      try { answerIds = JSON.parse(q.answer_text || '[]'); } catch { answerIds = []; }
      correct = sameSet(answerIds, expectedRows.map((x) => x.id));
    } else if (q.type === 'fill_blank') {
      correct = matchesAcceptedAnswer(q.answer_text, q.correct_answer);
    }

    const marks = Number(q.marks) || 0;
    const awarded = correct ? marks : (q.negative_marking ? -Math.round(marks * 0.25 * 100) / 100 : 0);
    objectiveScore += awarded;
    await conn.execute(`
      INSERT INTO evaluations(submission_id,question_id,evaluator_id,max_marks,awarded_marks,graded,is_auto_graded)
      VALUES(?,?,?,?,?,1,1)
      ON DUPLICATE KEY UPDATE awarded_marks=VALUES(awarded_marks),graded=1,is_auto_graded=1,max_marks=VALUES(max_marks),evaluator_id=VALUES(evaluator_id)
    `, [submissionId, questionId, teacherId, q.marks, awarded]);
  }
  return { objectiveScore, manualCount };
}

function isSubmissionExpired(submission, now) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const personalDeadlineMs = Number(submission.deadline_override) !== 1 &&
    Number(submission.duration_minutes) > 0 && submission.started_at
    ? new Date(submission.started_at).getTime() + Number(submission.duration_minutes) * 60_000
    : null;
  const effectiveDeadline = Number(submission.deadline_override) === 1
    ? submission.deadline_at
    : (personalDeadlineMs !== null ? personalDeadlineMs : (submission.deadline_at || submission.deadline));

  if (!effectiveDeadline) return false;
  const deadlineMs = typeof effectiveDeadline === 'number'
    ? effectiveDeadline
    : new Date(effectiveDeadline).getTime();
  return Number.isFinite(deadlineMs) && deadlineMs <= nowMs;
}

export async function finalizeSubmission(conn, submissionId, { now = new Date(), force = false } = {}) {
  const [rows] = await conn.execute(`
    SELECT s.id,s.assessment_id,s.student_id,s.started_at,s.deadline_at,s.deadline_override,s.status,
           a.teacher_id,a.title,a.deadline,a.duration_minutes,a.auto_submit,a.result_visibility
    FROM submissions s JOIN assessments a ON a.id=s.assessment_id
    WHERE s.id=? LIMIT 1
  `, [submissionId]);
  const sub = rows[0];
  if (!sub) return null;
  if (sub.status !== 'in_progress') return { ...sub, changed: false, manualCount: null };

  // Timed attempts expire at their own started_at + duration_minutes deadline.
  // Self-paced attempts continue to use the assessment deadline unless explicitly overridden.
  if (!force && !isSubmissionExpired(sub, now)) return { ...sub, changed: false, manualCount: null };

  const { objectiveScore, manualCount } = await gradeSubmission(conn, submissionId, sub.teacher_id);
  const nextStatus = manualCount ? 'evaluating' : 'evaluated';
  await conn.execute(`UPDATE submissions SET status=?,submitted_at=COALESCE(submitted_at,NOW()),last_saved_at=NOW() WHERE id=? AND status='in_progress'`, [nextStatus, submissionId]);
  if (!manualCount) await publishImmediateResult(conn, submissionId);
  await conn.execute(`UPDATE assessments SET status='closed' WHERE id=? AND status IN ('published','active') AND deadline IS NOT NULL AND deadline<=NOW()`, [sub.assessment_id]);
  return { ...sub, changed: true, status: nextStatus, manualCount, objectiveScore };
}

export { AUTO_TYPES, MANUAL_TYPES };
