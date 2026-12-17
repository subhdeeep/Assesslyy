import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { storageObjectKey } from './storage.service.js';
import { sanitizeGeminiError } from './gemini-reliability.service.js';

const TEACHER_PDF_AUTO_CLEANUP_SECONDS = 7 * 24 * 60 * 60;

function resultRows(result) {
  return Array.isArray(result?.[0]) ? result[0] : result;
}

function affectedRows(result) {
  const header = Array.isArray(result) ? result[0] : result;
  return Number(header?.affectedRows || 0);
}

export async function claimGenerationJob(execute, jobId, claimToken) {
  const result = await execute(
    `UPDATE ai_generation_jobs SET status='processing',claim_token=?,updated_at=NOW()
      WHERE id=? AND status='queued'`,
    [claimToken, jobId]
  );
  return affectedRows(result) === 1;
}

export async function completeClaimedGenerationJob(execute, jobId, claimToken, questions, model) {
  const result = await execute(
    `UPDATE ai_generation_jobs SET status='completed',result_json=?,model=?,error_message=NULL,error_status=NULL,claim_token=NULL,updated_at=NOW()
      WHERE id=? AND status='processing' AND claim_token=?`,
    [JSON.stringify(questions), model || null, jobId, claimToken]
  );
  return affectedRows(result) === 1;
}

export async function failClaimedGenerationJob(execute, jobId, claimToken, error, model = null) {
  const safeError = sanitizeGeminiError(error, 'generation');
  const attemptedModel = model || safeError?.geminiDiagnostic?.model || error?.geminiDiagnostic?.model || null;
  const result = await execute(
    `UPDATE ai_generation_jobs SET status='failed',model=COALESCE(?,model),error_message=?,error_status=?,claim_token=NULL,updated_at=NOW()
      WHERE id=? AND status='processing' AND claim_token=?`,
    [attemptedModel, String(safeError.message).slice(0, 1000), Number(safeError.status) || 502, jobId, claimToken]
  );
  return affectedRows(result) === 1;
}

/** Atomically cancel queued/processing work and fence any worker holding a claim. */
export async function cancelClaimedGenerationJob(execute, jobId, teacherId) {
  const rows = resultRows(await execute(
    'SELECT status FROM ai_generation_jobs WHERE id=? AND user_id=? LIMIT 1',
    [jobId, teacherId]
  ));
  const existing = rows?.[0];
  if (!existing) return { cancelled: false, reason: 'not_found', previousStatus: null };
  if (!['queued', 'processing'].includes(existing.status)) {
    return { cancelled: false, reason: 'not_active', previousStatus: existing.status };
  }

  const result = await execute(
    `UPDATE ai_generation_jobs
      SET status='cancelled',error_message='Generation cancelled by teacher.',error_status=409,claim_token=NULL,updated_at=NOW()
      WHERE id=? AND user_id=? AND status IN ('queued','processing')`,
    [jobId, teacherId]
  );
  if (affectedRows(result) !== 1) {
    return { cancelled: false, reason: 'state_changed', previousStatus: existing.status };
  }
  return { cancelled: true, reason: null, previousStatus: existing.status };
}

export async function heartbeatGenerationJob(execute, jobId, claimToken) {
  const result = await execute(
    `UPDATE ai_generation_jobs SET updated_at=NOW()
      WHERE id=? AND status='processing' AND claim_token=?`,
    [jobId, claimToken]
  );
  return affectedRows(result) === 1;
}

/** Insert once or return the matching job for a client retry after a lost response. */
export async function ensureGenerationJob(execute, { jobId, userId, sourceFileId, sourceFileName, request }) {
  await execute(
    `INSERT INTO ai_generation_jobs(id,user_id,source_file_id,source_file_name,status,request_json)
     VALUES(?,?,?,?, 'queued',?) ON DUPLICATE KEY UPDATE id=VALUES(id)`,
    [jobId, userId, sourceFileId, sourceFileName, JSON.stringify(request)]
  );
  const rows = resultRows(await execute(
    'SELECT id,user_id,source_file_id,request_json,status FROM ai_generation_jobs WHERE id=? LIMIT 1',
    [jobId]
  ));
  const existing = rows?.[0];
  if (!existing || Number(existing.user_id) !== Number(userId) ||
      Number(existing.source_file_id) !== Number(sourceFileId)) return null;
  let savedRequest = existing.request_json;
  if (typeof savedRequest === 'string') {
    try { savedRequest = JSON.parse(savedRequest); } catch { return null; }
  }
  return JSON.stringify(savedRequest) === JSON.stringify(request) ? existing : null;
}

export async function markTeacherPdfProcessing(execute, sourceFileId, userId) {
  if (!sourceFileId) return;
  await execute(`UPDATE files SET status='processing',cleanup_after=NULL
    WHERE id=? AND owner_id=? AND mime_type='application/pdf'
      AND status IN ('ready','processing','generated','saved')`, [sourceFileId, userId]);
}

export async function settleTeacherPdfAfterGeneration(execute, sourceFileId, userId) {
  if (!sourceFileId) return;
  const rows = resultRows(await execute(`SELECT status FROM ai_generation_jobs
    WHERE source_file_id=? AND user_id=? ORDER BY created_at DESC,updated_at DESC LIMIT 1`, [sourceFileId, userId]));
  const latestStatus = rows?.[0]?.status;
  const status = latestStatus === 'completed' ? 'generated' : 'ready';
  const cleanupSeconds = latestStatus === 'completed' ? TEACHER_PDF_AUTO_CLEANUP_SECONDS : null;
  await execute(`UPDATE files f SET f.status=IF(EXISTS(
      SELECT 1 FROM ai_generation_jobs active_job WHERE active_job.source_file_id=f.id
        AND active_job.status IN ('queued','processing')
    ),'processing',?),
    f.cleanup_after=IF(EXISTS(
      SELECT 1 FROM ai_generation_jobs active_job WHERE active_job.source_file_id=f.id
        AND active_job.status IN ('queued','processing')
    ),NULL,IF(? IS NULL,NULL,DATE_ADD(NOW(), INTERVAL ? SECOND)))
    WHERE f.id=? AND f.owner_id=? AND f.mime_type='application/pdf'
      AND f.status IN ('ready','processing','generated','saved')`,
  [status, cleanupSeconds, cleanupSeconds, sourceFileId, userId]);
}

export async function withTemporaryPdfFromStorage({ storagePath, originalName, downloadObject, generate, signal, fileSystem = fs, tempRoot = os.tmpdir() }) {
  const throwIfAborted = () => {
    if (signal?.aborted) throw Object.assign(new Error('Generation was cancelled by the teacher.'), { status: 409, code: 'AI_GENERATION_CANCELLED' });
  };
  throwIfAborted();
  const objectKey = storageObjectKey(storagePath);
  if (!objectKey) {
    const result = await generate(storagePath, signal);
    throwIfAborted();
    return result;
  }

  const tempDir = await fileSystem.mkdtemp(path.join(tempRoot, 'assessly-gemini-'));
  const filePath = path.join(tempDir, path.basename(String(originalName || 'source.pdf')));
  try {
    let content;
    try { content = await downloadObject(objectKey); }
    catch (error) {
      const status = Number(error?.status || error?.statusCode || error?.statusCodeValue);
      const missing = status === 404 || /not found|object.*missing|no such key/i.test(String(error?.message || ''));
      throw Object.assign(new Error('Source PDF download failed.', { cause: error }), {
        status: missing ? 404 : 503,
        code: missing ? 'GEMINI_SOURCE_PDF_UNAVAILABLE' : 'GEMINI_SOURCE_PDF_RETRIEVAL_FAILED'
      });
    }
    throwIfAborted();
    const pdfBytes = Buffer.isBuffer(content) ? content : Buffer.from(content || []);
    const hasPdfSignature = pdfBytes.subarray(0, Math.min(pdfBytes.length, 1024)).includes(Buffer.from('%PDF-'));
    if (pdfBytes.length === 0 || !hasPdfSignature) {
      throw Object.assign(new Error('The selected storage object is empty or is not a valid PDF.'), { status: 422, code: 'GEMINI_SOURCE_PDF_INVALID' });
    }
    await fileSystem.writeFile(filePath, pdfBytes, { flag: 'wx' });
    throwIfAborted();
    const result = await generate(filePath, signal);
    throwIfAborted();
    return result;
  } finally {
    try { await fileSystem.rm(tempDir, { recursive: true, force: true }); }
    catch (error) { console.warn(`[AI] temporary PDF cleanup failed (${error?.code || 'filesystem error'}).`); }
  }
}
