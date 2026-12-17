/**
 * Stores a student attachment and switches the answer reference in one MySQL
 * transaction. Existing attachment objects/rows are intentionally retained;
 * pruning detached files requires a separate verified retention process.
 */
export function hasSupportedFileSignature(file) {
  const bytes = file?.buffer;
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) return false;
  const startsWith = signature => bytes.subarray(0, signature.length).equals(signature);
  switch (String(file.mimetype || '').toLowerCase()) {
    case 'application/pdf': return bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'));
    case 'image/png': return startsWith(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/jpeg': return startsWith(Buffer.from([0xff, 0xd8, 0xff]));
    case 'image/webp': return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    case 'application/zip':
    case 'application/x-zip-compressed':
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
      return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && [0x03, 0x05, 0x07].includes(bytes[2]);
    case 'application/msword':
    case 'application/vnd.ms-powerpoint':
      return startsWith(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    case 'text/plain':
    case 'text/markdown':
    case 'text/csv':
      return !bytes.subarray(0, Math.min(bytes.length, 1024)).includes(0);
    default: return false;
  }
}

export async function replaceStudentAnswerAttachment({
  connection,
  ownerId,
  submissionId,
  questionId,
  file,
  objectKey,
  uploadObject,
  verifyObject,
  removeObject
}) {
  let uploadAttempted = false;
  let transactionStarted = false;
  let commitAttempted = false;
  let committed = false;

  try {
    uploadAttempted = true;
    await uploadObject(objectKey, file.buffer, file.mimetype);
    if (!(await verifyObject(objectKey))) {
      throw Object.assign(new Error('The uploaded attachment could not be verified in Supabase.'), { status: 502 });
    }

    await connection.beginTransaction();
    transactionStarted = true;
    const [submissionRows] = await connection.execute(
      `SELECT s.status FROM submissions s
       JOIN assessment_questions aq ON aq.assessment_id=s.assessment_id
       WHERE s.id=? AND s.student_id=? AND aq.question_id=? FOR UPDATE`,
      [submissionId, ownerId, questionId]
    );
    if (!submissionRows[0] || submissionRows[0].status !== 'in_progress') {
      throw Object.assign(new Error('Attachments can only be changed while the submission is editable.'), { status: 409 });
    }

    const [oldRows] = await connection.execute(
      'SELECT attachment_id FROM student_answers WHERE submission_id=? AND question_id=? FOR UPDATE',
      [submissionId, questionId]
    );
    const [inserted] = await connection.execute(
      'INSERT INTO files(owner_id,original_name,storage_path,mime_type,size_bytes) VALUES(?,?,?,?,?)',
      [ownerId, file.originalname, `supabase:${objectKey}`, file.mimetype, file.size]
    );
    await connection.execute(
      `INSERT INTO student_answers(submission_id,question_id,attachment_id)
       VALUES(?,?,?) ON DUPLICATE KEY UPDATE attachment_id=VALUES(attachment_id),saved_at=CURRENT_TIMESTAMP`,
      [submissionId, questionId, inserted.insertId]
    );
    await connection.execute('UPDATE submissions SET last_saved_at=NOW() WHERE id=?', [submissionId]);

    // If COMMIT itself has an ambiguous network failure, retain the uploaded
    // object. An orphan is safer than deleting bytes a committed row may use.
    commitAttempted = true;
    await connection.commit();
    committed = true;

    return {
      fileId: inserted.insertId,
      previousFileId: oldRows[0]?.attachment_id || null
    };
  } catch (error) {
    if (transactionStarted && !committed) {
      try { await connection.rollback(); } catch {}
    }
    if (uploadAttempted && !commitAttempted) {
      try { await removeObject(objectKey); } catch {}
    }
    throw error;
  }
}
