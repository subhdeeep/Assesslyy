function getStorageObjectKey(file) {
  const value = String(file?.storage_path || '');
  return value.startsWith('supabase:') ? value.slice('supabase:'.length) : null;
}

/**
 * Reserves a file row before checking submission references, so a concurrent
 * answer save cannot attach it after the deletion check. Finalized evidence is
 * never removed; cloud bytes are restored if the database delete rolls back.
 */
export async function deleteFileWithSubmissionProtection({
  connection,
  fileId,
  ownerId,
  downloadObject,
  removeObject,
  restoreObject,
  readLocal,
  removeLocal,
  restoreLocal,
}) {
  let transactionStarted = false;
  let bytesRemoved = false;
  let backup = null;
  let file = null;
  let objectKey = null;
  let localPath = null;

  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const [fileRows] = await connection.execute(
      'SELECT id,storage_path,mime_type,status FROM files WHERE id=? AND owner_id=? FOR UPDATE',
      [fileId, ownerId],
    );
    file = fileRows[0];
    if (!file) throw Object.assign(new Error('File not found'), { status: 404 });
    if (file.status === 'pending')
      throw Object.assign(new Error('The upload is still pending.'), { status: 409 });

    const [reserved] = await connection.execute(
      "UPDATE files SET status='failed' WHERE id=? AND owner_id=? AND status='ready'",
      [fileId, ownerId],
    );
    if (Number(reserved?.affectedRows || 0) !== 1)
      throw Object.assign(new Error('The file is not ready for deletion.'), { status: 409 });

    const [references] = await connection.execute(
      `
      SELECT s.id,s.status FROM student_answers sa
      JOIN submissions s ON s.id=sa.submission_id
      WHERE sa.attachment_id=? FOR UPDATE
    `,
      [fileId],
    );
    if (references.some((reference) => reference.status !== 'in_progress')) {
      throw Object.assign(
        new Error('This attachment belongs to a finalized submission and cannot be deleted.'),
        { status: 409 },
      );
    }

    objectKey = getStorageObjectKey(file);
    if (objectKey) {
      backup = await downloadObject(objectKey);
      bytesRemoved = true;
      await removeObject(objectKey);
    } else {
      localPath = file.storage_path;
      backup = await readLocal(localPath);
      bytesRemoved = true;
      await removeLocal(localPath);
    }

    await connection.execute('DELETE FROM files WHERE id=? AND owner_id=?', [fileId, ownerId]);
    await connection.commit();
    transactionStarted = false;
    return { ok: true };
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch {}
      transactionStarted = false;
    }
    if (bytesRemoved && backup != null && file) {
      let rowMayRemain = true;
      try {
        const [rows] = await connection.execute('SELECT id FROM files WHERE id=? AND owner_id=? LIMIT 1', [
          fileId,
          ownerId,
        ]);
        rowMayRemain = rows.length > 0;
      } catch {}
      if (rowMayRemain) {
        try {
          if (objectKey) await restoreObject(objectKey, backup, file.mime_type);
          else await restoreLocal(localPath, backup);
        } catch {}
      }
    }
    throw error;
  }
}
