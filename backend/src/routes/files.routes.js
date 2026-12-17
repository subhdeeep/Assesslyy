import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { auth, requireRole } from '../middleware/auth.js';
import { query, pool } from '../config/db.js';
import { safeFilename } from '../utils/security.js';
import { createSignedDownload, createSignedUpload, downloadObject, inspectObjectPrefix, removeObject, storageObjectKey, uploadObject, verifyObject } from '../services/storage.service.js';
import { hasSupportedFileSignature, replaceStudentAnswerAttachment } from '../services/student-attachment.service.js';
import { cancelPendingTeacherPdf, completeTeacherPdfUpload, getTeacherPdfAvailability } from '../services/teacher-pdf.service.js';
import { deleteFileWithSubmissionProtection } from '../services/file-deletion.service.js';
import { scheduleTeacherPdfCleanup } from '../services/teacher-pdf-cleanup.service.js';

const router = express.Router();
const MAX_TEACHER_PDF_BYTES = 15 * 1024 * 1024;
const TEACHER_PDF_CLEANUP_DELAY_SECONDS = 24 * 60 * 60;

const teacherAllowed = new Set(['application/pdf']);
const studentAllowed = new Set([
  'application/pdf', 'text/plain', 'text/markdown', 'text/csv',
  'application/zip', 'application/x-zip-compressed',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/png', 'image/jpeg', 'image/webp'
]);
const extension = (name) => String(name || '').toLowerCase().split('.').pop();
const teacherExt = new Set(['pdf']);
const studentExt = new Set(['pdf', 'txt', 'md', 'csv', 'zip', 'doc', 'docx', 'ppt', 'pptx', 'png', 'jpg', 'jpeg', 'webp']);
const legacyStorageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'storage');

function resolveLegacyStoragePath(storagePath) {
  const value = String(storagePath || '');
  const backendRoot = path.resolve(legacyStorageRoot, '..');
  const candidates = path.isAbsolute(value)
    ? [path.resolve(value)]
    : [path.resolve(backendRoot, value), path.resolve(backendRoot, '..', value)];
  for (const candidate of candidates) {
    const relative = path.relative(legacyStorageRoot, candidate);
    if (relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) return candidate;
  }
  throw Object.assign(new Error('The legacy file path is outside backend/storage.'), { status: 409 });
}

const teacherUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (teacherAllowed.has(file.mimetype) && teacherExt.has(extension(file.originalname))) return cb(null, true);
    return cb(Object.assign(new Error('Teacher uploads accept PDF files only.'), { status: 415 }));
  }
});
const studentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (studentAllowed.has(file.mimetype) && studentExt.has(extension(file.originalname))) return cb(null, true);
    return cb(Object.assign(new Error('This file type is not supported for student answers.'), { status: 415 }));
  }
});

router.use(auth);

const validPdf = buffer => buffer?.subarray(0, Math.min(buffer.length, 1024)).includes(Buffer.from('%PDF-'));
const storageKey = (userId, name) => `${userId}/${crypto.randomUUID()}-${safeFilename(name)}`;

async function verifyLocalPdf(filePath) {
  let handle;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const header = Buffer.alloc(1024);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return validPdf(header.subarray(0, bytesRead));
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function loadReadyTeacherPdfs(ownerId) {
  const rows = await query(
    `SELECT id,owner_id,original_name,storage_path,mime_type,size_bytes,status,created_at
       FROM files WHERE owner_id=? AND status IN ('ready','processing','generated','saved')
         AND mime_type='application/pdf' ORDER BY created_at DESC`,
    [ownerId]
  );
  const availability = await getTeacherPdfAvailability(rows, {
    verifyObject,
    verifyLocalFile: verifyLocalPdf
  });
  return availability;
}

router.get('/', requireRole('teacher'), async (req, res, next) => {
  try {
    const availability = await loadReadyTeacherPdfs(req.user.id);
    const files = availability.ready.map(({ storageVerified: _storageVerified, ...file }) => file);
    res.json({ files, count: availability.readyCount, max: null, unlimited: true });
  } catch (e) { next(e); }
});

router.post('/upload-intents', requireRole('teacher'), async (req, res, next) => {
  const conn = await pool.getConnection();
  try {
    const originalName = String(req.body?.originalName || '').trim().slice(0, 255);
    const mimeType = String(req.body?.mimeType || '').trim().toLowerCase();
    const sizeBytes = Number(req.body?.sizeBytes);
    if (!originalName.toLowerCase().endsWith('.pdf') || !['application/pdf', ''].includes(mimeType)) {
      return res.status(415).json({ message: 'Teacher uploads accept PDF files only.' });
    }
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_TEACHER_PDF_BYTES) {
      return res.status(413).json({ message: 'PDF files must be 15 MB or smaller.' });
    }

    await conn.beginTransaction();
    await conn.execute('SELECT id FROM users WHERE id=? FOR UPDATE', [req.user.id]);
    await conn.execute(`UPDATE files SET status='cleanup_pending',cleanup_after=NOW()
                        WHERE owner_id=? AND status='pending'
                          AND created_at < DATE_SUB(NOW(), INTERVAL 2 HOUR)`, [req.user.id]);
    const [pendingRows] = await conn.execute(`SELECT id FROM files WHERE owner_id=? AND status='pending'
      AND created_at >= DATE_SUB(NOW(), INTERVAL 2 HOUR) LIMIT 1 FOR UPDATE`, [req.user.id]);
    if (pendingRows.length) {
      await conn.rollback();
      return res.status(409).json({ message: 'Finish or cancel the current PDF upload before starting another.' });
    }

    const key = storageKey(req.user.id, originalName);
    const signed = await createSignedUpload(key, 'application/pdf', false);
    const [inserted] = await conn.execute(
      `INSERT INTO files(owner_id,original_name,storage_path,mime_type,size_bytes,status)
       VALUES(?,?,?,?,?,'pending')`,
      [req.user.id, originalName, `supabase:${key}`, 'application/pdf', sizeBytes]
    );
    await conn.commit();
    return res.status(201).json({
      file: { id: inserted.insertId, original_name: originalName, mime_type: 'application/pdf', size_bytes: sizeBytes, status: 'pending' },
      signedUrl: signed.signedUrl
    });
  } catch (e) {
    try { await conn.rollback(); } catch {}
    next(e);
  } finally {
    conn.release();
  }
});

router.post('/:id/cancel', requireRole('teacher'), async (req, res, next) => {
  try {
    const file = (await query(
      `SELECT id,storage_path,mime_type,status FROM files
        WHERE id=? AND owner_id=? AND mime_type='application/pdf' LIMIT 1`,
      [req.params.id, req.user.id]
    ))[0];
    if (!file) return res.status(404).json({ message: 'PDF upload not found.' });
    if (file.status !== 'pending') return res.json({ ok: true, cancelled: false });

    const cancelled = await cancelPendingTeacherPdf({
      file,
      verifyObject,
      removeObject,
      markFailed: async fileId => {
        const result = await query(
          "UPDATE files SET status='cleanup_pending',cleanup_after=NOW() WHERE id=? AND owner_id=? AND status='pending'",
          [fileId, req.user.id]
        );
        return Number(result?.affectedRows || 0) > 0;
      },
      markDeleted: fileId => query("UPDATE files SET status='deleted',storage_path='',cleanup_after=NULL WHERE id=? AND owner_id=? AND status='cleanup_pending'", [fileId, req.user.id])
    });
    return res.json({ ok: true, cancelled });
  } catch (e) { next(e); }
});

router.post('/:id/complete', requireRole('teacher'), async (req, res, next) => {
  try {
    const file = (await query(
      `SELECT id,original_name,storage_path,mime_type,size_bytes,status,created_at
         FROM files WHERE id=? AND owner_id=? LIMIT 1`,
      [req.params.id, req.user.id]
    ))[0];
    const completed = await completeTeacherPdfUpload({
      file,
      inspectObject: inspectObjectPrefix,
      removeObject,
      markReady: fileId => query(
        `UPDATE files SET status='ready',cleanup_after=DATE_ADD(NOW(), INTERVAL 30 DAY) WHERE id=? AND owner_id=? AND status='pending'
           AND created_at >= DATE_SUB(NOW(), INTERVAL 2 HOUR)`,
        [fileId, req.user.id]
      ),
      markFailed: fileId => query(
        "UPDATE files SET status='cleanup_pending',cleanup_after=NOW() WHERE id=? AND owner_id=? AND status='pending'",
        [fileId, req.user.id]
      ),
      markDeleted: fileId => query("UPDATE files SET status='deleted',storage_path='',cleanup_after=NULL WHERE id=? AND owner_id=? AND status='cleanup_pending'", [fileId, req.user.id]),
      getCurrent: async fileId => (await query(
        `SELECT id,original_name,storage_path,mime_type,size_bytes,status,created_at
           FROM files WHERE id=? AND owner_id=? LIMIT 1`,
        [fileId, req.user.id]
      ))[0]
    });
    return res.json({ file: completed });
  } catch (e) { next(e); }
});

router.post('/', requireRole('teacher'), teacherUpload.single('files'), async (req, res, next) => {
  const incoming = req.file ? [req.file] : [];
  const conn = await pool.getConnection();
  let uploadedId = null;
  let committed = false;
  const uploadedKeys = [];
  try {
    if (!incoming.length) {
      return res.status(400).json({ message: 'Select one PDF file to upload.' });
    }

    if (!validPdf(incoming[0].buffer)) return res.status(415).json({ message: `${incoming[0].originalname} is not a valid PDF file.` });

    // Lock the user's row so a teacher cannot create overlapping signed uploads.
    await conn.beginTransaction();
    await conn.execute('SELECT id FROM users WHERE id=? FOR UPDATE', [req.user.id]);
    await conn.execute(`UPDATE files SET status='cleanup_pending',cleanup_after=NOW()
                        WHERE owner_id=? AND status='pending'
                          AND created_at < DATE_SUB(NOW(), INTERVAL 2 HOUR)`, [req.user.id]);
    const [pendingRows] = await conn.execute(`SELECT id FROM files WHERE owner_id=? AND status='pending'
      AND created_at >= DATE_SUB(NOW(), INTERVAL 2 HOUR) LIMIT 1 FOR UPDATE`, [req.user.id]);
    if (pendingRows.length) {
      await conn.rollback();
      return res.status(409).json({ message: 'Finish or cancel the current PDF upload before starting another.' });
    }

    for (const file of incoming) {
      const key = storageKey(req.user.id, file.originalname);
      await uploadObject(key, file.buffer, file.mimetype);
      uploadedKeys.push(key);
      if (!(await verifyObject(key))) { await removeObject(key); throw Object.assign(new Error('The uploaded PDF could not be verified in Supabase.'), { status: 502 }); }
      if (req.aborted || res.destroyed) throw Object.assign(new Error('Upload cancelled.'), { status: 499 });
      const [inserted] = await conn.execute(
        `INSERT INTO files(owner_id,original_name,storage_path,mime_type,size_bytes,status,cleanup_after) VALUES(?,?,?,?,?,'ready',DATE_ADD(NOW(), INTERVAL 30 DAY))`,
        [req.user.id, file.originalname, `supabase:${key}`, file.mimetype, file.size]
      );
      uploadedId = inserted.insertId;
    }
    await conn.commit();
    committed = true;

    const readyFilesAvailability = await loadReadyTeacherPdfs(req.user.id);
    const files = readyFilesAvailability.ready.map(({ storageVerified: _storageVerified, ...file }) => file);
    const uploadedFile = files.find(file => Number(file.id) === Number(uploadedId)) || null;
    res.status(201).json({ files, uploadedFile, count: readyFilesAvailability.readyCount, max: null, unlimited: true });
  } catch (e) {
    try { await conn.rollback(); } catch {}
    if (!committed) await Promise.all(uploadedKeys.map(key => removeObject(key).catch(() => {})));
    next(e);
  } finally {
    conn.release();
  }
});

router.post('/student-answer/:submissionId/:questionId', requireRole('student'), studentUpload.single('file'), async (req, res, next) => {
  const uploaded = req.file;
  try {
    const row = (await query(`
      SELECT s.id,s.assessment_id,s.started_at,s.deadline_at,s.deadline_override,a.deadline,a.duration_minutes
      FROM submissions s
      JOIN assessments a ON a.id=s.assessment_id
      JOIN assessment_questions aq ON aq.assessment_id=s.assessment_id AND aq.question_id=?
      WHERE s.id=? AND s.student_id=? AND s.status='in_progress'
    `, [req.params.questionId, req.params.submissionId, req.user.id]))[0];

    if (!row) {
      return res.status(404).json({ message: 'Active submission/question not found' });
    }
    const now = Date.now();
    const personalDeadlineMs = Number(row.deadline_override) !== 1 && Number(row.duration_minutes) > 0
      ? new Date(row.started_at).getTime() + Number(row.duration_minutes) * 60_000
      : null;
    const effectiveDeadline = Number(row.deadline_override) === 1
      ? row.deadline_at
      : (personalDeadlineMs !== null ? personalDeadlineMs : (row.deadline_at || row.deadline));
    const effectiveDeadlineMs = effectiveDeadline == null
      ? null
      : (typeof effectiveDeadline === 'number' ? effectiveDeadline : new Date(effectiveDeadline).getTime());
    if (effectiveDeadlineMs !== null && Number.isFinite(effectiveDeadlineMs) && effectiveDeadlineMs <= now) {
      return res.status(409).json({ message: 'The assessment time has expired. The submission is being finalized automatically.' });
    }
    if (!uploaded) return res.status(400).json({ message: 'No supported file was uploaded.' });
    if (!hasSupportedFileSignature(uploaded)) {
      return res.status(415).json({ message: 'The attachment content does not match its selected file type.' });
    }

    const key = storageKey(req.user.id, uploaded.originalname);
    const connection = await pool.getConnection();
    let stored;
    try {
      stored = await replaceStudentAnswerAttachment({
        connection,
        ownerId: req.user.id,
        submissionId: row.id,
        questionId: req.params.questionId,
        file: uploaded,
        objectKey: key,
        uploadObject,
        verifyObject,
        removeObject
      });
    } finally {
      connection.release();
    }
    res.status(201).json({ file: { id: stored.fileId, original_name: uploaded.originalname, mime_type: uploaded.mimetype, size_bytes: uploaded.size } });
  } catch (e) {
    next(e);
  }
});

router.get('/:id/download', async (req, res, next) => {
  try {
    const file = (await query(`
      SELECT f.*,f.owner_id file_owner,
        EXISTS(
          SELECT 1 FROM student_answers sa
          JOIN submissions s ON s.id=sa.submission_id
          JOIN assessments a ON a.id=s.assessment_id
          WHERE sa.attachment_id=f.id AND a.teacher_id=?
        ) teacher_can_access
      FROM files f WHERE f.id=? AND f.status IN ('ready','processing','generated','saved','cleanup_pending') LIMIT 1
    `, [req.user.id, req.params.id]))[0];

    if (!file) return res.status(404).json({ message: 'File not found' });
    const allowed = Number(file.file_owner) === Number(req.user.id) || Boolean(file.teacher_can_access);
    if (!allowed) return res.status(403).json({ message: 'You do not have permission to access this file' });
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.original_name)}`);
    const key = storageObjectKey(file.storage_path);
    if (key) return res.redirect(302, await createSignedDownload(key, 60));
    const localPath = resolveLegacyStoragePath(file.storage_path);
    if (!fs.existsSync(localPath)) return res.status(404).json({ message: 'Stored file is missing' });
    return fs.createReadStream(localPath).pipe(res);
  } catch (e) { next(e); }
});

router.get('/:id/preview', requireRole('teacher'), async (req, res, next) => {
  try {
    const file = (await query(
      `SELECT id,owner_id,original_name,storage_path,mime_type,status
       FROM files
       WHERE id=? AND owner_id=? AND mime_type='application/pdf'
         AND status IN ('ready','processing','generated','saved')
       LIMIT 1`,
      [req.params.id, req.user.id]
    ))[0];

    if (!file) return res.status(404).json({ message: 'PDF not found.' });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.original_name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    const key = storageObjectKey(file.storage_path);
    if (key) {
      const bytes = await downloadObject(key);
      res.setHeader('Content-Length', String(bytes.length));
      return res.end(bytes);
    }

    const localPath = resolveLegacyStoragePath(file.storage_path);
    if (!fs.existsSync(localPath)) {
      return res.status(404).json({ message: 'Stored PDF is missing.' });
    }

    const stream = fs.createReadStream(localPath);
    stream.on('error', next);
    return stream.pipe(res);
  } catch (error) {
    next(error);
  }
});

router.post('/:id/schedule-cleanup', requireRole('teacher'), async (req, res, next) => {
  const connection = await pool.getConnection();
  try {
    const result = await scheduleTeacherPdfCleanup({
      connection,
      fileId: req.params.id,
      ownerId: req.user.id,
      delaySeconds: TEACHER_PDF_CLEANUP_DELAY_SECONDS
    });
    if (result.missing) return res.status(404).json({ message: 'PDF not found.' });
    return res.json({ ok: true, ...result });
  } catch (error) { next(error); }
  finally { connection.release(); }
});

router.delete('/:id', async (req, res, next) => {
  let connection;
  try {
    const rows = await query('SELECT id,storage_path,mime_type,status FROM files WHERE id=? AND owner_id=?', [req.params.id, req.user.id]);
    if (!rows[0]) return res.status(404).json({ message: 'File not found' });
    if (rows[0].status === 'pending') {
      const cancelled = await cancelPendingTeacherPdf({
        file: rows[0],
        verifyObject,
        removeObject,
        markFailed: async fileId => {
          const result = await query("UPDATE files SET status='cleanup_pending',cleanup_after=NOW() WHERE id=? AND owner_id=? AND status='pending'", [fileId, req.user.id]);
          return Number(result?.affectedRows || 0) > 0;
        },
        markDeleted: fileId => query("UPDATE files SET status='deleted',storage_path='',cleanup_after=NULL WHERE id=? AND owner_id=? AND status='cleanup_pending'", [fileId, req.user.id])
      });
      if (!cancelled) return res.status(409).json({ message: 'The upload is no longer pending.' });
      return res.json({ ok: true, cancelled: true });
    }
    if (req.user.role === 'teacher' && rows[0].mime_type === 'application/pdf') {
      if (rows[0].status === 'deleted') return res.json({ ok: true, deleted: true });
      connection = await pool.getConnection();
      const result = await scheduleTeacherPdfCleanup({
        connection,
        fileId: req.params.id,
        ownerId: req.user.id,
        delaySeconds: TEACHER_PDF_CLEANUP_DELAY_SECONDS
      });
      if (result.missing) return res.status(404).json({ message: 'File not found' });
      return res.json({ ok: true, ...result });
    }
    if (!storageObjectKey(rows[0].storage_path)) resolveLegacyStoragePath(rows[0].storage_path);
    connection = await pool.getConnection();
    await deleteFileWithSubmissionProtection({
      connection,
      fileId: req.params.id,
      ownerId: req.user.id,
      downloadObject,
      removeObject,
      restoreObject: (objectKey, backup, mimeType) => uploadObject(objectKey, backup, mimeType),
      readLocal: filePath => fs.promises.readFile(resolveLegacyStoragePath(filePath)),
      removeLocal: filePath => fs.promises.unlink(resolveLegacyStoragePath(filePath)),
      restoreLocal: async (filePath, backup) => {
        const localPath = resolveLegacyStoragePath(filePath);
        await fs.promises.mkdir(path.dirname(localPath), { recursive: true });
        await fs.promises.writeFile(localPath, backup, { flag: 'wx' });
      }
    });
    res.json({ ok: true });
  } catch (e) { next(e); }
  finally { connection?.release(); }
});

export default router;
