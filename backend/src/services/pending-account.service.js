import { query, pool } from '../config/db.js';

export async function markActiveUnverifiedAccountsPending(queryFn = query) {
  const result = await queryFn(
    "UPDATE users SET status='pending',session_version=session_version+1 WHERE role IN ('teacher','student') AND email_verified=0 AND status='active'"
  );
  return Number(result?.affectedRows || 0);
}

export async function cleanupStalePendingAccounts({ poolInstance = pool, batchSize = 100 } = {}) {
  const limit = Math.max(1, Math.min(500, Math.floor(Number(batchSize) || 100)));
  const conn = await poolInstance.getConnection();
  let committed = false;
  try {
    await conn.beginTransaction();
    // Account deletion cascades memberships and can affect assessments or marks, so only
    // remove empty pending registrations and leave any account with domain records intact.
    const [accounts] = await conn.execute(`
      SELECT u.id,u.role
      FROM users u
      WHERE u.role IN ('teacher','student')
        AND u.email_verified=0
        AND u.status='pending'
        AND u.created_at < DATE_SUB(NOW(), INTERVAL 24 HOUR)
        AND NOT EXISTS (SELECT 1 FROM classes c WHERE c.teacher_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM class_members cm WHERE cm.student_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM assessments a WHERE a.teacher_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.student_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM results r WHERE r.student_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM evaluations e WHERE e.evaluator_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM questions q WHERE q.teacher_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM question_bank qb WHERE qb.owner_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM files f WHERE f.owner_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM institution_members im WHERE im.user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM ai_generation_jobs j WHERE j.user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM ai_usage au WHERE au.user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM subscriptions sub WHERE sub.user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id=u.id)
        AND NOT EXISTS (SELECT 1 FROM assessment_templates t WHERE t.owner_id=u.id)
      ORDER BY u.created_at ASC
      LIMIT ${limit}
      FOR UPDATE
    `);

    let deleted = 0;
    for (const account of accounts) {
      await conn.execute('DELETE FROM otp_verifications WHERE user_id=?', [account.id]);
      const profileTable = account.role === 'teacher' ? 'teacher_profiles' : 'student_profiles';
      await conn.execute(`DELETE FROM ${profileTable} WHERE user_id=?`, [account.id]);
      const [result] = await conn.execute(
        "DELETE FROM users WHERE id=? AND role IN ('teacher','student') AND email_verified=0 AND status='pending' AND created_at < DATE_SUB(NOW(), INTERVAL 24 HOUR)",
        [account.id]
      );
      deleted += Number(result?.affectedRows || 0);
    }
    await conn.commit();
    committed = true;
    return { deleted, checked: accounts.length };
  } catch (error) {
    if (!committed) {
      try { await conn.rollback(); } catch {}
    }
    throw error;
  } finally {
    conn.release();
  }
}
