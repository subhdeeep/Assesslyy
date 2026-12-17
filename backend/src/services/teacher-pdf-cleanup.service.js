import { storageObjectKey } from './storage.service.js';

const AVAILABLE_STATUSES = new Set(['ready', 'processing', 'generated', 'saved', 'cleanup_pending']);
const DAY_SECONDS = 24 * 60 * 60;

function unwrapRows(result) {
  return Array.isArray(result?.[0]) ? result[0] : result;
}

export async function scheduleTeacherPdfCleanup({ connection, fileId, ownerId, delaySeconds = DAY_SECONDS }) {
  await connection.beginTransaction();
  try {
    const [files] = await connection.execute(`SELECT f.id,f.status,f.storage_path,f.mime_type,u.role owner_role
      FROM files f JOIN users u ON u.id=f.owner_id
      WHERE f.id=? AND f.owner_id=? FOR UPDATE`, [fileId, ownerId]);
    const file = files[0];
    if (!file) {
      await connection.rollback();
      return { scheduled: false, missing: true };
    }
    if (file.owner_role !== 'teacher' || file.mime_type !== 'application/pdf') {
      await connection.rollback();
      throw Object.assign(new Error('Only teacher PDF source files can be scheduled for cleanup.'), { status: 409 });
    }
    if (file.status === 'deleted') {
      await connection.commit();
      return { scheduled: false, deleted: true };
    }
    if (file.status === 'cleanup_pending') {
      await connection.commit();
      return { scheduled: true, alreadyScheduled: true };
    }
    if (!AVAILABLE_STATUSES.has(file.status)) {
      await connection.rollback();
      throw Object.assign(new Error('This PDF is not ready for safe cleanup.'), { status: 409 });
    }

    const [activeJobs] = await connection.execute(`
  SELECT id FROM ai_generation_jobs
  WHERE source_file_id = ?
    AND user_id = ?
    AND status IN ('queued', 'processing')
  LIMIT 1 FOR UPDATE
`, [file.id, ownerId]);

    if (activeJobs.length) {
      await connection.rollback();
      throw Object.assign(
        new Error('This PDF is currently being used by an active AI job.'),
        { status: 409 }
      );
    }

    // Local paths may be rollback copies from an older migration. Leave those
    // untouched until the cloud migration has been verified.
    if (!storageObjectKey(file.storage_path)) {
      await connection.rollback();
      throw Object.assign(new Error('This legacy local PDF is preserved for migration verification.'), { status: 409 });
    }

    await connection.execute(`UPDATE files SET status='cleanup_pending',
      cleanup_after=DATE_ADD(NOW(), INTERVAL ? SECOND) WHERE id=? AND owner_id=?`, [delaySeconds, file.id, ownerId]);
    await connection.commit();
    return { scheduled: true, delaySeconds };
  } catch (error) {
    try { await connection.rollback(); } catch { }
    throw error;
  }
}

export async function cleanupTeacherPdfSafely({
  connection,
  fileId,
  ownerId,
  verifyObject,
  downloadObject,
  removeObject,
  restoreObject,
  now = Date.now()
}) {
  let transactionStarted = false;
  let removed = false;
  let backup = null;
  let objectKey = null;
  let file = null;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const [files] = await connection.execute(`SELECT f.id,f.owner_id,f.original_name,f.storage_path,f.mime_type,
      f.status,f.cleanup_after,u.role owner_role
      FROM files f JOIN users u ON u.id=f.owner_id
      WHERE f.id=? AND f.owner_id=? FOR UPDATE`, [fileId, ownerId]);
    file = files[0];
    if (!file || file.owner_role !== 'teacher' || file.mime_type !== 'application/pdf') {
      await connection.rollback();
      transactionStarted = false;
      return { deleted: false, skipped: true };
    }
    const due = file.status === 'cleanup_pending' && file.cleanup_after && new Date(file.cleanup_after).getTime() <= now;
    if (!due) {
      await connection.rollback();
      transactionStarted = false;
      return { deleted: false, skipped: true };
    }

    const [attachments] = await connection.execute('SELECT id FROM student_answers WHERE attachment_id=? LIMIT 1 FOR UPDATE', [file.id]);
    const [activeJobs] = await connection.execute(`
  SELECT id FROM ai_generation_jobs
  WHERE source_file_id = ?
    AND user_id = ?
    AND status IN ('queued', 'processing')
  LIMIT 1 FOR UPDATE
`, [file.id, ownerId]);

    if (attachments.length || activeJobs.length) {
      await connection.execute(`
    UPDATE files
    SET status = 'ready', cleanup_after = NULL
    WHERE id = ? AND owner_id = ?
  `, [file.id, ownerId]);

      await connection.commit();
      transactionStarted = false;
      return { deleted: false, protected: true };
    }

    objectKey = storageObjectKey(file.storage_path);
    if (!objectKey) {
      // This is a legacy local rollback file; only the verified migration
      // workflow may remove it.
      await connection.execute(`UPDATE files SET status='ready',cleanup_after=NULL WHERE id=? AND owner_id=?`, [file.id, ownerId]);
      await connection.commit();
      transactionStarted = false;
      return { deleted: false, preservedLocal: true };
    }

    let exists = false;
    try { exists = await verifyObject(objectKey); }
    catch (error) {
      if (Number(error?.status) !== 404) throw error;
    }
    if (exists) {
      backup = await downloadObject(objectKey);
      await removeObject(objectKey);
      removed = true;
    }

    await connection.execute(`UPDATE files SET status='deleted',storage_path='',cleanup_after=NULL
      WHERE id=? AND owner_id=? AND status='cleanup_pending'`, [file.id, ownerId]);
    await connection.commit();
    transactionStarted = false;
    return { deleted: true, objectRemoved: exists };
  } catch (error) {
    if (transactionStarted) {
      try { await connection.rollback(); } catch { }
      transactionStarted = false;
    }
    if (removed && backup && objectKey) {
      try { await restoreObject(objectKey, backup, file?.mime_type || 'application/pdf'); } catch { }
    }
    throw error;
  }
}

/**
 * Safe to call after every server start and from the shared scheduled worker.
 * Due rows are persisted before object operations, making a restart resumable.
 */
export async function runTeacherPdfCleanup({ query, pool, verifyObject, downloadObject, removeObject, restoreObject }) {
  // A process can stop after a job is marked failed/completed but before the
  // file state is settled. Reconcile those rows on every scheduler pass. Files
  // with a queued/processing job stay protected and are left untouched.
  await query(`UPDATE files f
    JOIN users u ON u.id=f.owner_id
    LEFT JOIN (
      SELECT j.source_file_id,j.user_id,
        SUBSTRING_INDEX(GROUP_CONCAT(j.status ORDER BY j.updated_at DESC,j.created_at DESC),',',1) latest_status
      FROM ai_generation_jobs j WHERE j.source_file_id IS NOT NULL
      GROUP BY j.source_file_id,j.user_id
    ) latest ON latest.source_file_id=f.id AND latest.user_id=f.owner_id
    SET f.status=IF(latest.latest_status='completed','generated','ready'),
      f.cleanup_after=IF(latest.latest_status='completed',DATE_ADD(NOW(), INTERVAL 7 DAY),NULL)
    WHERE u.role='teacher' AND f.mime_type='application/pdf' AND f.status='processing'
      AND NOT EXISTS (SELECT 1 FROM ai_generation_jobs active_job
        WHERE active_job.source_file_id=f.id AND active_job.user_id=f.owner_id
          AND active_job.status IN ('queued','processing'))`);
  await query(`UPDATE files f JOIN users u ON u.id=f.owner_id
    SET f.status='cleanup_pending',f.cleanup_after=NOW()
    WHERE u.role='teacher' AND f.mime_type='application/pdf' AND f.status='pending'
      AND f.created_at < DATE_SUB(NOW(), INTERVAL 2 HOUR)`);
  await query(`UPDATE files f JOIN users u ON u.id=f.owner_id
    SET f.status='cleanup_pending'
    WHERE u.role='teacher' AND f.mime_type='application/pdf'
      AND f.status IN ('ready','generated','saved') AND f.cleanup_after IS NOT NULL
      AND f.cleanup_after<=NOW()`);
  const due = unwrapRows(await query(`SELECT f.id,f.owner_id FROM files f JOIN users u ON u.id=f.owner_id
    WHERE u.role='teacher' AND f.mime_type='application/pdf' AND f.status='cleanup_pending'
      AND f.cleanup_after<=NOW() ORDER BY f.cleanup_after ASC LIMIT 100`));
  const results = [];
  for (const row of due) {
    const connection = await pool.getConnection();
    try {
      results.push(await cleanupTeacherPdfSafely({ connection, fileId: row.id, ownerId: row.owner_id, verifyObject, downloadObject, removeObject, restoreObject }));
    } finally {
      connection.release();
    }
  }
  return results;
}
