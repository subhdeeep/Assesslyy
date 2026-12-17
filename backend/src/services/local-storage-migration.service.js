import crypto from 'node:crypto';
import path from 'node:path';

export const sha256 = buffer => crypto.createHash('sha256').update(buffer).digest('hex');

function isMissingObject(error) {
  return Number(error?.status) === 404 ||
    String(error?.code || '').toLowerCase().includes('notfound') ||
    /object.{0,20}not found|not found.{0,20}object/i.test(String(error?.message || ''));
}

/**
 * Resumable single-file migration. It never removes the local rollback copy.
 * A stable destination is verified by byte length and SHA-256 before MySQL is
 * changed, including when the previous upload response was lost.
 */
export async function migrateLocalFileSafely({
  row,
  localPath,
  readLocal,
  uploadObject,
  downloadObject,
  verifyObject,
  updateRecord
}) {
  const localBytes = await readLocal(localPath);
  const key = `${row.owner_id}/migrated-${row.id}-${path.basename(row.storage_path)}`;

  const verifyDestination = async () => {
    let remoteBytes;
    try { remoteBytes = await downloadObject(key); }
    catch (error) {
      if (isMissingObject(error)) return false;
      throw error;
    }
    if (remoteBytes.length !== localBytes.length || sha256(remoteBytes) !== sha256(localBytes)) {
      throw new Error('Existing destination differs from the local source; destination was not overwritten.');
    }
    if (!(await verifyObject(key))) throw new Error('Destination object could not be verified.');
    return true;
  };

  let verified = await verifyDestination();
  if (!verified) {
    try { await uploadObject(key, localBytes, row.mime_type); }
    catch (uploadError) {
      verified = await verifyDestination();
      if (!verified) throw uploadError;
    }
    if (!verified) verified = await verifyDestination();
  }
  if (!verified) throw new Error('Cloud verification failed; database row was not changed.');

  const result = await updateRecord(`supabase:${key}`, row.id, row.storage_path);
  if (Number(result?.affectedRows || 0) !== 1) {
    throw new Error('Database row changed during migration; local source was retained.');
  }
  return { id: row.id, key, bytes: localBytes.length, status: 'migrated_verified', localRetained: true };
}
