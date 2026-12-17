import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AI_GENERATION_TRANSIENT_RETENTION_MS,
  cleanupExpiredTransientGenerationJobs,
  deleteTeacherGenerationJob,
  isExpiredTransientGenerationJob
} from '../src/services/ai-generation-retention.service.js';
import { hasSupportedFileSignature, replaceStudentAnswerAttachment } from '../src/services/student-attachment.service.js';
import { deleteFileWithSubmissionProtection } from '../src/services/file-deletion.service.js';
import {
  cancelPendingTeacherPdf,
  completeTeacherPdfUpload,
  deleteStoredFileSafely,
  getTeacherPdfAvailability,
  isPendingTeacherPdfExpired
} from '../src/services/teacher-pdf.service.js';
import { clearTeacherPdfSelection, countReadyTeacherPdfs, selectExistingTeacherPdf } from '../../frontend/src/utils/ai-files.js';
import { uploadSignedPdf, uploadTeacherPdf } from '../../frontend/src/services/teacher-pdf-upload.js';

const now = Date.parse('2026-11-05T12:00:00Z');

test('completed AI history never expires; transient jobs expire after seven days', () => {
  const old = now - AI_GENERATION_TRANSIENT_RETENTION_MS - 1;
  const recent = now - AI_GENERATION_TRANSIENT_RETENTION_MS + 1;
  assert.equal(isExpiredTransientGenerationJob('completed', old, now), false);
  assert.equal(isExpiredTransientGenerationJob('failed', old, now), true);
  assert.equal(isExpiredTransientGenerationJob('queued', old, now), true);
  assert.equal(isExpiredTransientGenerationJob('processing', old, now), true);
  assert.equal(isExpiredTransientGenerationJob('failed', recent, now), false);
});

test('scheduled cleanup marks only old uncompleted jobs failed and deletes no history rows', async () => {
  let sqlSeen = '';
  await cleanupExpiredTransientGenerationJobs(async sql => { sqlSeen = sql; });
  assert.match(sqlSeen, /SET status='failed'/);
  assert.match(sqlSeen, /status IN \('queued','processing'\)/);
  assert.match(sqlSeen, /created_at < DATE_SUB\(NOW\(\), INTERVAL 7 DAY\)/);
  assert.doesNotMatch(sqlSeen, /\bDELETE\b|completed/);
});

test('completed generation deletion is explicit and scoped to the requesting teacher', async () => {
  let args;
  const deleted = await deleteTeacherGenerationJob(async (sql, params) => {
    assert.match(sql, /WHERE id=\? AND user_id=\?/);
    args = params;
    return { affectedRows: 1 };
  }, 'job-123', 55);
  assert.equal(deleted, true);
  assert.deepEqual(args, ['job-123', 55]);

  assert.equal(await deleteTeacherGenerationJob(async () => ({ affectedRows: 0 }), 'missing', 55), false);
});

test('teacher PDF selection includes every verified lifecycle PDF and tracks only active pending uploads', async () => {
  const now = Date.parse('2026-11-05T12:00:00Z');
  const records = [
    { id: 1, original_name: 'one.pdf', mime_type: 'application/pdf', status: 'ready', storage_path: 'supabase:one', created_at: new Date(now) },
    { id: 2, original_name: 'missing.pdf', mime_type: 'application/pdf', status: 'ready', storage_path: 'supabase:missing', created_at: new Date(now) },
    { id: 3, original_name: 'pending.pdf', mime_type: 'application/pdf', status: 'pending', storage_path: 'supabase:pending', created_at: new Date(now) },
    { id: 4, original_name: 'expired.pdf', mime_type: 'application/pdf', status: 'pending', storage_path: 'supabase:expired', created_at: new Date(now - 3 * 60 * 60 * 1000) },
    { id: 5, original_name: 'failed.pdf', mime_type: 'application/pdf', status: 'failed', storage_path: 'supabase:failed', created_at: new Date(now) },
    { id: 6, original_name: 'notes.txt', mime_type: 'text/plain', status: 'ready', storage_path: 'supabase:notes', created_at: new Date(now) }
  ];
  const result = await getTeacherPdfAvailability(records, {
    now,
    async verifyObject(key) { if (key === 'missing') return false; return true; },
    async verifyLocalFile() { return false; }
  });
  assert.equal(result.readyCount, 1);
  assert.equal(result.activeUploadCount, 1);
  assert.deepEqual(result.ready.map(file => file.id), [1]);
  assert.equal(isPendingTeacherPdfExpired(records[3], now), true);
  assert.equal(countReadyTeacherPdfs([...result.ready, { ...result.ready[0], id: 99, storageVerified: false }]), 1);
});

test('existing PDF selection accepts usable teacher PDF lifecycle records but excludes pending files', () => {
  const files = [
    { id: 10, original_name: 'course.pdf', mime_type: 'application/pdf', status: 'ready' },
    { id: 11, original_name: 'uploading.pdf', mime_type: 'application/pdf', status: 'pending' },
    { id: 12, original_name: 'notes.txt', mime_type: 'text/plain', status: 'ready' },
    { id: 13, original_name: 'saved.pdf', mime_type: 'application/pdf', status: 'saved' },
    { id: 14, original_name: 'expired.pdf', mime_type: 'application/pdf', status: 'cleanup_pending' }
  ];
  assert.equal(countReadyTeacherPdfs(files), 2);
  assert.equal(selectExistingTeacherPdf(files, '10').original_name, 'course.pdf');
  assert.equal(selectExistingTeacherPdf(files, '11'), null);
  assert.equal(selectExistingTeacherPdf(files, '13').original_name, 'saved.pdf');
  assert.equal(selectExistingTeacherPdf(files, '14'), null);
});

test('clearing the AI Studio PDF selection preserves the stored teacher file list', () => {
  const removed = [];
  let selection = { id: 10, original_name: 'course.pdf' };
  clearTeacherPdfSelection({ removeItem: key => removed.push(key) }, value => { selection = value; });
  assert.deepEqual(removed, ['assessly.ai-selected-file-id']);
  assert.equal(selection, null);
});

test('AI Studio × cancels uploads or clears selection; permanent deletion has a separate confirmation', async () => {
  const page = await fs.readFile(new URL('../../frontend/src/pages/AIGeneratorPage.jsx', import.meta.url), 'utf8');
  const clearHandler = page.slice(page.indexOf('const removeSourceFile ='), page.indexOf('const deleteSourceFile ='));
  const deleteHandler = page.slice(page.indexOf('const deleteSourceFile ='), page.indexOf('const selectExistingFile ='));
  assert.match(clearHandler, /uploadControllerRef\.current\?\.abort\(\)/);
  assert.match(clearHandler, /clearTeacherPdfSelection\(sessionStorage, setSourceFile\)/);
  assert.doesNotMatch(clearHandler, /api\.delete\(/);
  assert.match(deleteHandler, /api\.delete\(/);
  assert.match(page, /ConfirmModal open=\{deletePrompt\}/);
});

test('attachment deletion rechecks and locks submission state before removing storage bytes', async () => {
  const calls = [];
  const connection = {
    async beginTransaction() { calls.push('begin'); },
    async commit() { calls.push('commit'); },
    async rollback() { calls.push('rollback'); },
    async execute(sql) {
      calls.push(sql);
      if (/SELECT id,storage_path,mime_type,status FROM files/.test(sql)) return [[{ id: 19, storage_path: 'supabase:students/3/answer.pdf', mime_type: 'application/pdf', status: 'ready' }]];
      if (/UPDATE files SET status='failed'/.test(sql)) return [{ affectedRows: 1 }];
      if (/SELECT s\.id,s\.status FROM student_answers/.test(sql)) return [[{ id: 88, status: 'evaluated' }]];
      return [{ affectedRows: 1 }];
    }
  };
  let removed = false;
  await assert.rejects(deleteFileWithSubmissionProtection({
    connection,
    fileId: 19,
    ownerId: 3,
    async downloadObject() { return Buffer.from('%PDF-protected'); },
    async removeObject() { removed = true; },
    async restoreObject() {},
    async readLocal() {}, async removeLocal() {}, async restoreLocal() {}
  }), error => error.status === 409);
  assert.equal(removed, false);
  assert.equal(calls.includes('rollback'), true);
  assert.equal(calls.some(sql => typeof sql === 'string' && /FOR UPDATE/.test(sql)), true);
});

test('storage deletion restores file bytes when MySQL deletion rolls back', async () => {
  const calls = [];
  const connection = {
    async beginTransaction() { calls.push('begin'); },
    async commit() { calls.push('commit'); },
    async rollback() { calls.push('rollback'); },
    async execute(sql) {
      if (/SELECT id,storage_path,mime_type,status FROM files/.test(sql)) return [[{ id: 20, storage_path: 'supabase:students/3/answer.pdf', mime_type: 'application/pdf', status: 'ready' }]];
      if (/UPDATE files SET status='failed'/.test(sql)) return [{ affectedRows: 1 }];
      if (/SELECT s\.id,s\.status FROM student_answers/.test(sql)) return [[]];
      if (/DELETE FROM files/.test(sql)) throw new Error('simulated delete failure');
      if (/SELECT id FROM files/.test(sql)) return [[{ id: 20 }]];
      return [{ affectedRows: 1 }];
    }
  };
  const callsStorage = [];
  await assert.rejects(deleteFileWithSubmissionProtection({
    connection,
    fileId: 20,
    ownerId: 3,
    async downloadObject() { callsStorage.push('download'); return Buffer.from('%PDF-restore'); },
    async removeObject() { callsStorage.push('remove'); },
    async restoreObject(_key, bytes) { callsStorage.push(`restore:${bytes.toString()}`); },
    async readLocal() {}, async removeLocal() {}, async restoreLocal() {}
  }), /simulated delete failure/);
  assert.deepEqual(callsStorage, ['download', 'remove', 'restore:%PDF-restore']);
  assert.equal(calls.includes('rollback'), true);
});

test('pending PDF cancellation claims the MySQL state before removing its verified object', async () => {
  const calls = [];
  const file = { id: 21, status: 'pending', storage_path: 'supabase:teacher/pending.pdf' };
  const cancelled = await cancelPendingTeacherPdf({
    file,
    async verifyObject(key) { calls.push(`verify:${key}`); return true; },
    async removeObject(key) { calls.push(`remove:${key}`); },
    async markFailed(id) { calls.push(`fail:${id}`); return true; }
  });
  assert.equal(cancelled, true);
  assert.deepEqual(calls, ['fail:21', 'verify:teacher/pending.pdf', 'remove:teacher/pending.pdf']);
});

test('upload completion is idempotent after a lost browser response', async () => {
  const file = { id: 22, original_name: 'course.pdf', storage_path: 'supabase:teacher/course.pdf', size_bytes: 8, status: 'ready' };
  const completed = await completeTeacherPdfUpload({
    file,
    async inspectObject(key) { assert.equal(key, 'teacher/course.pdf'); return { prefix: Buffer.from('%PDF-1.7'), sizeBytes: 8 }; },
    async markReady() { assert.fail('ready upload must not transition twice'); },
    async getCurrent() { assert.fail('ready upload must not need a retry lookup'); },
    async markFailed() { assert.fail('ready upload must not be failed'); },
    async removeObject() { assert.fail('ready upload must not be deleted'); }
  });
  assert.equal(completed.status, 'ready');
  assert.equal(completed.storageVerified, true);
});

test('upload cancellation winning the state transition prevents completion from deleting its object', async () => {
  const file = { id: 23, original_name: 'course.pdf', storage_path: 'supabase:teacher/course.pdf', size_bytes: 8, status: 'pending', created_at: new Date(now) };
  const calls = [];
  await assert.rejects(completeTeacherPdfUpload({
    file,
    now,
    async inspectObject() { return { prefix: Buffer.from('%PDF-1.7'), sizeBytes: 8 }; },
    async markReady() { return { affectedRows: 0 }; },
    async getCurrent() { return { ...file, status: 'failed' }; },
    async markFailed() { return { affectedRows: 0 }; },
    async removeObject(key) { calls.push(key); }
  }), { status: 409 });
  assert.deepEqual(calls, []);
});

test('a cancellation that loses to completion does not remove the completed file', async () => {
  const calls = [];
  const cancelled = await cancelPendingTeacherPdf({
    file: { id: 24, status: 'pending', storage_path: 'supabase:teacher/ready.pdf' },
    async markFailed() { calls.push('transition'); return false; },
    async verifyObject() { calls.push('verify'); return true; },
    async removeObject() { calls.push('remove'); }
  });
  assert.equal(cancelled, false);
  assert.deepEqual(calls, ['transition']);
});

test('selected file deletion removes its object before the MySQL row and restores on database failure', async () => {
  const calls = [];
  await assert.rejects(deleteStoredFileSafely({
    file: { id: 44, storage_path: 'supabase:teacher/course.pdf', mime_type: 'application/pdf' },
    async downloadObject(key) { calls.push(`backup:${key}`); return Buffer.from('verified backup'); },
    async removeObject(key) { calls.push(`remove:${key}`); },
    async deleteRecord(id) { calls.push(`delete-row:${id}`); throw new Error('database unavailable'); },
    async restoreObject(key) { calls.push(`restore:${key}`); }
  }), /database unavailable/);
  assert.deepEqual(calls, [
    'backup:teacher/course.pdf',
    'remove:teacher/course.pdf',
    'delete-row:44',
    'restore:teacher/course.pdf'
  ]);
});

test('canceling the browser Supabase transfer cancels its pending record and never finalizes', async () => {
  const controller = new AbortController();
  let uploadStarted;
  const started = new Promise(resolve => { uploadStarted = resolve; });
  const calls = [];
  const operation = uploadTeacherPdf({ name: 'notes.pdf' }, {
    signal: controller.signal,
    async createIntent() { calls.push('intent'); return { file: { id: 31 }, signedUrl: 'https://storage.test/signed' }; },
    uploadSigned(_url, _file, signal) {
      calls.push('upload');
      uploadStarted();
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
    },
    async complete() { calls.push('complete'); },
    async cancelPending(id) { calls.push(`cancel:${id}`); }
  });
  await started;
  controller.abort();
  await assert.rejects(operation, { name: 'AbortError', message: 'Upload cancelled.' });
  assert.deepEqual(calls, ['intent', 'upload', 'cancel:31']);
});

test('upload completion retries once after an ambiguous response without cancelling a committed PDF', async () => {
  const calls = [];
  const ready = await uploadTeacherPdf({ name: 'notes.pdf' }, {
    async createIntent() { return { file: { id: 32 }, signedUrl: 'https://storage.test/signed' }; },
    async uploadSigned() { calls.push('upload'); },
    async complete(id) {
      calls.push(`complete:${id}`);
      if (calls.filter(call => call.startsWith('complete:')).length === 1) throw new Error('request timed out');
      return { id, status: 'ready' };
    },
    async cancelPending(id) { calls.push(`cancel:${id}`); }
  });
  assert.deepEqual(ready, { id: 32, status: 'ready' });
  assert.deepEqual(calls, ['upload', 'complete:32', 'complete:32']);
});

test('direct Supabase upload reports progress and uses the signed PDF headers', async () => {
  const progress = [];
  const fakeXhr = {
    upload: {},
    headers: {},
    open(method, url) { this.method = method; this.url = url; },
    setRequestHeader(name, value) { this.headers[name] = value; },
    send(file) {
      this.file = file;
      this.upload.onprogress({ lengthComputable: true, loaded: 25, total: 100 });
      this.status = 200;
      this.onload();
    },
    abort() { this.onabort?.(); }
  };
  await uploadSignedPdf('https://storage.test/signed', { name: 'file.pdf' }, {
    xhrFactory: () => fakeXhr,
    onProgress: value => progress.push(value)
  });
  assert.equal(fakeXhr.method, 'PUT');
  assert.equal(fakeXhr.headers['Content-Type'], 'application/pdf');
  assert.equal(fakeXhr.headers['x-upsert'], 'false');
  assert.deepEqual(progress, [25]);
});

test('student attachment is linked only after cloud verification and commits atomically', async () => {
  const calls = [];
  const connection = {
    async beginTransaction() { calls.push('begin'); },
    async execute(sql) {
      calls.push(sql.includes('FROM submissions s') ? 'lock-submission' : sql.includes('SELECT attachment_id') ? 'lock-answer' : sql.startsWith('INSERT INTO files') ? 'insert-file' : sql.startsWith('INSERT INTO student_answers') ? 'link-answer' : 'save-submission');
      if (sql.includes('FROM submissions s')) return [[{ status: 'in_progress' }], []];
      if (sql.includes('SELECT attachment_id')) return [[{ attachment_id: 7 }], []];
      if (sql.startsWith('INSERT INTO files')) return [{ insertId: 12 }, []];
      return [{ affectedRows: 1 }, []];
    },
    async commit() { calls.push('commit'); },
    async rollback() { calls.push('rollback'); }
  };
  const result = await replaceStudentAnswerAttachment({
    connection, ownerId: 4, submissionId: 8, questionId: 9,
    file: { buffer: Buffer.from('attachment'), originalname: 'answer.pdf', mimetype: 'application/pdf', size: 10 },
    objectKey: '4/new-answer.pdf',
    async uploadObject() { calls.push('upload'); },
    async verifyObject() { calls.push('verify'); return true; },
    async removeObject() { calls.push('remove'); }
  });

  assert.deepEqual(result, { fileId: 12, previousFileId: 7 });
  assert.ok(calls.indexOf('verify') < calls.indexOf('begin'));
  assert.ok(calls.indexOf('insert-file') < calls.indexOf('link-answer'));
  assert.equal(calls.at(-1), 'commit');
  assert.equal(calls.includes('remove'), false);
});

test('student attachment validation checks file signatures against declared types', () => {
  assert.equal(hasSupportedFileSignature({ mimetype: 'application/pdf', buffer: Buffer.from('%PDF-1.7') }), true);
  assert.equal(hasSupportedFileSignature({ mimetype: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }), true);
  assert.equal(hasSupportedFileSignature({ mimetype: 'application/pdf', buffer: Buffer.from('not really a PDF') }), false);
  assert.equal(hasSupportedFileSignature({ mimetype: 'image/png', buffer: Buffer.from('%PDF-') }), false);
});

test('unverified cloud attachment is removed and never referenced in MySQL', async () => {
  const calls = [];
  const connection = {
    async beginTransaction() { calls.push('begin'); },
    async execute(sql) { calls.push('execute'); if (sql.includes('FROM submissions s')) return [[], []]; },
    async commit() { calls.push('commit'); },
    async rollback() { calls.push('rollback'); }
  };
  await assert.rejects(replaceStudentAnswerAttachment({
    connection, ownerId: 4, submissionId: 8, questionId: 9,
    file: { buffer: Buffer.from('attachment'), originalname: 'answer.pdf', mimetype: 'application/pdf', size: 10 },
    objectKey: '4/unverified-answer.pdf',
    async uploadObject() { calls.push('upload'); },
    async verifyObject() { calls.push('verify'); return false; },
    async removeObject() { calls.push('remove'); }
  }), { status: 502 });

  assert.deepEqual(calls, ['upload', 'verify', 'remove']);
});

test('database failure rolls back the answer switch and cleans the new cloud upload', async () => {
  const calls = [];
  const connection = {
    async beginTransaction() { calls.push('begin'); },
    async execute(sql) {
      if (sql.includes('FROM submissions s')) return [[{ status: 'in_progress' }], []];
      if (sql.includes('SELECT attachment_id')) return [[{ attachment_id: 7 }], []];
      if (sql.startsWith('INSERT INTO files')) return [{ insertId: 12 }, []];
      throw new Error('simulated answer update failure');
    },
    async commit() { calls.push('commit'); },
    async rollback() { calls.push('rollback'); }
  };
  await assert.rejects(replaceStudentAnswerAttachment({
    connection, ownerId: 4, submissionId: 8, questionId: 9,
    file: { buffer: Buffer.from('attachment'), originalname: 'answer.pdf', mimetype: 'application/pdf', size: 10 },
    objectKey: '4/failed-answer.pdf',
    async uploadObject() { calls.push('upload'); },
    async verifyObject() { return true; },
    async removeObject() { calls.push('remove'); }
  }), /simulated answer update failure/);

  assert.ok(calls.includes('rollback'));
  assert.ok(calls.includes('remove'));
  assert.equal(calls.includes('commit'), false);
});

test('versioned migration preserves AI source names and sets source deletion to NULL', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sql = await fs.readFile(path.resolve(here, '../../database/migrations/2026_11_06_data_integrity_retention.sql'), 'utf8');
  assert.match(sql, /source_file_name/);
  assert.match(sql, /fk_ai_generation_jobs_file[\s\S]*?ON DELETE SET NULL/i);
  assert.match(sql, /fk_student_answers_attachment[\s\S]*?ON DELETE SET NULL/i);
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b|\bDELETE\s+FROM\b/i);
});

test('AI Studio file-state migration defaults existing files to ready without deleting records', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sql = await fs.readFile(path.resolve(here, '../../database/migrations/2026_11_07_ai_studio_file_state.sql'), 'utf8');
  assert.match(sql, /enum\('pending','ready','failed'\) NOT NULL DEFAULT 'ready'/i);
  assert.match(sql, /idx_files_owner_status_type/);
  assert.doesNotMatch(sql, /\bDROP\s+TABLE\b|\bDELETE\s+FROM\b/i);
});
