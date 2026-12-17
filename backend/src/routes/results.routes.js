import express from 'express';
import { query } from '../config/db.js';
import { auth } from '../middleware/auth.js';

const router = express.Router();
router.use(auth);

const targetClassNames = `(
  SELECT GROUP_CONCAT(DISTINCT c2.name ORDER BY c2.name SEPARATOR ', ')
  FROM assessment_classes ac2
  JOIN classes c2 ON c2.id=ac2.class_id
  WHERE ac2.assessment_id=a.id
)`;

router.get('/', async (req, res, next) => {
  try {
    const rows = req.user.role === 'teacher'
      ? await query(`
          SELECT r.*,s.attempt_number,a.title,
                 COALESCE(${targetClassNames},'Unassigned') class_name,
                 (SELECT COUNT(*) FROM audit_logs al WHERE al.entity_type='evaluation' AND al.entity_id=r.submission_id AND al.action='marks_corrected') correction_count,
                 sp.full_name student_name
          FROM results r
          JOIN submissions s ON s.id=r.submission_id
          JOIN assessments a ON a.id=r.assessment_id
          JOIN student_profiles sp ON sp.user_id=r.student_id
          WHERE a.teacher_id=?
          ORDER BY r.published_at DESC
        `, [req.user.id])
      : await query(`
          SELECT r.*,s.attempt_number,a.title,
                 COALESCE(${targetClassNames},'Unassigned') class_name,
                 (SELECT COUNT(*) FROM audit_logs al WHERE al.entity_type='evaluation' AND al.entity_id=r.submission_id AND al.action='marks_corrected') correction_count
          FROM results r
          JOIN submissions s ON s.id=r.submission_id
          JOIN assessments a ON a.id=r.assessment_id
          WHERE r.student_id=? AND r.published_at IS NOT NULL
          ORDER BY r.published_at DESC
        `, [req.user.id]);
    res.json({ results: rows });
  } catch (e) { next(e); }
});

router.get('/teacher-summary', async (req, res, next) => {
  try {
    if (req.user.role !== 'teacher') return res.status(403).json({ message:'Teacher access required' });
    const rows = await query(`
      SELECT a.id,a.title,a.total_marks,a.status,a.deadline,a.created_at,
             MIN(c.id) class_id,
             GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR ', ') class_name,
             COUNT(DISTINCT cm.student_id) total_students,
             COUNT(DISTINCT CASE WHEN EXISTS (
               SELECT 1 FROM submissions sx
               WHERE sx.assessment_id=a.id AND sx.student_id=cm.student_id
                 AND sx.status IN ('submitted','evaluating','evaluated')
             ) THEN cm.student_id END) submitted_students,
             COUNT(DISTINCT CASE WHEN EXISTS (
               SELECT 1 FROM results rx
               WHERE rx.assessment_id=a.id AND rx.student_id=cm.student_id AND rx.published_at IS NOT NULL
             ) THEN cm.student_id END) results_published,
             COUNT(DISTINCT CASE WHEN EXISTS (
               SELECT 1 FROM submissions sx
               WHERE sx.assessment_id=a.id AND sx.student_id=cm.student_id AND sx.status='evaluating'
             ) THEN cm.student_id END) evaluating_students
      FROM assessments a
      JOIN assessment_classes ac ON ac.assessment_id=a.id
      JOIN classes c ON c.id=ac.class_id
      LEFT JOIN class_members cm ON cm.class_id=ac.class_id AND cm.status='active'
      WHERE a.teacher_id=?
      GROUP BY a.id
      ORDER BY a.created_at DESC
    `, [req.user.id]);
    res.json({ assessments: rows });
  } catch (e) { next(e); }
});

router.get('/:id/print-data', async (req, res, next) => {
  try {
    const resultSelect = `
      SELECT r.*,a.title,a.description,s.attempt_number,
             COALESCE(${targetClassNames},'Unassigned') class_name,
                 (SELECT COUNT(*) FROM audit_logs al WHERE al.entity_type='evaluation' AND al.entity_id=r.submission_id AND al.action='marks_corrected') correction_count,
             sp.full_name student_name,u.email student_email,
             sp.student_code,
             COALESCE(sc.roll_number,sp.roll_number) roll_number,
             COALESCE(sc.section,sp.section) student_section,
             COALESCE(sc.academic_year,sp.academic_year) academic_year,
             COALESCE(sc.semester,sp.class_grade_semester) class_grade_semester,
             COALESCE(sc.department,sp.department_stream) department_stream,
             COALESCE(sc.institution_name,sp.institution_name,tp.institution_name) institution_name,
             sc.institution_logo,
             sub.name subject_name,
             tp.full_name teacher_name,
             tp.designation teacher_designation,
             aty.name assessment_type
      FROM results r
      JOIN submissions s ON s.id=r.submission_id
      JOIN assessments a ON a.id=r.assessment_id
      JOIN student_profiles sp ON sp.user_id=r.student_id
      JOIN users u ON u.id=r.student_id
      LEFT JOIN subjects sub ON sub.id=a.subject_id
      LEFT JOIN teacher_profiles tp ON tp.user_id=a.teacher_id
      LEFT JOIN assessment_types aty ON aty.id=a.assessment_type_id
      LEFT JOIN (
        SELECT ac.assessment_id,cm.student_id,
               MAX(cm.roll_number) roll_number,
               MAX(COALESCE(cm.section,c.section)) section,
               MAX(COALESCE(cm.academic_year,c.batch_year)) academic_year,
               MAX(c.semester) semester,
               MAX(c.department) department,
               MAX(i.name) institution_name,
               MAX(i.logo) institution_logo
        FROM assessment_classes ac
        JOIN classes c ON c.id=ac.class_id
        JOIN class_members cm ON cm.class_id=c.id AND cm.status='active'
        LEFT JOIN institutions i ON i.id=c.institution_id
        GROUP BY ac.assessment_id,cm.student_id
      ) sc ON sc.assessment_id=a.id AND sc.student_id=r.student_id
    `;
    const result = req.user.role === 'teacher'
      ? (await query(`${resultSelect}
          WHERE r.id=? AND a.teacher_id=? AND r.published_at IS NOT NULL
        `, [req.params.id, req.user.id]))[0]
      : (await query(`${resultSelect}
          WHERE r.id=? AND r.student_id=? AND r.published_at IS NOT NULL
        `, [req.params.id, req.user.id]))[0];
    if (!result) return res.status(404).json({ message:'Published result not found' });
    const rows = await query(`
      SELECT aq.question_id,aq.question_number,aq.marks,aq.snapshot_type type,aq.snapshot_question_text question_text,
             e.awarded_marks,e.feedback
      FROM assessment_questions aq
      LEFT JOIN evaluations e ON e.submission_id=? AND e.question_id=aq.question_id
      WHERE aq.assessment_id=?
      ORDER BY aq.display_order,aq.question_number
    `, [result.submission_id, result.assessment_id]);
    // The database question_number is an internal value and can have gaps
    // after draft questions are removed. Printable results should always show
    // the visible paper order: 1, 2, 3, ...
    const questions = rows.map((question, index) => ({ ...question, question_number: index + 1 }));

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
    `, [result.submission_id]);

    const correctionHistory = historyRows.map(row => {
      const parseValue = value => {
        if (!value) return {};
        if (typeof value === 'object') return value;
        try { return JSON.parse(value); } catch { return {}; }
      };
      const oldValue = parseValue(row.old_value);
      const newValue = parseValue(row.new_value);
      const questionId = Number(newValue.questionId || oldValue.questionId || 0);
      const questionIndex = questions.findIndex(question => Number(question.question_id || question.id) === questionId);
      return {
        id: Number(row.id),
        questionNumber: questionIndex >= 0 ? questionIndex + 1 : null,
        questionText: questionIndex >= 0 ? questions[questionIndex].question_text : '',
        previousMarks: Number(oldValue.awardedMarks ?? 0),
        correctedMarks: Number(newValue.awardedMarks ?? 0),
        previousFeedback: oldValue.feedback || '',
        correctedFeedback: newValue.feedback || '',
        reason: row.reason || '',
        teacherName: row.teacher_name || 'Teacher',
        createdAt: row.created_at
      };
    });

    res.json({ result, questions, correctionHistory });
  } catch (e) { next(e); }
});

router.get('/:id/csv', async (req, res, next) => {
  try {
    if (req.user.role !== 'teacher') return res.status(403).json({ message:'Teacher access required' });
    const rows = await query(`
      SELECT r.result_id,sp.full_name student_name,u.email,r.total_marks,r.obtained_marks,r.percentage,r.published_at,a.title
      FROM results r
      JOIN assessments a ON a.id=r.assessment_id
      JOIN student_profiles sp ON sp.user_id=r.student_id
      JOIN users u ON u.id=r.student_id
      WHERE r.id=? AND a.teacher_id=?
    `, [req.params.id, req.user.id]);
    if (!rows[0]) return res.status(404).json({ message:'Result not found' });
    const cols=['Result ID','Student','Email','Assessment','Marks','Obtained','Percentage','Published'];
    const row=rows[0];
    const esc=v=>`"${String(v??'').replace(/"/g,'""')}"`;
    const csv=[cols.map(esc).join(','),[row.result_id,row.student_name,row.email,row.title,row.total_marks,row.obtained_marks,row.percentage,row.published_at].map(esc).join(',')].join('\n');
    res.setHeader('Content-Type','text/csv; charset=utf-8');
    res.setHeader('Content-Disposition',`attachment; filename="${String(row.result_id).replace(/[^a-zA-Z0-9_-]/g,'_')}.csv"`);
    res.send(csv);
  } catch (e) { next(e); }
});

export default router;
