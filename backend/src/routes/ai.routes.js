import express from 'express';
import crypto from 'node:crypto';
import { auth, requireRole } from '../middleware/auth.js';
import { query, pool } from '../config/db.js';
import { generateQuestionsFromPdf, testConnection, isGeminiConfigured, getConfiguredModels, sanitizeGeminiError } from '../services/ai.service.js';
import { logGeminiDiagnostic } from '../services/gemini-reliability.service.js';
import { snapshotQuestion, ALL_QUESTION_TYPES } from '../services/assessment.service.js';
import { AI_GENERATION_TYPES, normalizeAiQuestionForStorage, requireSingleSourceFileId } from '../services/ai-question-validation.service.js';
import { cleanupExpiredTransientGenerationJobs, deleteTeacherGenerationJob, isExpiredTransientGenerationJob } from '../services/ai-generation-retention.service.js';
import { downloadObject, storageObjectKey, verifyObject } from '../services/storage.service.js';
import { cancelClaimedGenerationJob, claimGenerationJob, completeClaimedGenerationJob, ensureGenerationJob, failClaimedGenerationJob, heartbeatGenerationJob, markTeacherPdfProcessing, settleTeacherPdfAfterGeneration, withTemporaryPdfFromStorage } from '../services/ai-generation-job.service.js';

import { toUtcMysql, assertChronological } from '../utils/datetime.js';
const router = express.Router();
router.use(auth, requireRole('teacher'));

router.get('/health', async (req, res, next) => {
  try {
    res.json({ configured: isGeminiConfigured(), model: process.env.GEMINI_MODEL || 'gemini-3.8-flash', models: getConfiguredModels() });
  } catch (e) { next(e); }
});

router.post('/test-connection', async (req, res, next) => {
  try {
    const result = await testConnection();
    res.json(result);
  } catch (e) { next(e); }
});


router.get('/history', async (req, res, next) => {
  try {
    const rows = await query(`
      SELECT j.id,j.source_file_id,j.source_file_name,j.status,j.request_json,j.result_json,j.model,j.error_message,j.created_at,j.updated_at,
             f.size_bytes source_file_size
      FROM ai_generation_jobs j
      LEFT JOIN files f ON f.id=j.source_file_id AND f.owner_id=j.user_id AND f.status<>'deleted'
      WHERE j.user_id=?
      ORDER BY j.created_at DESC
      LIMIT 50
    `, [req.user.id]);
    res.json({ history: rows.map(row => {
      const request = parseStoredJson(row.request_json, {});
      const questions = parseStoredJson(row.result_json, []);
      return {
        id: row.id,
        sourceFileId: row.source_file_id,
        sourceFileName: row.source_file_name || 'Source PDF no longer available',
        sourceFileSize: Number(row.source_file_size || 0),
        status: row.status,
        request,
        model: row.model,
        errorMessage: row.error_message,
        questionCount: Array.isArray(questions) ? questions.length : 0,
        questions: row.status === 'completed' && Array.isArray(questions) ? questions : [],
        createdAt: row.created_at,
        updatedAt: row.updated_at
      };
    }) });
  } catch (e) { next(e); }
});


router.delete('/history', async (req, res, next) => {
  try {
    // Read every job (not just the latest 50 shown on the page) before clearing.
    const jobs = await query(
      'SELECT id,status FROM ai_generation_jobs WHERE user_id=? ORDER BY created_at DESC',
      [req.user.id]
    );

    // Do not remove a queued or active generation while its worker may still be running.
    if (jobs.some((job) => ['queued', 'processing'].includes(job.status))) {
      return res.status(409).json({
        message: 'A question generation is still queued or processing. Cancel it or wait for it to finish before clearing history.'
      });
    }

    // Reuse the existing per-job deletion service so its ownership and deletion
    // safeguards stay consistent with deleting one question set at a time.
    let deletedCount = 0;
    for (const job of jobs) {
      const deleted = await deleteTeacherGenerationJob(query, String(job.id), req.user.id);
      if (deleted) deletedCount += 1;
    }

    return res.json({ ok: true, deletedCount });
  } catch (error) {
    next(error);
  }
});

router.delete('/history/:jobId', async (req, res, next) => {
  try {
    const deleted = await deleteTeacherGenerationJob(query, String(req.params.jobId || ''), req.user.id);
    if (!deleted) return res.status(404).json({ message: 'Question generation job not found.' });
    return res.json({ ok: true });
  } catch (e) { next(e); }
});

const activeGenerationJobs = new Map();
const pendingGenerationJobs = new Set();
const MAX_CONCURRENT_GENERATION_JOBS = 2;
let queueDrainScheduled = false;
const GENERATION_JOB_STALE_MINUTES = 45;

function makeGenerationJobId() { return crypto.randomUUID(); }

function scheduleGenerationQueueDrain() {
  if (queueDrainScheduled) return;
  queueDrainScheduled = true;
  setImmediate(() => {
    queueDrainScheduled = false;
    while (activeGenerationJobs.size < MAX_CONCURRENT_GENERATION_JOBS && pendingGenerationJobs.size > 0) {
      const jobId = pendingGenerationJobs.values().next().value;
      pendingGenerationJobs.delete(jobId);
      void processGenerationJob(jobId).finally(scheduleGenerationQueueDrain);
    }
  });
}

function enqueueGenerationJob(jobId) {
  pendingGenerationJobs.add(jobId);
  scheduleGenerationQueueDrain();
}

function parseStoredJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

async function processGenerationJob(jobId) {
  if (activeGenerationJobs.has(jobId)) return;
  const controller = new AbortController();
  const activeJob = { controller, stage: 'claim_job' };
  activeGenerationJobs.set(jobId, activeJob);
  const claimToken = crypto.randomUUID();
  let heartbeat = null;
  let processingStage = 'claim_job';
  try {
    if (!(await claimGenerationJob(query, jobId, claimToken))) return;
    if (controller.signal.aborted) throw Object.assign(new Error('Generation was cancelled by the teacher.'), { status: 409, code: 'AI_GENERATION_CANCELLED' });
    processingStage = 'load_source_pdf';
    heartbeat = setInterval(() => {
      void heartbeatGenerationJob(query, jobId, claimToken).catch(error => {
        console.warn(`[AI] generation heartbeat failed (${String(error?.code || 'database error')}).`);
      });
    }, 60_000);
    heartbeat.unref?.();

    const job = (await query(
      "SELECT id,user_id,source_file_id,request_json FROM ai_generation_jobs WHERE id=? AND status='processing' AND claim_token=? LIMIT 1",
      [jobId, claimToken]
    ))[0];
    if (!job) return;

    const file = (await query(
      "SELECT id,original_name,storage_path,mime_type,size_bytes FROM files WHERE id=? AND owner_id=? AND status IN ('ready','processing','generated','saved') LIMIT 1",
      [job.source_file_id, job.user_id]
    ))[0];
    if (!file || file.mime_type !== 'application/pdf' || !String(file.original_name).toLowerCase().endsWith('.pdf')) {
      throw Object.assign(new Error('The source PDF is no longer available.'), { status: 404, code: 'GEMINI_SOURCE_PDF_UNAVAILABLE' });
    }
    await markTeacherPdfProcessing(query, file.id, job.user_id);
    if (controller.signal.aborted) throw Object.assign(new Error('Generation was cancelled by the teacher.'), { status: 409, code: 'AI_GENERATION_CANCELLED' });

    const payload = parseStoredJson(job.request_json, {});
    processingStage = 'retrieve_source_pdf';
    const result = await withTemporaryPdfFromStorage({
      storagePath: file.storage_path,
      originalName: file.original_name,
      downloadObject: objectKey => downloadObject(objectKey, { includeCause: true }),
      signal: controller.signal,
      generate: (filePath, signal) => {
        if (signal?.aborted) throw Object.assign(new Error('Generation was cancelled by the teacher.'), { status: 409, code: 'AI_GENERATION_CANCELLED' });
        processingStage = 'gemini_processing';
        activeJob.stage = processingStage;
        return generateQuestionsFromPdf({
          filePath,
          signal,
          originalName: file.original_name,
          paperTitle: payload.paperTitle || '',
          topic: payload.topic || '',
          module: payload.module || '',
          number: payload.number || 10,
          questionType: payload.questionType || 'mixed'
        });
      }
    });
    if (controller.signal.aborted) throw Object.assign(new Error('Generation was cancelled by the teacher.'), { status: 409, code: 'AI_GENERATION_CANCELLED' });
    if (!Array.isArray(result.questions) || result.questions.length === 0) {
      throw new Error('Gemini returned no usable questions. Please try again.');
    }

    processingStage = 'persist_result';
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const saved = await completeClaimedGenerationJob(conn.execute.bind(conn), jobId, claimToken, result.questions, result.model);
      if (!saved) { await conn.rollback(); return; }
      await settleTeacherPdfAfterGeneration(conn.execute.bind(conn), file.id, job.user_id);
      await conn.commit();
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
  } catch (error) {
    if (error?.code === 'AI_GENERATION_CANCELLED' || controller.signal.aborted) {
      // Cancellation fences late results by clearing the job claim in MySQL.
      return;
    }
    const safeError = sanitizeGeminiError(error, 'generation');
    logGeminiDiagnostic(error, {
      event: 'generation_job_failed',
      jobId,
      stage: error?.geminiDiagnostic?.stage || processingStage,
      model: error?.geminiDiagnostic?.model,
      retryAttempt: error?.geminiDiagnostic?.retryAttempt,
      fallbackAttempted: error?.geminiDiagnostic?.fallbackAttempted,
      modelAttempts: error?.geminiDiagnostic?.modelAttempts
    });
    try {
      await failClaimedGenerationJob(query, jobId, claimToken, safeError, error?.geminiDiagnostic?.model || null);
      const sourceFileId = (await query('SELECT source_file_id,user_id FROM ai_generation_jobs WHERE id=? LIMIT 1', [jobId]))[0];
      if (sourceFileId) await settleTeacherPdfAfterGeneration(query, sourceFileId.source_file_id, sourceFileId.user_id);
    } catch (saveError) {
      console.error(`[AI] could not persist generation failure for ${jobId} (${String(saveError?.code || 'database error')}).`);
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    activeGenerationJobs.delete(jobId);
  }
}

export async function resumePendingGenerationJobs() {
  await query(
    `UPDATE ai_generation_jobs SET status='queued',claim_token=NULL,updated_at=NOW()
     WHERE status='processing' AND updated_at < DATE_SUB(NOW(), INTERVAL ${GENERATION_JOB_STALE_MINUTES} MINUTE)`
  );
  // Keep every history row. Mark old uncompleted work as failed rather than
  // deleting database records; teachers can explicitly remove history items.
  await cleanupExpiredTransientGenerationJobs(query);
  const queued = await query("SELECT id FROM ai_generation_jobs WHERE status='queued' ORDER BY created_at ASC LIMIT 1000");
  for (const job of queued) enqueueGenerationJob(job.id);
  return queued.length;
}

router.post('/generate-questions', async (req, res, next) => {
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    const body = req.body || {};
    const requested = Math.max(1, Math.min(30, Number(body.number) || 10));
    const fileId = requireSingleSourceFileId(body.sourceFileIds);
    const questionType = String(body.questionType || 'mixed').trim();
    if (!AI_GENERATION_TYPES.has(questionType)) return res.status(400).json({ message: 'Choose a supported question type.' });

    // Verify the private cloud object before opening the short MySQL transaction.
    const [preflightRows] = await connection.execute(
      "SELECT id,original_name,storage_path,mime_type,status,cleanup_after FROM files WHERE owner_id=? AND id=? AND status IN ('ready','processing','generated','saved','cleanup_pending') LIMIT 1",
      [req.user.id, fileId]
    );
    const preflightFile = preflightRows[0];
    if (!preflightFile) return res.status(404).json({ message: 'Selected PDF was not found.' });
    if (preflightFile.mime_type !== 'application/pdf' || !String(preflightFile.original_name).toLowerCase().endsWith('.pdf')) {
      return res.status(400).json({ message: 'Only PDF files can be used for AI question generation.' });
    }
    if (preflightFile.status === 'cleanup_pending') {
      const cleanupTime = new Date(preflightFile.cleanup_after).getTime();
      if (!Number.isFinite(cleanupTime) || cleanupTime <= Date.now()) {
        return res.status(409).json({ message: 'This PDF is already due for cleanup. Upload it again to continue.' });
      }
    }
    const preflightKey = storageObjectKey(preflightFile.storage_path);
    if (preflightKey && !(await verifyObject(preflightKey))) {
      return res.status(404).json({ message: 'The selected PDF is no longer available in storage.' });
    }

    await connection.beginTransaction();
    transactionStarted = true;
    const [fileRows] = await connection.execute(
      "SELECT id,original_name,storage_path,mime_type,size_bytes,status,cleanup_after FROM files WHERE owner_id=? AND id=? AND status IN ('ready','processing','generated','saved','cleanup_pending') LIMIT 1 FOR UPDATE",
      [req.user.id, fileId]
    );
    const file = fileRows[0];
    if (!file) {
      await connection.rollback();
      transactionStarted = false;
      return res.status(404).json({ message: 'Selected PDF was not found.' });
    }
    if (file.mime_type !== 'application/pdf' || !String(file.original_name).toLowerCase().endsWith('.pdf')) {
      await connection.rollback();
      transactionStarted = false;
      return res.status(400).json({ message: 'Only PDF files can be used for AI question generation.' });
    }
    if (file.status === 'cleanup_pending') {
      const cleanupTime = new Date(file.cleanup_after).getTime();
      if (!Number.isFinite(cleanupTime) || cleanupTime <= Date.now()) {
        await connection.rollback();
        transactionStarted = false;
        return res.status(409).json({ message: 'This PDF is already due for cleanup. Upload it again to continue.' });
      }
      await connection.execute("UPDATE files SET status='ready',cleanup_after=NULL WHERE id=? AND owner_id=? AND status='cleanup_pending'", [file.id, req.user.id]);
      file.status = 'ready';
    }
    const requestedJobId = String(body.idempotencyKey || '').trim();
    if (requestedJobId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedJobId)) {
      await connection.rollback();
      transactionStarted = false;
      return res.status(400).json({ message: 'The generation request key is invalid.' });
    }
    const jobId = requestedJobId || makeGenerationJobId();
    const payload = {
      paperTitle: String(body.paperTitle || body.title || '').trim().slice(0, 190),
      topic: String(body.topic || '').trim().slice(0, 190),
      module: String(body.module || '').trim().slice(0, 190),
      number: requested,
      questionType
    };
    const existing = await ensureGenerationJob(connection.execute.bind(connection), {
      jobId,
      userId: req.user.id,
      sourceFileId: file.id,
      sourceFileName: file.original_name,
      request: payload
    });
    if (!existing) {
      await connection.rollback();
      transactionStarted = false;
      return res.status(409).json({ message: 'This generation request key is already in use for different input.' });
    }
    if (existing.status === 'queued' || existing.status === 'processing') {
      await connection.execute("UPDATE files SET status='processing',cleanup_after=NULL WHERE id=? AND owner_id=? AND status IN ('ready','processing','generated','saved')", [file.id, req.user.id]);
    } else if (existing.status === 'completed' && file.status === 'ready') {
      await connection.execute("UPDATE files SET status='generated',cleanup_after=DATE_ADD(NOW(), INTERVAL 7 DAY) WHERE id=? AND owner_id=? AND status='ready'", [file.id, req.user.id]);
    }
    await connection.commit();
    transactionStarted = false;
    if (existing.status === 'queued') enqueueGenerationJob(jobId);
    return res.status(202).json({ jobId, status: existing.status, models: getConfiguredModels() });
  } catch (e) {
    if (transactionStarted) try { await connection.rollback(); } catch {}
    next(e);
  } finally { connection.release(); }
});

router.post('/generate-questions/:jobId/cancel', async (req, res, next) => {
  try {
    const jobId = String(req.params.jobId || '');
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) {
      return res.status(400).json({ message: 'The generation job ID is invalid.' });
    }

    const cancellation = await cancelClaimedGenerationJob(query, jobId, req.user.id);
    if (cancellation.cancelled) {
      pendingGenerationJobs.delete(jobId);
      activeGenerationJobs.get(jobId)?.controller.abort();
      const job = (await query('SELECT source_file_id,user_id FROM ai_generation_jobs WHERE id=? AND user_id=? LIMIT 1', [jobId, req.user.id]))[0];
      if (job?.source_file_id) await settleTeacherPdfAfterGeneration(query, job.source_file_id, job.user_id);
      const providerOperationMayContinue = cancellation.previousStatus === 'processing';
      return res.json({
        status: 'cancelled',
        cancelled: true,
        providerOperationMayContinue,
        message: providerOperationMayContinue
          ? 'Generation was stopped in Assessly. Any late Gemini response will be discarded.'
          : 'Queued generation cancelled.'
      });
    }

    const current = (await query('SELECT status FROM ai_generation_jobs WHERE id=? AND user_id=? LIMIT 1', [jobId, req.user.id]))[0];
    if (!current) return res.status(404).json({ message: 'Question generation job not found.' });
    if (current.status === 'cancelled') return res.json({ status: 'cancelled', cancelled: true, alreadyCancelled: true });
    return res.status(409).json({ status: current.status, message: `This generation is already ${current.status} and cannot be cancelled.` });
  } catch (error) {
    next(error);
  }
});

router.get('/generate-questions/:jobId', async (req, res, next) => {
  try {
    const jobId = String(req.params.jobId || '');
    const job = (await query(
      `SELECT j.*,COALESCE(j.source_file_name,f.original_name) source_file_display_name,f.size_bytes source_file_size
       FROM ai_generation_jobs j
       LEFT JOIN files f ON f.id=j.source_file_id AND f.owner_id=j.user_id
       WHERE j.id=? AND j.user_id=? LIMIT 1`,
      [jobId, req.user.id]
    ))[0];
    if (!job) return res.status(404).json({ message: 'Question generation job not found.' });

    if (isExpiredTransientGenerationJob(job.status, job.created_at)) {
      return res.status(410).json({ message: 'Question generation job expired. Please generate the questions again.' });
    }

    if (job.status === 'processing' && new Date(job.updated_at).getTime() < Date.now() - GENERATION_JOB_STALE_MINUTES * 60 * 1000) {
      const reset = await query(
        `UPDATE ai_generation_jobs SET status='queued',claim_token=NULL,updated_at=NOW()
         WHERE id=? AND status='processing' AND updated_at < DATE_SUB(NOW(), INTERVAL ${GENERATION_JOB_STALE_MINUTES} MINUTE)`,
        [jobId]
      );
      // Another worker may have refreshed its heartbeat after the SELECT.
      if (reset.affectedRows) job.status = 'queued';
    }
    if (job.status === 'queued') {
      enqueueGenerationJob(jobId);
      return res.json({ status: 'queued' });
    }
    if (job.status === 'processing') return res.json({ status: 'processing' });
    if (job.status === 'failed') {
      return res.status(Number(job.error_status) || 502).json({ status: 'failed', jobId: job.id, message: job.error_message || 'Gemini generation failed.' });
    }
    if (job.status === 'cancelled') {
      return res.json({ status: 'cancelled', jobId: job.id, message: job.error_message || 'Generation cancelled.' });
    }
    if (job.status === 'completed') {
      const questions = parseStoredJson(job.result_json, []);
      if (!Array.isArray(questions) || questions.length === 0) {
        return res.status(502).json({ status: 'failed', message: 'Gemini completed the request but returned no usable questions.' });
      }
      return res.json({
        status: 'completed',
        questions,
        model: job.model || process.env.GEMINI_MODEL || 'configured-gemini-model',
        sourceFile: { id: job.source_file_id, name: job.source_file_display_name || 'Source PDF', size: Number(job.source_file_size || 0) }
      });
    }
    return res.status(502).json({ status: 'failed', message: 'Question generation ended unexpectedly.' });
  } catch (e) { next(e); }
});

router.post('/create-assessment', async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const { title, classId, totalMarks=0, type='QUIZ', deadline=null, startAt=null, durationMinutes=null, questions=[], subject='', topic='', module='' } = req.body;
    const startUtc = toUtcMysql(startAt, 'start time');
    const deadlineUtc = toUtcMysql(deadline, 'deadline');
    const normalizedDuration = durationMinutes === null || durationMinutes === undefined || durationMinutes === ''
      ? null
      : /^\d{1,3}:\d{2}$/.test(String(durationMinutes).trim())
        ? (() => { const [h, m] = String(durationMinutes).trim().split(':').map(Number); if (m > 59) { const error = new Error('Duration minutes must be between 00 and 59.'); error.status = 400; throw error; } return (h * 60) + m || null; })()
        : Number.isFinite(Number(durationMinutes)) && Number(durationMinutes) > 0 ? Math.round(Number(durationMinutes)) : null;
    assertChronological(startUtc, deadlineUtc);
    if (!title || !classId || !Array.isArray(questions) || !questions.length) return res.status(400).json({ message: 'Title, class, and generated questions are required' });
    const normalizedQuestions = questions.map(normalizeAiQuestionForStorage);
    await conn.beginTransaction();
    const [owns] = await conn.execute('SELECT id FROM classes WHERE id=? AND teacher_id=? FOR UPDATE', [classId, req.user.id]);
    if (!owns[0]) { await conn.rollback(); return res.status(403).json({ message: 'Class is unavailable. Check that it belongs to you.' }); }
    let subjectId = null;
    if (subject) {
      const [existingRows] = await conn.execute('SELECT id FROM subjects WHERE teacher_id=? AND name=? LIMIT 1', [req.user.id, subject]);
      subjectId = existingRows[0]?.id || (await conn.execute('INSERT INTO subjects(teacher_id,name) VALUES(?,?)', [req.user.id, subject]))[0].insertId;
    }
    const [typeRows] = await conn.execute('SELECT id FROM assessment_types WHERE code=? LIMIT 1', [type]);
    const t = typeRows[0];
    const [ar] = await conn.execute(`INSERT INTO assessments(class_id,teacher_id,subject_id,assessment_type_id,title,total_marks,start_at,deadline,duration_minutes,status) VALUES(?,?,?,?,?,?,?,?,?,'draft')`, [classId, req.user.id, subjectId, t?.id || null, title, Number(totalMarks)||0, startUtc, deadlineUtc, normalizedDuration]);
    let marksUsed = 0;
    for (const q of normalizedQuestions) {
      const qtype = ALL_QUESTION_TYPES.has(q.type) ? q.type : 'short_answer';
      const marks = Number(q.marks) || 1;
      const [qr] = await conn.execute(`INSERT INTO questions(teacher_id,type,question_text,difficulty,correct_answer,explanation,source_type) VALUES(?,?,?,?,?,?, 'ai')`, [req.user.id, qtype, q.question, q.difficulty||'medium', q.correctAnswer||null, q.explanation||null]);
      const qid = qr.insertId;
      if (Array.isArray(q.options)) for (let j=0;j<q.options.length;j++) {
        const correctValues = qtype==='multiple_select' ? String(q.correctAnswer||'').split(' || ').map(x=>x.trim()).filter(Boolean) : [String(q.correctAnswer||'').trim()];
        await conn.execute('INSERT INTO question_options(question_id,option_text,is_correct,display_order) VALUES(?,?,?,?)', [qid, q.options[j], correctValues.includes(String(q.options[j]).trim()), j]);
      }
      await snapshotQuestion(conn, ar.insertId, qid, marks, marksUsed === 0 ? 0 : null);
      await conn.execute(`INSERT INTO question_bank(question_id,owner_id,topic,module,visibility,default_marks) VALUES(?,?,?,?, 'private',?)`, [qid, req.user.id, topic || null, module || null, Math.max(1, Number(q.marks) || 1)]);
      marksUsed += marks;
    }
    await conn.execute('UPDATE assessments SET total_marks=? WHERE id=?', [Number(totalMarks) || marksUsed, ar.insertId]);
    await conn.commit();
    res.status(201).json({ id: ar.insertId });
  } catch (e) { await conn.rollback(); next(e); } finally { conn.release(); }
});

router.post('/save-to-bank', async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const questions = req.body.questions || [], topic = req.body.topic || '', module = req.body.module || '';
    const sourceFileId = Number(req.body.sourceFileId) || 0;
    const allQuestionsSaved = req.body.allQuestionsSaved === true;
    const sourceType = req.body.sourceType === 'pdf' ? 'pdf' : 'ai';
    if (!Array.isArray(questions) || !questions.length) return res.status(400).json({ message: 'No questions supplied' });
    const normalizedQuestions = questions.map(normalizeAiQuestionForStorage);
    await conn.beginTransaction(); let saved = 0;
    for (const q of normalizedQuestions) {
      const type = q.type;
      const [r] = await conn.execute(`INSERT INTO questions(teacher_id,type,question_text,difficulty,correct_answer,explanation,source_type) VALUES(?,?,?,?,?,?, ?)`, [req.user.id,type,q.question,q.difficulty,q.correctAnswer||null,q.explanation||null,sourceType]);
      const id = r.insertId;
      if (Array.isArray(q.options)) {
        const correctValues=type==='multiple_select'?String(q.correctAnswer||'').split(' || ').map(x=>x.trim()).filter(Boolean):[String(q.correctAnswer||'').trim()];
        for (let i=0;i<q.options.length;i++) await conn.execute('INSERT INTO question_options(question_id,option_text,is_correct,display_order) VALUES(?,?,?,?)',[id,q.options[i],correctValues.includes(String(q.options[i]).trim()),i]);
      }
      await conn.execute(`INSERT INTO question_bank(question_id,owner_id,topic,module,visibility,default_marks) VALUES(?,?,?,?, 'private',?)`, [id, req.user.id, topic || null, module || null, Math.max(1, Number(q.marks) || 1)]); saved++;
    }
    if (sourceFileId && allQuestionsSaved) {
      await conn.execute(`UPDATE files f SET f.status='saved',f.cleanup_after=DATE_ADD(NOW(), INTERVAL 7 DAY)
        WHERE f.id=? AND f.owner_id=? AND f.mime_type='application/pdf'
          AND f.status IN ('ready','generated','saved')
          AND EXISTS (SELECT 1 FROM ai_generation_jobs j WHERE j.source_file_id=f.id AND j.user_id=f.owner_id AND j.status='completed')
          AND NOT EXISTS (SELECT 1 FROM ai_generation_jobs active_job WHERE active_job.source_file_id=f.id AND active_job.status IN ('queued','processing'))`,
      [sourceFileId, req.user.id]);
    }
    await conn.commit(); res.status(201).json({ saved });
  } catch (e) { await conn.rollback(); next(e); } finally { conn.release(); }
});

export default router;
