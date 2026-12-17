import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthRegistrationService, OTP_RESEND_COOLDOWN_SECONDS, OTP_TTL_SECONDS } from '../src/services/auth-registration.service.js';
import { createAuthMiddleware, requireRole } from '../src/middleware/auth.js';
import { cleanupStalePendingAccounts, markActiveUnverifiedAccountsPending } from '../src/services/pending-account.service.js';
import { requestPasswordReset } from '../src/services/password-reset.service.js';

const copy = value => structuredClone(value);

class MemoryAuthDatabase {
  constructor() {
    this.state = { users: [], teacherProfiles: [], studentProfiles: [], otps: [], notificationPreferences: [], subscriptions: [] };
    this.nextUserId = 1;
    this.nextOtpId = 1;
    this.recentOtpAgeSeconds = null;
    this.sqlCalls = [];
    this.events = [];
    this.queryFn = (sql, params = []) => this.execute(sql, params);
    this.pool = { getConnection: async () => this.connection() };
  }

  connection() {
    const database = this;
    let snapshot;
    return {
      async beginTransaction() {
        snapshot = { state: copy(database.state), nextUserId: database.nextUserId, nextOtpId: database.nextOtpId };
        database.events.push('begin');
      },
      async execute(sql, params = []) {
        return [await database.execute(sql, params)];
      },
      async commit() { database.events.push('commit'); snapshot = null; },
      async rollback() {
        if (snapshot) {
          database.state = snapshot.state;
          database.nextUserId = snapshot.nextUserId;
          database.nextOtpId = snapshot.nextOtpId;
        }
        database.events.push('rollback');
        snapshot = null;
      },
      release() { database.events.push('release'); }
    };
  }

  async execute(sql, params = []) {
    this.sqlCalls.push({ sql, params: copy(params) });
    const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();
    if (normalized.startsWith('select id,email_verified,status,role from users where email=')) {
      return this.state.users.filter(user => user.email === params[0]).map(copy);
    }
    if (normalized.startsWith('select id from users where email=')) {
      return this.state.users.filter(user => user.email === params[0]).map(({ id }) => ({ id }));
    }
    if (normalized.startsWith('select id,role,email,email_verified,status from users where id=')) {
      return this.state.users.filter(user => String(user.id) === String(params[0])).map(copy);
    }
    if (normalized.startsWith('select id,role,email,status,email_verified,session_version from users where email=')) {
      return this.state.users.filter(user => user.email === params[0]).map(copy);
    }
    if (normalized.startsWith('select id,email,email_verified,role,status from users where email=')) {
      return this.state.users.filter(user => user.email === params[0]).map(copy);
    }
    if (normalized.startsWith('insert into users(')) {
      const user = { id: this.nextUserId++, role: params[0], email: params[1], password_hash: params[2], email_verified: 0, status: 'pending', session_version: 0 };
      this.state.users.push(user);
      return { insertId: user.id, affectedRows: 1 };
    }
    if (normalized.startsWith("update users set status='pending',session_version=session_version+1")) {
      const user = this.state.users.find(row => String(row.id) === String(params[0]));
      if (user && Number(user.email_verified) === 0 && user.status === 'active') {
        user.status = 'pending';
        user.session_version += 1;
        return { affectedRows: 1 };
      }
      return { affectedRows: 0 };
    }
    if (normalized.startsWith("update users set email_verified=1,status='active',session_version=")) {
      const user = this.state.users.find(row => String(row.id) === String(params[1]));
      if (user) Object.assign(user, { email_verified: 1, status: 'active', session_version: Number(params[0]) });
      return { affectedRows: user ? 1 : 0 };
    }
    if (normalized.startsWith('update users set password_hash=?,session_version=session_version+1 where id=')) {
      const user = this.state.users.find(row => String(row.id) === String(params[1]));
      if (user) { user.password_hash = params[0]; user.session_version += 1; }
      return { affectedRows: user ? 1 : 0 };
    }
    if (normalized.startsWith('insert into teacher_profiles')) {
      this.state.teacherProfiles.push({ user_id: params[0], full_name: params[1] });
      return { affectedRows: 1 };
    }
    if (normalized.startsWith('insert into student_profiles')) {
      this.state.studentProfiles.push({ user_id: params[0], full_name: params[1] });
      return { affectedRows: 1 };
    }
    if (normalized.startsWith('insert into notification_preferences')) {
      this.state.notificationPreferences.push({ user_id: params[0] });
      return { affectedRows: 1 };
    }
    if (normalized.startsWith('insert into subscriptions')) {
      this.state.subscriptions.push({ user_id: params[0], plan: params[1], status: 'active' });
      return { affectedRows: 1 };
    }
    if (normalized.startsWith('select id, timestampdiff(second, created_at, now()) as age_seconds from otp_verifications')) {
      const rows = this.state.otps.filter(row => String(row.user_id) === String(params[0]) && row.purpose === params[1]);
      const recent = rows.at(-1);
      if (!recent) return [];
      return [{ id: recent.id, age_seconds: this.recentOtpAgeSeconds ?? recent.age_seconds ?? 0 }];
    }
    if (normalized.startsWith('update otp_verifications set consumed_at=now() where user_id=')) {
      for (const otp of this.state.otps) {
        if (String(otp.user_id) === String(params[0]) && otp.purpose === params[1] && !otp.consumed_at) otp.consumed_at = true;
      }
      return { affectedRows: 1 };
    }
    if (normalized.startsWith('insert into otp_verifications')) {
      this.state.otps.push({ id: this.nextOtpId++, user_id: params[0], purpose: params[1], code_hash: params[2], consumed_at: false, attempts: 0, expired: false, age_seconds: 0 });
      return { affectedRows: 1 };
    }
    if (normalized.startsWith('select id from otp_verifications where user_id=')) {
      const row = this.state.otps.findLast(otp => String(otp.user_id) === String(params[0]) && otp.purpose === params[1] && !otp.consumed_at && !otp.expired && otp.attempts < 5);
      return row ? [{ id: row.id }] : [];
    }
    if (normalized.startsWith('select code_hash from otp_verifications where id=')) {
      const row = this.state.otps.find(otp => String(otp.id) === String(params[0]));
      return row ? [{ code_hash: row.code_hash }] : [];
    }
    if (normalized.startsWith('update otp_verifications set attempts=attempts+1')) {
      const row = this.state.otps.find(otp => String(otp.id) === String(params[0]));
      if (row) row.attempts += 1;
      return { affectedRows: row ? 1 : 0 };
    }
    if (normalized.startsWith('update otp_verifications set consumed_at=now() where id=')) {
      const row = this.state.otps.find(otp => String(otp.id) === String(params[0]));
      if (row) row.consumed_at = true;
      return { affectedRows: row ? 1 : 0 };
    }
    if (normalized.startsWith('select full_name from teacher_profiles')) {
      return this.state.teacherProfiles.filter(row => String(row.user_id) === String(params[0])).map(row => ({ full_name: row.full_name }));
    }
    if (normalized.startsWith('select full_name from student_profiles')) {
      return this.state.studentProfiles.filter(row => String(row.user_id) === String(params[0])).map(row => ({ full_name: row.full_name }));
    }
    throw new Error(`Unimplemented fake SQL: ${sql}`);
  }
}

function makeRegistrationService(database, options = {}) {
  const sent = [];
  const tokenCalls = [];
  const service = createAuthRegistrationService({
    queryFn: database.queryFn,
    poolInstance: database.pool,
    hashPasswordFn: async password => `hash:${password}`,
    generateOtpFn: () => '2468',
    sendMailFn: async message => { sent.push(message); return { devMode: true }; },
    tokenForFn: user => { tokenCalls.push(user); return 'test.jwt.token'; },
    ...options
  });
  return { service, sent, tokenCalls };
}

test('registration creates an unverified pending account and returns no JWT before OTP verification', async () => {
  const database = new MemoryAuthDatabase();
  const { service, sent, tokenCalls } = makeRegistrationService(database);
  const result = await service.signup({ fullName: 'A Student', email: 'Student@Example.com', password: 'password-123', role: 'student' });

  assert.equal(result.status, 201);
  assert.equal(result.body.delivery, 'development_console');
  assert.match(result.body.message, /no email was sent/i);
  assert.equal(Object.hasOwn(result.body, 'token'), false);
  assert.deepEqual(database.state.users.map(({ email, email_verified, status }) => ({ email, email_verified, status })), [
    { email: 'student@example.com', email_verified: 0, status: 'pending' }
  ]);
  assert.match(sent[0].text, /Your verification code is: 2468/);
  assert.equal(tokenCalls.length, 0);
  assert.ok(database.events.includes('commit'));
});

test('SMTP failure rolls the entire new registration back', async () => {
  const database = new MemoryAuthDatabase();
  const error = Object.assign(new Error('SMTP unavailable'), { code: 'EMAIL_SEND_FAILED', status: 502 });
  const { service } = makeRegistrationService(database, { sendMailFn: async () => { throw error; } });

  await assert.rejects(service.signup({ fullName: 'Teacher', email: 'teacher@example.com', password: 'password-123', role: 'teacher' }), /SMTP unavailable/);
  assert.equal(database.state.users.length, 0);
  assert.equal(database.state.teacherProfiles.length, 0);
  assert.equal(database.state.otps.length, 0);
  assert.ok(database.events.includes('rollback'));
  assert.equal(database.events.includes('commit'), false);
});

test('registration reports email delivery only after the mailer confirms a send', async () => {
  const database = new MemoryAuthDatabase();
  const { service } = makeRegistrationService(database, { sendMailFn: async () => ({ messageId: 'mail-123' }) });
  const result = await service.signup({ fullName: 'Teacher', email: 'teacher@example.com', password: 'password-123', role: 'teacher' });
  assert.equal(result.body.delivery, 'email');
  assert.match(result.body.message, /Verification email sent/);

  const unconfirmedDb = new MemoryAuthDatabase();
  const unconfirmed = makeRegistrationService(unconfirmedDb, { sendMailFn: async () => undefined }).service;
  await assert.rejects(unconfirmed.signup({ fullName: 'Student', email: 'student@example.com', password: 'password-123' }), /delivery was not confirmed/i);
  assert.equal(unconfirmedDb.state.users.length, 0);
  assert.ok(unconfirmedDb.events.includes('rollback'));
});

test('OTP verification is the only path that creates a token and consumes the code once', async () => {
  const database = new MemoryAuthDatabase();
  const { service, tokenCalls } = makeRegistrationService(database);
  const signup = await service.signup({ fullName: 'A Student', email: 'student@example.com', password: 'password-123' });
  assert.equal(signup.body.token, undefined);

  await assert.rejects(service.verifyEmail({ email: 'student@example.com', code: '0000' }), /Invalid or expired/);
  assert.equal(tokenCalls.length, 0);
  assert.equal(database.state.users[0].status, 'pending');
  assert.equal(database.state.otps[0].attempts, 1);

  const verified = await service.verifyEmail({ email: 'student@example.com', code: '2468' });
  assert.equal(verified.token, 'test.jwt.token');
  assert.equal(tokenCalls.length, 1);
  assert.equal(database.state.users[0].email_verified, 1);
  assert.equal(database.state.users[0].status, 'active');
  assert.equal(database.state.users[0].session_version, 1);
  assert.equal(database.state.otps[0].consumed_at, true);
  await assert.rejects(service.verifyEmail({ email: 'student@example.com', code: '2468' }), /already verified/);
  assert.equal(tokenCalls.length, 1);
});

test('expired OTP cannot activate an account or issue a JWT', async () => {
  const database = new MemoryAuthDatabase();
  const { service, tokenCalls } = makeRegistrationService(database);
  await service.signup({ fullName: 'A Student', email: 'student@example.com', password: 'password-123' });
  database.state.otps[0].expired = true;

  await assert.rejects(service.verifyEmail({ email: 'student@example.com', code: '2468' }), /Invalid or expired/);
  assert.equal(database.state.users[0].email_verified, 0);
  assert.equal(database.state.users[0].status, 'pending');
  assert.equal(tokenCalls.length, 0);
});

test('resend keeps the cooldown and ten-minute expiration and identifies console delivery', async () => {
  const database = new MemoryAuthDatabase();
  const { service } = makeRegistrationService(database);
  await service.signup({ fullName: 'A Student', email: 'student@example.com', password: 'password-123' });
  const initialOtpCount = database.state.otps.length;

  database.recentOtpAgeSeconds = OTP_RESEND_COOLDOWN_SECONDS - 1;
  await assert.rejects(service.resendVerification({ email: 'student@example.com' }), error => error.status === 429 && error.retryAfterSeconds === 1);
  assert.equal(database.state.otps.length, initialOtpCount);

  database.recentOtpAgeSeconds = OTP_RESEND_COOLDOWN_SECONDS;
  const resent = await service.resendVerification({ email: 'student@example.com' });
  assert.equal(resent.delivery, 'development_console');
  assert.match(resent.message, /no email was sent/i);
  assert.equal(resent.expiresAfterSeconds, OTP_TTL_SECONDS);
  assert.equal(database.state.otps.length, initialOtpCount + 1);
  const otpInsert = database.sqlCalls.findLast(call => call.sql.toLowerCase().includes('insert into otp_verifications'));
  assert.match(otpInsert.sql, /DATE_ADD\(NOW\(\), INTERVAL 10 MINUTE\)/i);
  assert.ok(database.events.filter(event => event === 'rollback').length >= 1);
});

test('password reset verifies and consumes OTP, changes password and invalidates sessions atomically', async () => {
  const database = new MemoryAuthDatabase();
  const { service } = makeRegistrationService(database);
  await service.signup({ fullName: 'Student', email: 'student@example.com', password: 'old-password-123' });
  const user = database.state.users[0];
  await service.issueOtp(user.id, 'reset', user.email, 'Student');
  database.state.users[0].session_version = 5;
  const reset = await service.resetPassword({ email: 'STUDENT@example.com', code: '2468', password: 'new-password-123' });

  assert.equal(reset, true);
  assert.equal(database.state.users[0].password_hash, 'hash:new-password-123');
  assert.equal(database.state.users[0].session_version, 6);
  assert.equal(database.state.otps.at(-1).consumed_at, true);
  assert.ok(database.events.includes('begin'));
  assert.ok(database.events.includes('commit'));
  assert.ok(database.events.includes('release'));
});

test('invalid password reset OTP persists its attempt without changing the password or session version', async () => {
  const database = new MemoryAuthDatabase();
  const { service } = makeRegistrationService(database);
  await service.signup({ fullName: 'Student', email: 'student@example.com', password: 'old-password-123' });
  const user = database.state.users[0];
  await service.issueOtp(user.id, 'reset', user.email, 'Student');
  const original = { password_hash: user.password_hash, session_version: user.session_version };

  assert.equal(await service.resetPassword({ email: user.email, code: '0000', password: 'new-password-123' }), false);
  assert.equal(user.password_hash, original.password_hash);
  assert.equal(user.session_version, original.session_version);
  assert.equal(database.state.otps.at(-1).attempts, 1);
  assert.ok(database.events.includes('commit'));
});

test('auth middleware blocks unverified, pending, and stale-session tokens', async () => {
  let currentUser = { id: 1, role: 'student', email: 's@example.com', status: 'active', email_verified: 0, session_version: 2 };
  const middleware = createAuthMiddleware({
    queryFn: async () => [currentUser],
    verifyTokenFn: () => ({ id: currentUser.id, sessionVersion: 2 })
  });
  const invoke = async authorization => {
    const state = { status: 200, body: null, next: false, user: null };
    const res = { status(code) { state.status = code; return this; }, json(body) { state.body = body; return this; } };
    const req = { headers: { authorization } };
    await middleware(req, res, () => { state.next = true; });
    state.user = req.user;
    return state;
  };

  assert.equal((await invoke('Bearer token')).status, 401);
  currentUser = { ...currentUser, email_verified: 1, status: 'pending' };
  assert.equal((await invoke('Bearer token')).status, 401);
  currentUser = { ...currentUser, status: 'active', session_version: 3 };
  assert.equal((await invoke('Bearer token')).status, 401);
  currentUser = { ...currentUser, session_version: 2 };
  const allowed = await invoke('Bearer token');
  assert.equal(allowed.next, true);
  assert.equal(allowed.user.email_verified, 1);
});

test('auth middleware distinguishes an invalid token from a temporary database outage', async () => {
  const invoke = async middleware => {
    const state = { status: 200, body: null, next: false };
    const res = { status(code) { state.status = code; return this; }, json(body) { state.body = body; return this; } };
    await middleware({ headers: { authorization: 'Bearer token' } }, res, () => { state.next = true; });
    return state;
  };
  const invalid = await invoke(createAuthMiddleware({ queryFn: async () => { throw new Error('should not query'); }, verifyTokenFn: () => { throw new Error('bad signature'); } }));
  assert.equal(invalid.status, 401);
  const unavailable = await invoke(createAuthMiddleware({ queryFn: async () => { throw Object.assign(new Error('database offline'), { code: 'ECONNREFUSED' }); }, verifyTokenFn: () => ({ id: 1, sessionVersion: 1 }) }));
  assert.equal(unavailable.status, 503);
  assert.match(unavailable.body.message, /temporarily unavailable/);
});

test('teacher-only class operations reject students and allow teachers', () => {
  const middleware = requireRole('teacher');
  const invoke = role => {
    const state = { status: 200, denied: null, next: false };
    const res = { status(code) { state.status = code; return this; }, json(body) { state.denied = body; return this; } };
    middleware({ user: { role } }, res, () => { state.next = true; });
    return state;
  };
  assert.deepEqual(invoke('student'), { status: 403, denied: { message: 'You do not have permission for this action' }, next: false });
  assert.deepEqual(invoke('teacher'), { status: 200, denied: null, next: true });
});

test('forgot-password response stays identical for missing accounts and delivery failures', async () => {
  const unknown = await requestPasswordReset({ email: 'missing@example.com', queryFn: async () => [], issueOtpFn: async () => assert.fail('unknown accounts must not receive an OTP') });
  const logs = [];
  const existing = await requestPasswordReset({
    email: 'KNOWN@example.com',
    queryFn: async sql => sql.startsWith('SELECT id,email,role') ? [{ id: 7, email: 'known@example.com', role: 'student' }] : [{ full_name: 'Student' }],
    issueOtpFn: async () => { throw Object.assign(new Error('mail details'), { code: 'EMAIL_SEND_FAILED' }); },
    warnFn: message => logs.push(message)
  });
  assert.deepEqual(existing, unknown);
  assert.doesNotMatch(JSON.stringify(existing), /development_console|known@example/i);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /mail details/);
});

test('legacy active unverified accounts are demoted and their session versions incremented', async () => {
  const users = [
    { id: 1, role: 'teacher', status: 'active', email_verified: 0, session_version: 4 },
    { id: 2, role: 'student', status: 'active', email_verified: 1, session_version: 7 },
    { id: 3, role: 'teacher', status: 'suspended', email_verified: 0, session_version: 1 }
  ];
  let executedSql = '';
  const changed = await markActiveUnverifiedAccountsPending(async sql => {
    executedSql = sql;
    for (const user of users) {
      if (['teacher', 'student'].includes(user.role) && user.status === 'active' && Number(user.email_verified) === 0) {
        user.status = 'pending';
        user.session_version += 1;
      }
    }
    return { affectedRows: 1 };
  });
  assert.equal(changed, 1);
  assert.match(executedSql, /session_version=session_version\+1/);
  assert.deepEqual(users.map(user => [user.status, user.session_version]), [['pending', 5], ['active', 7], ['suspended', 1]]);
});

test('stale cleanup deletes only old unverified pending accounts without protected class or assessment records', async () => {
  const accounts = [
    { id: 1, role: 'student', status: 'pending', email_verified: 0, hoursOld: 30, protected: false },
    { id: 2, role: 'teacher', status: 'active', email_verified: 0, hoursOld: 100, protected: false },
    { id: 3, role: 'student', status: 'pending', email_verified: 1, hoursOld: 100, protected: false },
    { id: 4, role: 'teacher', status: 'pending', email_verified: 0, hoursOld: 50, protected: true },
    { id: 5, role: 'student', status: 'pending', email_verified: 0, hoursOld: 4, protected: false },
    { id: 6, role: 'student', status: 'pending', email_verified: 0, hoursOld: 100, protected: false, financialHistory: true }
  ];
  const deletedRelated = [];
  let selectionSql = '';
  const conn = {
    async beginTransaction() {},
    async execute(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();
      if (normalized.startsWith('select u.id,u.role from users')) {
        selectionSql = normalized;
        const rows = accounts.filter(account => account.role !== 'admin' && account.status === 'pending' && Number(account.email_verified) === 0 && account.hoursOld > 24 && !account.protected && !account.financialHistory);
        return [rows.map(({ id, role }) => ({ id, role }))];
      }
      if (normalized.startsWith('delete from otp_verifications')) { deletedRelated.push(['otp', params[0]]); return [{ affectedRows: 1 }]; }
      if (normalized.startsWith('delete from student_profiles')) { deletedRelated.push(['student_profile', params[0]]); return [{ affectedRows: 1 }]; }
      if (normalized.startsWith('delete from teacher_profiles')) { deletedRelated.push(['teacher_profile', params[0]]); return [{ affectedRows: 1 }]; }
      if (normalized.startsWith('delete from users')) {
        deletedRelated.push(['user', params[0]]);
        const account = accounts.find(item => item.id === params[0]);
        if (account) account.deleted = true;
        return [{ affectedRows: account ? 1 : 0 }];
      }
      throw new Error(`Unimplemented cleanup SQL: ${sql}`);
    },
    async commit() {},
    async rollback() { throw new Error('Cleanup unexpectedly rolled back'); },
    release() {}
  };
  const result = await cleanupStalePendingAccounts({ poolInstance: { getConnection: async () => conn } });

  assert.deepEqual(result, { deleted: 1, checked: 1 });
  assert.equal(accounts.find(account => account.id === 1).deleted, true);
  assert.equal(accounts.find(account => account.id === 2).deleted, undefined);
  assert.equal(accounts.find(account => account.id === 3).deleted, undefined);
  assert.equal(accounts.find(account => account.id === 4).deleted, undefined);
  assert.equal(accounts.find(account => account.id === 5).deleted, undefined);
  assert.equal(accounts.find(account => account.id === 6).deleted, undefined);
  assert.match(selectionSql, /u\.email_verified=0/);
  assert.match(selectionSql, /u\.status='pending'/);
  assert.match(selectionSql, /date_sub\(now\(\), interval 24 hour\)/);
  assert.match(selectionSql, /not exists \(select 1 from classes/);
  assert.match(selectionSql, /not exists \(select 1 from class_members/);
  assert.match(selectionSql, /not exists \(select 1 from assessments/);
  assert.match(selectionSql, /not exists \(select 1 from submissions/);
  assert.match(selectionSql, /not exists \(select 1 from subscriptions/);
  assert.match(selectionSql, /not exists \(select 1 from payments/);
  assert.match(selectionSql, /not exists \(select 1 from ai_usage/);
  assert.deepEqual(deletedRelated, [['otp', 1], ['student_profile', 1], ['user', 1]]);
});
