import express from 'express';
import { query, pool } from '../config/db.js';
import { auth, requireRole } from '../middleware/auth.js';
import { randomCode } from '../utils/security.js';
import { inspectClassDeletionImpact } from '../services/class-management.service.js';

const router = express.Router();
router.use(auth);

const CLASS_TYPES = new Set(['school', 'college', 'coaching', 'private', 'other']);

router.get('/', async (req, res, next) => {
  try {
    const rows = req.user.role === 'teacher'
      ? await query(`
          SELECT
            c.*,
            (
              SELECT COUNT(DISTINCT cm.student_id)
              FROM class_members cm
              WHERE cm.class_id=c.id AND cm.status='active'
            ) AS student_count,
            (
              SELECT COUNT(DISTINCT ac.assessment_id)
              FROM assessment_classes ac
              WHERE ac.class_id=c.id
            ) AS assessment_count
          FROM classes c
          WHERE c.teacher_id=?
          ORDER BY c.created_at DESC
        `, [req.user.id])

      : await query(`
          SELECT
            c.id,c.teacher_id,c.institution_id,c.name,c.description,
            c.class_type,c.subject,c.department,c.semester,c.grade_level,
            c.group_name,c.student_reference,c.section,c.batch_year,
            c.class_code,c.status,c.created_at,
            u.email AS teacher_email,
            p.full_name AS teacher_name,
            (
              SELECT COUNT(DISTINCT ac.assessment_id)
              FROM assessment_classes ac
              WHERE ac.class_id=c.id
            ) AS assessment_count
          FROM class_members cm
          JOIN classes c ON c.id=cm.class_id
          JOIN users u ON u.id=c.teacher_id
          LEFT JOIN teacher_profiles p ON p.user_id=c.teacher_id
          WHERE cm.student_id=? AND cm.status='active'
          ORDER BY c.created_at DESC
        `, [req.user.id]);

    res.json({ classes: rows });
  } catch (e) {
    next(e);
  }
});

router.post('/', auth, requireRole('teacher'), async (req, res, next) => {
  try {
    const {
      name = '', description = '', section = '', batchYear = '', classCode = '', classType = 'other',
      subject = '', department = '', semester = '', gradeLevel = '', groupName = '', studentReference = ''
    } = req.body;
    // TEMPORARY TEST MODE: daily class creation limit disabled.
    // The old 3-classes-per-day restriction is intentionally commented out for development.
    /*
    const createdToday = Number((await query(
      "SELECT COUNT(*) n FROM classes WHERE teacher_id=? AND DATE(created_at)=CURRENT_DATE",
      [req.user.id]
    ))[0].n);
    if (createdToday >= 3) {
      const error = new Error('You can create up to 3 classes per day. Please try again tomorrow.');
      error.status = 429;
      error.code = 'DAILY_CLASS_LIMIT';
      error.retryAfterSeconds = Number((await query(
        'SELECT GREATEST(1, TIMESTAMPDIFF(SECOND, NOW(), DATE_ADD(CURRENT_DATE, INTERVAL 1 DAY))) seconds'
      ))[0].seconds);
      throw error;
    }
    */
    const requestedType = String(classType || 'other').trim().toLowerCase();
    const type = CLASS_TYPES.has(requestedType) ? requestedType : 'other';
    // Older clients used subject as the name for private tutoring classes.
    const subjectValue = String(subject || '').trim();
    const className = String(name || (type === 'private' ? subjectValue : '')).trim();
    const learnerRef = String(studentReference || '').trim();
    if (!className) return res.status(400).json({ message: 'Class name is required.' });

    const batch = String(batchYear || '').trim();
    if (batch && !/^\d{4}-\d{2}$/.test(batch)) return res.status(400).json({ message: 'Year / Batch must use the format YYYY-YY, for example 2026-27.' });

    const sectionValue = String(section || '').trim().toUpperCase();
    const code = String(classCode || '').trim().toUpperCase() || null;
    if (code && !/^[A-Z0-9-]{4,20}$/.test(code)) return res.status(400).json({ message: 'Class code must be 4-20 characters using letters, numbers, or hyphens.' });
    if (semester && (!Number.isInteger(Number(semester)) || Number(semester) < 1 || Number(semester) > 8)) return res.status(400).json({ message: 'Semester must be a whole number from 1 to 8.' });
    if (code && (await query('SELECT id FROM classes WHERE class_code=? LIMIT 1', [code]))[0]) return res.status(409).json({ message: 'That class code is already in use. Choose another one.' });
    const token = randomCode(24);
    const r = await query(`INSERT INTO classes(teacher_id,name,description,class_type,subject,department,semester,grade_level,group_name,student_reference,section,batch_year,class_code,invite_token) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
      req.user.id, className, description, type, subjectValue || null, String(department || '').trim() || null, String(semester || '').trim() || null, String(gradeLevel || '').trim() || null, String(groupName || '').trim() || null, learnerRef || null, sectionValue || null, batch || null, code, token
    ]);
    await query('INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)', [req.user.id, 'class', r.insertId, 'class_created', JSON.stringify({ name: className, classType: type, subject: subjectValue || null })]);
    res.status(201).json({ id: r.insertId, code, inviteToken: token, classType: type });
  } catch (e) { next(e) }
});

router.get('/search', requireRole('teacher'), async (req, res, next) => {
  try {
    const q = String(req.query.q || req.query.code || '').trim();

    if (!q) {
      return res.status(400).json({
        message: 'Enter a class code, name, section, or batch to search.'
      });
    }

    const normalized = q.toUpperCase();
    const like = `%${q}%`;

    const rows = await query(`
      SELECT
        c.*,
        (
          SELECT COUNT(DISTINCT cm.student_id)
          FROM class_members cm
          WHERE cm.class_id=c.id AND cm.status='active'
        ) AS student_count,
        (
          SELECT COUNT(DISTINCT ac.assessment_id)
          FROM assessment_classes ac
          WHERE ac.class_id=c.id
        ) AS assessment_count
      FROM classes c
      WHERE c.teacher_id=?
        AND (
          UPPER(COALESCE(c.class_code,''))=?
          OR c.name LIKE ?
          OR UPPER(COALESCE(c.class_type,'')) LIKE ?
          OR UPPER(COALESCE(c.subject,'')) LIKE ?
          OR UPPER(COALESCE(c.section,'')) LIKE ?
          OR c.batch_year LIKE ?
        )
      ORDER BY c.created_at DESC
      LIMIT 20
    `, [req.user.id, normalized, like, like, like, like, like]);

    res.json({ classes: rows });
  } catch (e) {
    next(e);
  }
});

router.put('/:id', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute('SELECT * FROM classes WHERE id=? AND teacher_id=? FOR UPDATE', [req.params.id, req.user.id]);
    const current = rows[0];
    if (!current) { await conn.rollback(); return res.status(404).json({ message: 'Class not found' }); }
    const subjectValue = String(req.body.subject ?? current.subject ?? '').trim();
    const className = String(req.body.name ?? current.name ?? '').trim();
    const learnerRef = String(req.body.studentReference ?? current.student_reference ?? '').trim();
    const name = className;
    if (!name) { await conn.rollback(); return res.status(400).json({ message: 'A class name is required.' }); }
    const batch = String(req.body.batchYear ?? current.batch_year ?? '').trim();
    if (batch && !/^\d{4}-\d{2}$/.test(batch)) { await conn.rollback(); return res.status(400).json({ message: 'Year / Batch must use the format YYYY-YY, for example 2026-27.' }); }
    const semester = String(req.body.semester ?? current.semester ?? '').trim();
    if (semester && (!Number.isInteger(Number(semester)) || Number(semester) < 1 || Number(semester) > 8)) { await conn.rollback(); return res.status(400).json({ message: 'Semester must be a whole number from 1 to 8.' }); }
    const next = {
      name, description: String(req.body.description ?? current.description ?? '').trim() || null, subject: subjectValue || null,
      department: String(req.body.department ?? current.department ?? '').trim() || null, semester: semester || null,
      grade_level: String(req.body.gradeLevel ?? current.grade_level ?? '').trim() || null,
      group_name: String(req.body.groupName ?? current.group_name ?? '').trim() || null,
      student_reference: learnerRef || null, section: String(req.body.section ?? current.section ?? '').trim().toUpperCase() || null,
      batch_year: batch || null
    };
    await conn.execute(`UPDATE classes SET name=?,description=?,subject=?,department=?,semester=?,grade_level=?,group_name=?,student_reference=?,section=?,batch_year=? WHERE id=? AND teacher_id=?`, [
      next.name, next.description, next.subject, next.department, next.semester, next.grade_level, next.group_name, next.student_reference, next.section, next.batch_year, req.params.id, req.user.id
    ]);
    await conn.execute('INSERT INTO audit_logs(user_id,entity_type,entity_id,action,old_value,new_value) VALUES(?,?,?,?,?,?)', [req.user.id, 'class', req.params.id, 'class_updated', JSON.stringify(current), JSON.stringify(next)]);
    await conn.commit();
    res.json({ ok: true });
  } catch (e) { await conn.rollback(); next(e) } finally { conn.release() }
});

router.get('/:id/history', requireRole('teacher'), async (req, res, next) => {
  try {
    const own = (await query('SELECT id,created_at,name,class_type FROM classes WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!own) return res.status(404).json({ message: 'Class not found' });
    let history = await query("SELECT id,user_id,action,old_value,new_value,created_at FROM audit_logs WHERE entity_type='class' AND entity_id=? ORDER BY created_at DESC,id DESC LIMIT 100", [req.params.id]);
    if (!history.some(item => item.action === 'class_created')) history.push({ id: `created-${own.id}`, user_id: req.user.id, action: 'class_created', old_value: null, new_value: JSON.stringify({ name: own.name, classType: own.class_type }), created_at: own.created_at });
    res.json({ history });
  } catch (e) { next(e) }
});

router.get('/:id/members', requireRole('teacher'), async (req, res, next) => {
  try {
    const owns = (await query('SELECT id,status FROM classes WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!owns) return res.status(404).json({ message: 'Class not found' });
    const members = await query(`SELECT cm.student_id,COALESCE(NULLIF(cm.roll_number,''),sp.roll_number) roll_number,sp.student_code,cm.section,cm.semester,cm.academic_year,cm.status,cm.joined_at,sp.full_name,u.email FROM class_members cm JOIN users u ON u.id=cm.student_id JOIN student_profiles sp ON sp.user_id=cm.student_id WHERE cm.class_id=? ORDER BY sp.full_name ASC,cm.student_id ASC`, [req.params.id]);
    res.json({ class: owns, members });
  } catch (e) { next(e) }
});

router.get('/:id/students/search', requireRole('teacher'), async (req, res, next) => {
  try {
    const owns = (await query('SELECT id FROM classes WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!owns) return res.status(404).json({ message: 'Class not found' });
    const term = String(req.query.q || '').trim().slice(0, 120);
    if (!term) return res.json({ students: [] });
    const like = `%${term}%`;
    const students = await query(`SELECT u.id,sp.full_name,sp.student_code,sp.roll_number,u.email,COALESCE(cm.status,'') member_status
    FROM users u
    JOIN student_profiles sp ON sp.user_id=u.id
    LEFT JOIN class_members cm ON cm.class_id=? AND cm.student_id=u.id
    WHERE u.role='student' AND u.status='active' AND u.email_verified=1
      AND (CAST(u.id AS CHAR) LIKE ? OR COALESCE(sp.student_code,'') LIKE ? OR COALESCE(sp.roll_number,'') LIKE ?)
    ORDER BY (CAST(u.id AS CHAR)=?) DESC,(sp.student_code=?) DESC,(sp.roll_number=?) DESC,sp.full_name ASC
    LIMIT 12`, [req.params.id, like, like, like, term, term, term]);
    res.json({ students });
  } catch (e) { next(e) }
});

router.delete('/:id', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [classes] = await conn.execute('SELECT id,name FROM classes WHERE id=? AND teacher_id=? FOR UPDATE', [req.params.id, req.user.id]);
    const own = classes[0];
    if (!own) { await conn.rollback(); return res.status(404).json({ message: 'Class not found' }); }
    const impact = await inspectClassDeletionImpact(conn.execute.bind(conn), req.params.id);
    if (impact.assessmentCount > 0 || impact.submissionCount > 0 || impact.resultCount > 0) {
      await conn.rollback();
      return res.status(409).json({ message: `This class has academic history and cannot be deleted. It has ${impact.assessmentCount} associated assessment(s), ${impact.submissionCount} submission(s), and ${impact.resultCount} result(s). The class and its history have been preserved.`, impact });
    }
    const [members] = await conn.execute("SELECT student_id FROM class_members WHERE class_id=? AND status='active' FOR UPDATE", [req.params.id]);
    const message = `Your class “${own.name}” was deleted by the teacher. It is no longer available in your class list.`;
    for (const member of members) await conn.execute('INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)', [member.student_id, 'class_deleted', 'Class deleted', message, JSON.stringify({ classId: Number(req.params.id), className: own.name })]);
    await conn.execute('INSERT INTO audit_logs(user_id,entity_type,entity_id,action,old_value) VALUES(?,?,?,?,?)', [req.user.id, 'class', req.params.id, 'class_deleted', JSON.stringify({ name: own.name })]);
    await conn.execute('DELETE FROM classes WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]);
    await conn.commit();
    res.json({ ok: true, notifiedStudents: members.length });
  } catch (e) { await conn.rollback(); next(e) } finally { conn.release() }
});

router.post('/:id/members', requireRole('teacher'), async (req, res, next) => {
  try {
    const owns = (await query('SELECT id FROM classes WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!owns) return res.status(404).json({ message: 'Class not found' });
    const studentId = Number(req.body.studentId);
    if (!Number.isSafeInteger(studentId) || studentId <= 0) return res.status(400).json({ message: 'Choose a student from the roll number or student ID search results.' });
    const student = (await query(`SELECT u.id,u.email,sp.full_name,sp.student_code,sp.roll_number FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=? AND u.role='student' AND u.status='active' AND u.email_verified=1 LIMIT 1`, [studentId]))[0];
    if (!student) return res.status(404).json({ message: 'No verified student account was found with that student ID.' });
    const existing = (await query('SELECT id,status FROM class_members WHERE class_id=? AND student_id=? LIMIT 1', [req.params.id, student.id]))[0];
    if (existing?.status === 'active') return res.status(409).json({ message: 'This student is already in the class.' });
    await query(`INSERT INTO class_members(class_id,student_id,roll_number,status) VALUES(?,?,?,'active') ON DUPLICATE KEY UPDATE roll_number=VALUES(roll_number),status='active',joined_at=CURRENT_TIMESTAMP`, [req.params.id, student.id, student.roll_number || null]);
    await query('INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)', [req.user.id, 'class', req.params.id, 'student_added', JSON.stringify({ studentId: Number(student.id), studentName: student.full_name, studentCode: student.student_code, rollNumber: student.roll_number })]);
    res.status(201).json({ ok: true, student: { id: student.id, email: student.email, full_name: student.full_name } });
  } catch (e) { next(e) }
});

router.get('/:id/deletion-impact', requireRole('teacher'), async (req, res, next) => {
  try {
    const own = (await query('SELECT id FROM classes WHERE id=? AND teacher_id=?', [req.params.id, req.user.id]))[0];
    if (!own) return res.status(404).json({ message: 'Class not found' });
    const impact = await inspectClassDeletionImpact(query, req.params.id);
    res.json({ impact });
  } catch (e) { next(e) }
});

router.delete('/:id/members/:studentId', requireRole('teacher'), async (req, res, next) => {
  try {
    const own = (await query(`SELECT cm.id,sp.full_name FROM class_members cm JOIN classes c ON c.id=cm.class_id JOIN student_profiles sp ON sp.user_id=cm.student_id WHERE cm.class_id=? AND cm.student_id=? AND c.teacher_id=?`, [req.params.id, req.params.studentId, req.user.id]))[0];
    if (!own) return res.status(404).json({ message: 'Class member not found' });
    await query("UPDATE class_members SET status='removed' WHERE id=?", [own.id]);
    await query('INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)', [req.user.id, 'class', req.params.id, 'student_removed', JSON.stringify({ studentId: Number(req.params.studentId), studentName: own.full_name })]);
    res.json({ ok: true });
  } catch (e) { next(e) }
});

router.post('/join', requireRole('student'), async (req, res, next) => {
  try {
    // Class codes are no longer join credentials. Students must use a private invite URL.
    let token = String(req.body.inviteToken || '').trim() || '';
    const inviteLink = String(req.body.inviteLink || req.body.codeOrLink || '').trim();
    if (!token && inviteLink) {
      try {
        const url = new URL(inviteLink);
        const parts = url.pathname.split('/').filter(Boolean);
        if (parts[0] === 'join' && parts[1]) token = parts[1];
      } catch { }
    }
    if (!token) return res.status(400).json({ message: 'Only private class invitation links are accepted. Ask your teacher to share the invitation link.' });
    const c = (await query('SELECT id,name FROM classes WHERE invite_token=? LIMIT 1', [token]))[0];
    if (!c) return res.status(404).json({ message: 'This class invitation link is invalid or has expired.' });
    const existing = (await query("SELECT id,status FROM class_members WHERE class_id=? AND student_id=? LIMIT 1", [c.id, req.user.id]))[0];
    await query("INSERT INTO class_members(class_id,student_id,status) VALUES(?,?,'active') ON DUPLICATE KEY UPDATE status='active',joined_at=CURRENT_TIMESTAMP", [c.id, req.user.id]);
    if (!existing || existing.status !== 'active') {
      const student = (await query('SELECT full_name FROM student_profiles WHERE user_id=? LIMIT 1', [req.user.id]))[0];
      await query('INSERT INTO audit_logs(user_id,entity_type,entity_id,action,new_value) VALUES(?,?,?,?,?)', [req.user.id, 'class', c.id, 'student_joined', JSON.stringify({ studentId: Number(req.user.id), studentName: student?.full_name || null })]);
    }
    res.json({ ok: true });
  } catch (e) { next(e) }
});

export default router;
