import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { query, pool } from '../src/config/db.js';
import { downloadObject, storageObjectKey, uploadObject, verifyObject } from '../src/services/storage.service.js';
import { migrateLocalFileSafely } from '../src/services/local-storage-migration.service.js';
const storageRoot = path.resolve('storage');

try {
  const rows = await query("SELECT id,owner_id,original_name,storage_path,mime_type FROM files WHERE status<>'failed' ORDER BY id");
  const report = [];
  for (const row of rows) {
    if (storageObjectKey(row.storage_path)) { report.push({ id: row.id, status: 'already_supabase' }); continue; }
    const localPath = path.resolve(row.storage_path);
    const relativePath = path.relative(storageRoot, localPath);
    if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
      throw new Error(`File id ${row.id} is outside backend/storage; inspect its path and migrate it manually.`);
    }
    const migrated = await migrateLocalFileSafely({
      row,
      localPath,
      readLocal: fs.readFile,
      uploadObject,
      downloadObject,
      verifyObject,
      updateRecord: (newPath, id, oldPath) => query('UPDATE files SET storage_path=? WHERE id=? AND storage_path=?', [newPath, id, oldPath])
    });
    report.push(migrated);
  }
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(`Migration stopped safely (${String(error?.code || error?.status || 'verification error')}). Local files were not deleted.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
