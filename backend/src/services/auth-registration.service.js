import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { query, pool } from '../config/db.js';
import { tokenFor } from '../utils/security.js';
import { sendMail } from './email.service.js';

export const OTP_TTL_SECONDS = 10 * 60;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

function hashOtp(code) {
  return crypto.createHash('sha256').update(code).digest('hex');
}

function newOtp() {
  return String(crypto.randomInt(1000, 10000));
}

function httpError(status, message, extras = {}) {
  return Object.assign(new Error(message), { status, ...extras });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function verificationContent({ code, email, displayName, purpose }) {
  const isReset = purpose === 'reset';
  const subject = isReset ? 'Reset your Assessly password' : 'Your Assessly verification code';
  const title = isReset ? 'Reset your Assessly password' : 'Welcome to Assessly';
  const intro = isReset
    ? 'We received a request to reset the password for your Assessly account.'
    : 'Thanks for creating your Assessly account. Use the verification code below to verify your email address.';
  const actionText = isReset
    ? 'Enter this code on the password reset screen:'
    : 'Enter this code to activate your Assessly account:';
  const safeName = escapeHtml(displayName || 'there');
  const html = `<!doctype html><html><body style="margin:0;background:#f4f8fc;font-family:Arial,Helvetica,sans-serif;color:#172033"><div style="max-width:600px;margin:0 auto;padding:32px 16px"><div style="background:#ffffff;border:1px solid #dce7f1;border-radius:18px;overflow:hidden;box-shadow:0 8px 28px rgba(17,42,67,.08)"><div style="padding:24px 28px;background:linear-gradient(135deg,#0b8ff4,#36b5ff);color:#fff"><div style="font-size:24px;font-weight:800">Assessly</div><div style="opacity:.9;margin-top:4px;font-size:13px">AI-powered assessment platform</div></div><div style="padding:30px 28px"><p style="margin:0 0 14px">Hi ${safeName},</p><h1 style="font-size:24px;margin:0 0 12px">${title}</h1><p style="font-size:15px;line-height:1.6;color:#5b6b7e;margin:0 0 18px">${intro}</p><p style="font-size:15px;line-height:1.6;margin:0 0 14px">${actionText}</p><div style="font-size:34px;line-height:1;letter-spacing:10px;font-weight:800;text-align:center;padding:20px 14px;margin:18px 0 22px;background:#eef7ff;border:1px solid #cfe8ff;border-radius:14px;color:#117ac6">${code}</div><p style="font-size:14px;line-height:1.6;color:#5b6b7e;margin:0">This code expires in <strong>10 minutes</strong> and can be used only once.</p><p style="font-size:14px;line-height:1.6;color:#5b6b7e;margin:12px 0 0">Never share this code with anyone. If you did not request this, you can safely ignore this email.</p></div><div style="padding:18px 28px;border-top:1px solid #e7eef5;color:#718096;font-size:13px">Regards,<br><strong style="color:#243447">Assessly Team</strong></div></div></div></body></html>`;
  const text = `Hi ${displayName || 'there'},\n\n${isReset ? 'We received a request to reset your Assessly password.' : 'Welcome to Assessly!'}\n\nYour verification code is: ${code}\n\nThis code expires in 10 minutes and can be used only once.\n\nIf you did not request this, you can safely ignore this email.\n\nRegards,\nAssessly Team`;
  return { to: email, subject, text, html };
}

function deliveryDetails(delivery) {
  return delivery === 'development_console'
    ? {
        delivery,
        message: 'Development-console delivery: the OTP was printed in the backend terminal; no email was sent.'
      }
    : {
        delivery: 'email',
        message: 'Verification email sent. Check your inbox.'
      };
}

export function createAuthRegistrationService({
  queryFn = query,
  poolInstance = pool,
  sendMailFn = sendMail,
  hashPasswordFn = password => bcrypt.hash(password, 12),
  tokenForFn = tokenFor,
  generateOtpFn = newOtp
} = {}) {
  const issueOtp = async (userId, purpose, email, displayName = 'there', dbExecutor = queryFn) => {
    const recent = (await dbExecutor(
      'SELECT id, TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age_seconds FROM otp_verifications WHERE user_id=? AND purpose=? ORDER BY created_at DESC LIMIT 1',
      [userId, purpose]
    ))[0];
    if (recent) {
      const ageSeconds = Math.max(0, Number(recent.age_seconds) || 0);
      if (ageSeconds < OTP_RESEND_COOLDOWN_SECONDS) {
        throw httpError(429, 'Please wait before requesting another code.', {
          retryAfterSeconds: Math.max(1, OTP_RESEND_COOLDOWN_SECONDS - ageSeconds)
        });
      }
    }

    const code = generateOtpFn();
    await dbExecutor(
      'UPDATE otp_verifications SET consumed_at=NOW() WHERE user_id=? AND purpose=? AND consumed_at IS NULL',
      [userId, purpose]
    );
    await dbExecutor(
      `INSERT INTO otp_verifications(user_id,purpose,code_hash,expires_at) VALUES(?,?,?,DATE_ADD(NOW(), INTERVAL ${OTP_TTL_SECONDS / 60} MINUTE))`,
      [userId, purpose, hashOtp(code)]
    );

    try {
      const result = await sendMailFn(verificationContent({ code, email, displayName, purpose }));
      if (result?.devMode === true) return 'development_console';
      if (!result) {
        throw Object.assign(new Error('Email delivery was not confirmed.'), {
          status: 502,
          code: 'EMAIL_SEND_FAILED'
        });
      }
      if (Array.isArray(result.accepted) && result.accepted.length === 0) {
        throw Object.assign(new Error('The mail server did not accept the verification email.'), {
          status: 502,
          code: 'EMAIL_SEND_FAILED'
        });
      }
      return 'email';
    } catch (error) {
      if (error?.code === 'EMAIL_SEND_FAILED' || error?.code === 'EMAIL_NOT_CONFIGURED') throw error;
      throw Object.assign(new Error('Verification email could not be sent.'), {
        status: 502,
        code: 'EMAIL_SEND_FAILED',
        cause: error
      });
    }
  };

  const verifyOtp = async (userId, purpose, code, dbExecutor = queryFn) => {
    const row = (await dbExecutor(
      'SELECT id FROM otp_verifications WHERE user_id=? AND purpose=? AND consumed_at IS NULL AND expires_at>NOW() AND attempts<5 ORDER BY created_at DESC LIMIT 1 FOR UPDATE',
      [userId, purpose]
    ))[0];
    if (!row) return false;
    const stored = (await dbExecutor('SELECT code_hash FROM otp_verifications WHERE id=?', [row.id]))[0]?.code_hash;
    if (stored !== hashOtp(String(code || '').trim())) {
      await dbExecutor('UPDATE otp_verifications SET attempts=attempts+1 WHERE id=?', [row.id]);
      return false;
    }
    await dbExecutor('UPDATE otp_verifications SET consumed_at=NOW() WHERE id=?', [row.id]);
    return true;
  };

  const issueOtpInTransaction = async (conn, userId, purpose, email, displayName) => {
    const execute = async (sql, params) => {
      const [result] = await conn.execute(sql, params);
      return result;
    };
    return issueOtp(userId, purpose, email, displayName, execute);
  };

  const transactionExecutor = conn => async (sql, params) => {
    const [result] = await conn.execute(sql, params);
    return result;
  };

  const profileName = async (dbExecutor, role, userId) => {
    const table = role === 'teacher' ? 'teacher_profiles' : 'student_profiles';
    return (await dbExecutor(`SELECT full_name FROM ${table} WHERE user_id=? LIMIT 1`, [userId]))[0]?.full_name;
  };

  const sendPendingAccountOtp = async (userId, email, fallbackName = 'there') => {
    const conn = await poolInstance.getConnection();
    let committed = false;
    try {
      await conn.beginTransaction();
      const [users] = await conn.execute(
        'SELECT id,role,email,email_verified,status FROM users WHERE id=? FOR UPDATE',
        [userId]
      );
      const user = users[0];
      if (!user || Number(user.email_verified) === 1 || !['pending', 'active'].includes(user.status)) {
        await conn.rollback();
        return null;
      }
      if (user.status === 'active') {
        await conn.execute("UPDATE users SET status='pending',session_version=session_version+1 WHERE id=? AND email_verified=0 AND status='active'", [userId]);
      }
      const name = await profileName(transactionExecutor(conn), user.role, user.id) || fallbackName;
      const delivery = await issueOtpInTransaction(conn, user.id, 'register', email, name);
      await conn.commit();
      committed = true;
      return delivery;
    } catch (error) {
      if (!committed) {
        try { await conn.rollback(); } catch {}
      }
      throw error;
    } finally {
      conn.release();
    }
  };

  async function signup({ fullName, email, password, role = 'student' }) {
    const normalizedEmail = String(email || '').toLowerCase().trim();
    const existing = (await queryFn(
      'SELECT id,email_verified,status,role FROM users WHERE email=? LIMIT 1',
      [normalizedEmail]
    ))[0];
    if (existing) {
      if (Number(existing.email_verified) !== 1 && ['pending', 'active'].includes(existing.status)) {
        const delivery = await sendPendingAccountOtp(existing.id, normalizedEmail, fullName);
        if (delivery) {
          const details = deliveryDetails(delivery);
          return {
            status: 200,
            body: {
              verificationRequired: true,
              email: normalizedEmail,
              ...details,
              resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS,
              expiresAfterSeconds: OTP_TTL_SECONDS
            }
          };
        }
      }
      throw httpError(409, 'An account with this email already exists');
    }

    const conn = await poolInstance.getConnection();
    let committed = false;
    try {
      await conn.beginTransaction();
      const passwordHash = await hashPasswordFn(password);
      const [insert] = await conn.execute(
        "INSERT INTO users(role,email,password_hash,email_verified,status) VALUES(?,?,?,0,'pending')",
        [role, normalizedEmail, passwordHash]
      );
      const userId = insert.insertId;
      if (role === 'teacher') {
        await conn.execute('INSERT INTO teacher_profiles(user_id,full_name) VALUES(?,?)', [userId, fullName]);
      } else {
        await conn.execute('INSERT INTO student_profiles(user_id,full_name) VALUES(?,?)', [userId, fullName]);
      }
      await conn.execute('INSERT INTO notification_preferences(user_id) VALUES(?)', [userId]);
      const delivery = await issueOtpInTransaction(conn, userId, 'register', normalizedEmail, fullName);
      await conn.commit();
      committed = true;
      return {
        status: 201,
        body: {
          verificationRequired: true,
          email: normalizedEmail,
          ...deliveryDetails(delivery),
          resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS,
          expiresAfterSeconds: OTP_TTL_SECONDS
        }
      };
    } catch (error) {
      if (!committed) {
        try { await conn.rollback(); } catch {}
      }
      throw error;
    } finally {
      conn.release();
    }
  }

  async function verifyEmail({ email, code }) {
    const normalizedEmail = String(email || '').toLowerCase().trim();
    const conn = await poolInstance.getConnection();
    let committed = false;
    let signedUser;
    try {
      await conn.beginTransaction();
      const [users] = await conn.execute(
        'SELECT id,role,email,status,email_verified,session_version FROM users WHERE email=? LIMIT 1 FOR UPDATE',
        [normalizedEmail]
      );
      const user = users[0];
      if (!user) {
        throw httpError(404, 'Account not found');
      }
      if (Number(user.email_verified) === 1) {
        throw httpError(400, 'Email is already verified.');
      }
      if (!['pending', 'active'].includes(user.status)) {
        throw httpError(403, 'This account cannot be verified. Contact support.');
      }

      const valid = await verifyOtp(user.id, 'register', code, transactionExecutor(conn));
      if (!valid) {
        await conn.commit();
        committed = true;
        throw httpError(400, 'Invalid or expired verification code.');
      }

      const nextSessionVersion = Number(user.session_version || 0) + 1;
      await conn.execute("UPDATE users SET email_verified=1,status='active',session_version=? WHERE id=?", [nextSessionVersion, user.id]);
      const fullName = await profileName(transactionExecutor(conn), user.role, user.id) || user.email;
      signedUser = {
        id: user.id,
        role: user.role,
        email: user.email,
        full_name: fullName,
        session_version: nextSessionVersion
      };
      await conn.commit();
      committed = true;
    } catch (error) {
      if (!committed) {
        try { await conn.rollback(); } catch {}
      }
      throw error;
    } finally {
      conn.release();
    }
    return { token: tokenForFn(signedUser), user: signedUser };
  }

  async function resendVerification({ email }) {
    const normalizedEmail = String(email || '').toLowerCase().trim();
    const user = (await queryFn(
      'SELECT id,email,email_verified,role,status FROM users WHERE email=? LIMIT 1',
      [normalizedEmail]
    ))[0];
    if (!user || Number(user.email_verified) === 1 || !['pending', 'active'].includes(user.status)) {
      return { ok: true, delivery: 'none', message: 'If the account needs verification, a new code will be provided.' };
    }
    const delivery = await sendPendingAccountOtp(user.id, user.email);
    if (!delivery) return { ok: true, delivery: 'none', message: 'If the account needs verification, a new code will be provided.' };
    return {
      ok: true,
      ...deliveryDetails(delivery),
      resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS,
      expiresAfterSeconds: OTP_TTL_SECONDS
    };
  }

  async function verifyOtpForUser(userId, purpose, code) {
    return verifyOtp(userId, purpose, code, queryFn);
  }

  async function resetPassword({ email, code, password }) {
    const normalizedEmail = String(email || '').toLowerCase().trim();
    // Hash before opening the transaction so password hashing does not extend
    // the time that the user and OTP rows are locked.
    const passwordHash = await hashPasswordFn(password);
    const conn = await poolInstance.getConnection();
    let committed = false;
    try {
      await conn.beginTransaction();
      const [users] = await conn.execute(
        'SELECT id FROM users WHERE email=? LIMIT 1 FOR UPDATE',
        [normalizedEmail]
      );
      const user = users[0];
      if (!user) {
        await conn.rollback();
        return false;
      }

      const valid = await verifyOtp(user.id, 'reset', code, transactionExecutor(conn));
      if (!valid) {
        // Invalid attempts must persist, while still leaving the password and
        // session version untouched.
        await conn.commit();
        committed = true;
        return false;
      }

      await conn.execute(
        'UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?',
        [passwordHash, user.id]
      );
      await conn.commit();
      committed = true;
      return true;
    } catch (error) {
      if (!committed) {
        try { await conn.rollback(); } catch {}
      }
      throw error;
    } finally {
      conn.release();
    }
  }

  return { signup, verifyEmail, resendVerification, issueOtp, verifyOtpForUser, resetPassword };
}

export const authRegistrationService = createAuthRegistrationService();
