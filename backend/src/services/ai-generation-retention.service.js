export const AI_GENERATION_TRANSIENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Completed jobs are durable history; stale work expires without row deletion. */
export function isExpiredTransientGenerationJob(status, createdAt, now = Date.now()) {
  if (status === 'completed') return false;
  const createdAtMs = new Date(createdAt).getTime();
  return Number.isFinite(createdAtMs) && now - createdAtMs > AI_GENERATION_TRANSIENT_RETENTION_MS;
}

export async function cleanupExpiredTransientGenerationJobs(query) {
  return query(`UPDATE ai_generation_jobs
                SET status='failed',error_message='Generation job was abandoned and expired.',error_status=410,updated_at=NOW()
                WHERE status IN ('queued','processing')
                  AND created_at < DATE_SUB(NOW(), INTERVAL 7 DAY)`);
}

export async function deleteTeacherGenerationJob(query, jobId, teacherId) {
  const result = await query(
    'DELETE FROM ai_generation_jobs WHERE id=? AND user_id=?',
    [jobId, teacherId]
  );
  return Number(result?.affectedRows || 0) > 0;
}
