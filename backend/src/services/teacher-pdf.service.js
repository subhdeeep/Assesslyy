// Supabase signed upload tokens are valid for two hours. A single pending row
// per teacher prevents concurrent signed uploads without imposing a lifetime
// file-count limit.
export const TEACHER_PDF_PENDING_TTL_MS = 2 * 60 * 60 * 1000;
export const TEACHER_PDF_AVAILABLE_STATUSES = new Set(['ready', 'processing', 'generated', 'saved']);

export function isTeacherPdfRecord(file) {
  return file?.mime_type === 'application/pdf' && String(file.original_name || '').toLowerCase().endsWith('.pdf');
}

export function isPendingTeacherPdfExpired(file, now = Date.now()) {
  const created = new Date(file?.created_at).getTime();
  return !Number.isFinite(created) || now - created >= TEACHER_PDF_PENDING_TTL_MS;
}

function storageObjectKey(storagePath) {
  return String(storagePath || '').startsWith('supabase:')
    ? String(storagePath).slice('supabase:'.length)
    : null;
}

function isVerifiedPdf(inspection, expectedSize) {
  return inspection?.prefix?.subarray(0, Math.min(inspection.prefix.length, 1024))
    ?.includes(Buffer.from('%PDF-')) === true &&
    Number(inspection.sizeBytes) === Number(expectedSize) &&
    Number(inspection.sizeBytes) <= 15 * 1024 * 1024;
}

/**
 * Completes a signed PDF upload idempotently. State transitions are conditional
 * in the caller so cancellation and completion cannot both own the object.
 */
export async function completeTeacherPdfUpload({
  file,
  now = Date.now(),
  inspectObject,
  markReady,
  markFailed,
  markDeleted,
  getCurrent,
  removeObject
}) {
  const verifyReady = async current => {
    const key = storageObjectKey(current.storage_path);
    if (!key) throw Object.assign(new Error('The stored PDF is unavailable.'), { status: 409 });
    const inspection = await inspectObject(key);
    if (!isVerifiedPdf(inspection, current.size_bytes)) {
      throw Object.assign(new Error('The stored PDF could not be verified.'), { status: 409 });
    }
    return { ...current, status: 'ready', storageVerified: true };
  };

  if (!file) throw Object.assign(new Error('PDF upload not found.'), { status: 404 });
  if (file.status === 'ready') return verifyReady(file);
  if (file.status !== 'pending') throw Object.assign(new Error('This PDF upload is no longer pending.'), { status: 409 });
  if (isPendingTeacherPdfExpired(file, now)) {
    await markFailed(file.id);
    throw Object.assign(new Error('The upload expired. Select the PDF again to retry.'), { status: 410 });
  }

  const key = storageObjectKey(file.storage_path);
  if (!key) throw Object.assign(new Error('The pending PDF is not stored in Supabase.'), { status: 409 });
  let inspection;
  try { inspection = await inspectObject(key); }
  catch (error) {
    if (Number(error?.status) === 404) {
      throw Object.assign(new Error('The PDF was not received by Supabase.'), { status: 404 });
    }
    throw error;
  }

  if (!isVerifiedPdf(inspection, file.size_bytes)) {
    const failed = await markFailed(file.id);
    const transitioned = failed === true || Number(failed?.affectedRows) > 0;
    if (transitioned) {
      await removeObject(key);
      await markDeleted?.(file.id);
    }
    throw Object.assign(new Error('The uploaded file is not a valid PDF or does not meet the file size limit.'), { status: 415 });
  }

  const updated = await markReady(file.id);
  if (updated === true || Number(updated?.affectedRows) > 0) {
    return { ...file, status: 'ready', storageVerified: true };
  }

  // A competing completion may have committed after the initial read. Return
  // the already completed record only after verifying its object again.
  const current = await getCurrent(file.id);
  if (current?.status === 'ready') return verifyReady(current);
  throw Object.assign(new Error('The PDF upload was cancelled or expired.'), { status: 409 });
}

export async function getTeacherPdfAvailability(records, { verifyObject, verifyLocalFile, now = Date.now() }) {
  const candidates = (records || []).filter(isTeacherPdfRecord);
  const readyChecks = candidates.filter(file => TEACHER_PDF_AVAILABLE_STATUSES.has(file.status)).map(async file => {
    const objectKey = String(file.storage_path || '').startsWith('supabase:')
      ? String(file.storage_path).slice('supabase:'.length)
      : null;
    try {
      const exists = objectKey ? await verifyObject(objectKey) : await verifyLocalFile(file.storage_path);
      return exists ? { ...file, storageVerified: true } : null;
    } catch (error) {
      if (Number(error?.status) === 404 || error?.code === 'ENOENT') return null;
      throw error;
    }
  });
  const readyResults = await Promise.all(readyChecks);
  const ready = readyResults.filter(Boolean);
  const pending = candidates.filter(file => file.status === 'pending' && !isPendingTeacherPdfExpired(file, now));
  return { ready, pending, readyCount: ready.length, activeUploadCount: pending.length };
}

export async function cancelPendingTeacherPdf({ file, verifyObject, removeObject, markFailed, markDeleted }) {
  if (!file || file.status !== 'pending') return false;
  // Claim cancellation in MySQL before removing the object. Completion is
  // conditional on status='pending', so whichever transition wins owns the
  // object and a late cancel can never remove a ready PDF.
  const transition = await markFailed(file.id);
  if (transition === false || (transition && typeof transition === 'object' &&
      'affectedRows' in transition && Number(transition.affectedRows) === 0)) return false;

  const objectKey = String(file.storage_path || '').startsWith('supabase:')
    ? String(file.storage_path).slice('supabase:'.length)
    : null;
  if (objectKey) {
    let exists = false;
    try { exists = await verifyObject(objectKey); }
    catch (error) {
      if (Number(error?.status) !== 404) throw error;
    }
    if (exists) await removeObject(objectKey);
  }
  await markDeleted?.(file.id);
  return true;
}

export async function deleteStoredFileSafely({ file, downloadObject, removeObject, deleteRecord, restoreObject }) {
  const objectKey = String(file?.storage_path || '').startsWith('supabase:')
    ? String(file.storage_path).slice('supabase:'.length)
    : null;
  const backup = objectKey ? await downloadObject(objectKey) : null;
  if (objectKey) await removeObject(objectKey);
  try {
    await deleteRecord(file.id);
  } catch (error) {
    if (objectKey && backup) {
      try { await restoreObject(objectKey, backup, file.mime_type); } catch {}
    }
    throw error;
  }
}
