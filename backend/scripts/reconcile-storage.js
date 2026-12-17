import 'dotenv/config';
import { query, pool } from '../src/config/db.js';
import { listStorageObjectKeys, storageObjectKey, verifyObject } from '../src/services/storage.service.js';
import { buildStorageReconciliationReport } from '../src/services/storage-reconciliation.service.js';

try {
  const files = await query(`
    SELECT f.id,f.owner_id,f.original_name,f.storage_path,f.mime_type,f.size_bytes,f.status,f.created_at,u.role owner_role,
           (SELECT COUNT(*) FROM student_answers sa WHERE sa.attachment_id=f.id) attachment_references
    FROM files f JOIN users u ON u.id=f.owner_id
    ORDER BY f.id`);
  const missingReadyIds = [];
  for (const file of files) {
    const key = storageObjectKey(file.storage_path);
    if (!key || file.status !== 'ready') continue;
    try {
      if (!(await verifyObject(key))) missingReadyIds.push(file.id);
    } catch (error) {
      if (Number(error?.status) === 404) missingReadyIds.push(file.id);
      else throw error;
    }
  }

  const objectKeys = await listStorageObjectKeys();
  const report = buildStorageReconciliationReport({ files, objectKeys, missingReadyIds });
  console.log(JSON.stringify({ mode: 'dry-run', cleanupPerformed: false, ...report }, null, 2));
} catch (error) {
  console.error(`Storage reconciliation could not complete (${String(error?.code || error?.status || 'verification error')}). No files were changed.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
