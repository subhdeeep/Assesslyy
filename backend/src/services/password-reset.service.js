export const GENERIC_PASSWORD_RESET_RESPONSE = Object.freeze({
  ok: true,
  message: 'If an account exists, password reset instructions can be sent.'
});

export async function requestPasswordReset({ email, queryFn, issueOtpFn, warnFn = console.warn }) {
  const normalizedEmail = String(email || '').toLowerCase().trim();
  const user = (await queryFn('SELECT id,email,role FROM users WHERE email=? LIMIT 1', [normalizedEmail]))[0];
  if (user) {
    try {
      const profileTable = user.role === 'teacher' ? 'teacher_profiles' : 'student_profiles';
      const profile = (await queryFn(`SELECT full_name FROM ${profileTable} WHERE user_id=? LIMIT 1`, [user.id]))[0];
      await issueOtpFn(user.id, 'reset', user.email, profile?.full_name || 'there');
    } catch (error) {
      // Do not make a cooldown or delivery failure an email-existence signal.
      warnFn(`[Auth] reset delivery was not completed (${String(error?.code || error?.status || 'delivery error')}).`);
    }
  }
  return { ...GENERIC_PASSWORD_RESET_RESPONSE };
}
