import { TEACHER_PDF_PENDING_TTL_MS } from './teacher-pdf.service.js';

function isExpiredPending(file, now) {
  const createdAt = new Date(file.created_at).getTime();
  return !Number.isFinite(createdAt) || now - createdAt >= TEACHER_PDF_PENDING_TTL_MS;
}

export function buildStorageReconciliationReport({ files = [], objectKeys = [], missingReadyIds = [], now = Date.now() }) {
  const missingIds = new Set(missingReadyIds.map(String));
  const validReferences = new Set();
  const expiredPendingUploads = [];
  const failedUploads = [];
  const unreferencedStudentAttachments = [];
  const readyRecordsWithMissingObjects = [];
  const legacyLocalFiles = [];
  const liveStatuses = new Set(['ready', 'processing', 'generated', 'saved', 'cleanup_pending']);

  for (const file of files) {
    if (file.status === 'deleted') continue;
    const key = String(file.storage_path || '').startsWith('supabase:')
      ? String(file.storage_path).slice('supabase:'.length)
      : null;
    if (liveStatuses.has(file.status) && !key) legacyLocalFiles.push(file.id);
    if (file.status === 'failed') failedUploads.push(file.id);
    if (file.status === 'pending' && isExpiredPending(file, now)) expiredPendingUploads.push(file.id);
    if (liveStatuses.has(file.status) && missingIds.has(String(file.id))) {
      readyRecordsWithMissingObjects.push({ id: file.id, key });
    }
    const pendingValid = file.status === 'pending' && !isExpiredPending(file, now);
    if (key && (liveStatuses.has(file.status) && !missingIds.has(String(file.id)) || pendingValid)) validReferences.add(key);
    if (file.owner_role === 'student' && Number(file.attachment_references || 0) === 0) {
      unreferencedStudentAttachments.push({ id: file.id, key, status: file.status });
    }
  }

  const orphanObjects = [...new Set(objectKeys)].filter(key => !validReferences.has(key));
  return {
    generatedAt: new Date(now).toISOString(),
    summary: {
      databaseFiles: files.length,
      cloudObjects: objectKeys.length,
      readyRecordsWithMissingObjects: readyRecordsWithMissingObjects.length,
      orphanObjects: orphanObjects.length,
      expiredPendingUploads: expiredPendingUploads.length,
      failedUploads: failedUploads.length,
      unreferencedStudentAttachments: unreferencedStudentAttachments.length,
      legacyLocalFiles: legacyLocalFiles.length
    },
    readyRecordsWithMissingObjects,
    orphanObjects,
    expiredPendingUploads,
    failedUploads,
    unreferencedStudentAttachments,
    legacyLocalFiles
  };
}
