import express from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../config/db.js';
import { auth } from '../middleware/auth.js';
import { tokenFor } from '../utils/security.js';

const router = express.Router();
router.use(auth);

router.get('/', async (req, res, next) => {
  try {
    const table = req.user.role === 'teacher' ? 'teacher_profiles' : 'student_profiles';
    const rows = await query(`SELECT * FROM ${table} WHERE user_id=? LIMIT 1`, [req.user.id]);
    res.json({ profile: rows[0] || {} });
  } catch (e) { next(e); }
});

router.put('/', async (req, res, next) => {
  try {
    const body = req.body || {};
    const table = req.user.role === 'teacher' ? 'teacher_profiles' : 'student_profiles';

    const profileFields = req.user.role === 'teacher'
      ? { fullName: 'full_name', phone: 'phone', institutionName: 'institution_name', department: 'department', designation: 'designation', employeeId: 'employee_id', bio: 'bio' }
      : { fullName: 'full_name', phone: 'phone', institutionName: 'institution_name', department: 'department_stream', studentCode: 'student_code', rollNumber: 'roll_number', section: 'section', classGradeSemester: 'class_grade_semester', academicYear: 'academic_year' };

    const updates = [];
    const values = [];
    for (const [input, column] of Object.entries(profileFields)) {
      if (Object.prototype.hasOwnProperty.call(body, input)) {
        updates.push(`${column}=?`);
        values.push(body[input] ?? null);
      }
    }

    const requestedEmail = String(body.email ?? req.user.email).toLowerCase().trim();
    const currentEmail = String(req.user.email || '').toLowerCase().trim();
    const emailChanged = requestedEmail !== currentEmail;
    const passwordChanged = Boolean(body.newPassword);
    const sensitiveChange = emailChanged || passwordChanged;

    if (sensitiveChange) {
      if (!body.currentPassword) return res.status(400).json({ message: 'Current password is required to change email or password.' });
      const row = (await query('SELECT password_hash FROM users WHERE id=? LIMIT 1', [req.user.id]))[0];
      if (!row || !(await bcrypt.compare(String(body.currentPassword), row.password_hash))) {
        return res.status(401).json({ message: 'Current password is incorrect.' });
      }
    }

    if (emailChanged) {
      const duplicate = (await query('SELECT id FROM users WHERE email=? AND id<>? LIMIT 1', [requestedEmail, req.user.id]))[0];
      if (duplicate) return res.status(409).json({ message: 'That email address is already in use.' });
    }

    if (updates.length) {
      await query(`UPDATE ${table} SET ${updates.join(', ')} WHERE user_id=?`, [...values, req.user.id]);
    }

    if (emailChanged || passwordChanged) {
      const nextPasswordHash = passwordChanged ? await bcrypt.hash(String(body.newPassword), 12) : null;
      const fields = [];
      const accountValues = [];
      if (emailChanged) { fields.push('email=?'); accountValues.push(requestedEmail); }
      if (passwordChanged) { fields.push('password_hash=?'); accountValues.push(nextPasswordHash); }
      if (passwordChanged) { fields.push('session_version=session_version+1'); }
      await query(`UPDATE users SET ${fields.join(', ')} WHERE id=?`, [...accountValues, req.user.id]);
    }

    const userRow = (await query('SELECT id,role,email,status,email_verified,session_version FROM users WHERE id=? LIMIT 1', [req.user.id]))[0];
    const profile = (await query(`SELECT * FROM ${table} WHERE user_id=? LIMIT 1`, [req.user.id]))[0] || {};
    const user = {
      id: userRow.id,
      role: userRow.role,
      email: userRow.email,
      full_name: profile.full_name || userRow.email,
      session_version: userRow.session_version,
      email_verified: !!userRow.email_verified
    };
    const token = tokenFor(user);

    res.json({ profile, user, token });
  } catch (e) { next(e); }
});

export default router;
