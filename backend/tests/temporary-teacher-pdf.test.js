import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { uploadTeacherPdf } from '../../frontend/src/services/teacher-pdf-upload.js';
import { countReadyTeacherPdfs, selectExistingTeacherPdf } from '../../frontend/src/utils/ai-files.js';
import { cleanupTeacherPdfSafely, runTeacherPdfCleanup, scheduleTeacherPdfCleanup } from '../src/services/teacher-pdf-cleanup.service.js';
import { settleTeacherPdfAfterGeneration } from '../src/services/ai-generation-job.service.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

test('multiple sequential PDF upload sessions are allowed and each operation completes one file', async () => {
  const completed = [];
  let id = 100;
  const upload = () => uploadTeacherPdf({ name: `lesson-${id}.pdf` }, {
    async createIntent(file) { return { file: { id: id++ }, signedUrl: `signed-${file.name}` }; },
    async uploadSigned() {},
    async complete(fileId) { completed.push(fileId); return { id: fileId, status: 'ready' }; },
    async cancelPending() { assert.fail('successful upload was cancelled'); }
  });
  assert.equal((await upload()).status, 'ready');
  assert.equal((await upload()).status, 'ready');
  assert.deepEqual(completed, [100, 101]);

  const route = await fs.readFile(path.join(root, 'backend/src/routes/files.routes.js'), 'utf8');
  assert.match(route, /teacherUpload\.single\('files'\)/);
  assert.match(route, /limits:\s*\{\s*fileSize:\s*15\s*\*\s*1024\s*\*\s*1024,\s*files:\s*1\s*\}/);
  assert.match(route, /SELECT id FROM users WHERE id=\? FOR UPDATE/);
  assert.match(route, /Finish or cancel the current PDF upload before starting another/);
  assert.doesNotMatch(route, /TEACHER_PDF_LIMIT|MAX_TEACHER_FILES|five-file check/);
});

test('one selected existing verified PDF can be reused for AI generation', async () => {
  const files = [
    { id: 1, original_name: 'existing.pdf', mime_type: 'application/pdf', status: 'generated', storageVerified: true },
    { id: 2, original_name: 'other.pdf', mime_type: 'application/pdf', status: 'cleanup_pending', storageVerified: true }
  ];
  assert.equal(countReadyTeacherPdfs(files), 1);
  assert.equal(selectExistingTeacherPdf(files, 1).id, 1);
  const ai = await fs.readFile(path.join(root, 'backend/src/routes/ai.routes.js'), 'utf8');
  assert.match(ai, /requireSingleSourceFileId\(body\.sourceFileIds\)/);
  assert.match(ai, /ensureGenerationJob\(connection\.execute\.bind\(connection\)/);
  assert.match(ai, /sourceFileId: file\.id/);
  assert.match(ai, /withTemporaryPdfFromStorage/);
});

test('failed replacement keeps existing source and question review state', async () => {
  const page = await fs.readFile(path.join(root, 'frontend/src/pages/AIGeneratorPage.jsx'), 'utf8');
  const upload = page.slice(page.indexOf('const upload ='), page.indexOf('const removeSourceFile ='));
  const existingSelection = page.slice(page.indexOf('const selectExistingFile ='), page.indexOf('const generate ='));
  assert.match(upload, /const previousSource = sourceFile/);
  assert.match(upload, /setSourceFile\(uploaded\)/);
  assert.match(upload, /if \(recovered\) \{[\s\S]*?setSourceFile\(recovered\)/);
  assert.doesNotMatch(upload, /setQuestions\(\[\]\)|setSelected\(new Set\(\)\)|setSaved\(new Set\(\)\)/);
  assert.doesNotMatch(existingSelection, /setQuestions\(\[\]\)|setSelected\(new Set\(\)\)|setSaved\(new Set\(\)\)/);
  assert.match(page, /Upload another PDF/);
  assert.match(page, /sourceFileId: reviewSourceFileId/);
  assert.match(page, /setReviewSourceFileId\(sourceFile\.id\)/);
});

test('generation failure preserves current PDF, settings and previously reviewed questions', async () => {
  const page = await fs.readFile(path.join(root, 'frontend/src/pages/AIGeneratorPage.jsx'), 'utf8');
  const generate = page.slice(page.indexOf('const generate ='), page.indexOf('const updateQuestion ='));
  const failure = generate.slice(generate.indexOf('} catch (e) {'), generate.indexOf('} finally {'));
  assert.ok(failure.length > 0);
  assert.doesNotMatch(failure, /setSourceFile\(|setForm\(|setQuestions\(|setSelected\(|setSaved\(/);
  assert.match(failure, /generationJobId/);
  assert.match(failure, /setGenerationFeedback\(\{ type: 'error'/);
});

test('cross cancels an active upload or only clears selection after upload', async () => {
  const page = await fs.readFile(path.join(root, 'frontend/src/pages/AIGeneratorPage.jsx'), 'utf8');
  const handler = page.slice(page.indexOf('const removeSourceFile ='), page.indexOf('const deleteSourceFile ='));
  assert.match(handler, /uploadControllerRef\.current\?\.abort\(\)/);
  assert.match(handler, /clearTeacherPdfSelection\(sessionStorage, setSourceFile\)/);
  assert.doesNotMatch(handler, /api\.delete\(/);
});

test('cleanup scheduling refuses active or failed jobs before changing file state', async () => {
  for (const protection of ['active', 'failed']) {
    const calls = [];
    const connection = {
      async beginTransaction() { calls.push('begin'); },
      async rollback() { calls.push('rollback'); },
      async commit() { calls.push('commit'); },
      async execute(sql) {
        if (/SELECT f\.id,f\.status/.test(sql)) return [[{ id: 7, status: 'generated', storage_path: 'supabase:t/7.pdf', mime_type: 'application/pdf', owner_role: 'teacher' }]];
        if (/status IN \('queued','processing'\)/.test(sql)) return [protection === 'active' ? [{ id: 44 }] : []];
        if (/ORDER BY created_at DESC/.test(sql)) return [protection === 'failed' ? [{ status: 'failed' }] : []];
        return [{ affectedRows: 1 }];
      }
    };
    await assert.rejects(scheduleTeacherPdfCleanup({ connection, fileId: 7, ownerId: 9 }), { status: 409 });
    assert.equal(calls.includes('commit'), false);
    assert.equal(calls.includes('rollback'), true);
  }
});

test('cleanup verifies delayed teacher source, backs it up, removes object, and tombstones row', async () => {
  const calls = [];
  const connection = {
    async beginTransaction() { calls.push('begin'); },
    async commit() { calls.push('commit'); },
    async rollback() { calls.push('rollback'); },
    async execute(sql) {
      if (/SELECT f\.id,f\.owner_id,f\.original_name/.test(sql)) return [[{
        id: 8, owner_id: 3, original_name: 'unit.pdf', storage_path: 'supabase:3/unit.pdf',
        mime_type: 'application/pdf', status: 'cleanup_pending', cleanup_after: new Date(0), owner_role: 'teacher'
      }]];
      if (/FROM student_answers/.test(sql)) return [[]];
      if (/status IN \('queued','processing'\)/.test(sql)) return [[]];
      if (/ORDER BY created_at DESC/.test(sql)) return [[{ status: 'completed' }]];
      if (/SET status='deleted'/.test(sql)) calls.push('tombstone');
      return [{ affectedRows: 1 }];
    }
  };
  const result = await cleanupTeacherPdfSafely({
    connection, fileId: 8, ownerId: 3, now: Date.now(),
    async verifyObject(key) { calls.push(`verify:${key}`); return true; },
    async downloadObject(key) { calls.push(`backup:${key}`); return Buffer.from('%PDF-verified'); },
    async removeObject(key) { calls.push(`remove:${key}`); },
    async restoreObject() { calls.push('restore'); }
  });
  assert.equal(result.deleted, true);
  assert.deepEqual(calls, ['begin', 'verify:3/unit.pdf', 'backup:3/unit.pdf', 'remove:3/unit.pdf', 'tombstone', 'commit']);
});

test('cleanup protects active AI jobs and student attachments', async () => {
  for (const protectedBy of ['attachment', 'active']) {
    const calls = [];
    const connection = {
      async beginTransaction() {}, async commit() {}, async rollback() {},
      async execute(sql) {
        if (/SELECT f\.id,f\.owner_id,f\.original_name/.test(sql)) return [[{
          id: 9, owner_id: 3, original_name: 'unit.pdf', storage_path: 'supabase:3/unit.pdf',
          mime_type: 'application/pdf', status: 'cleanup_pending', cleanup_after: new Date(0), owner_role: 'teacher'
        }]];
        if (/FROM student_answers/.test(sql)) return [protectedBy === 'attachment' ? [{ id: 19 }] : []];
        if (/status IN \('queued','processing'\)/.test(sql)) return [protectedBy === 'active' ? [{ id: 45 }] : []];
        if (/ORDER BY created_at DESC/.test(sql)) return [[]];
        return [{ affectedRows: 1 }];
      }
    };
    const result = await cleanupTeacherPdfSafely({
      connection, fileId: 9, ownerId: 3, now: Date.now(),
      async verifyObject() { calls.push('verify'); return true; },
      async downloadObject() { calls.push('download'); },
      async removeObject() { calls.push('remove'); }, async restoreObject() {}
    });
    assert.equal(result.protected, true);
    assert.deepEqual(calls, []);
  }
});

test('cleanup worker reconciles interrupted processing rows after restart without touching active jobs', async () => {
  const statements = [];
  await runTeacherPdfCleanup({
    async query(sql) { statements.push(sql); return []; },
    pool: { async getConnection() { assert.fail('no due cleanup rows expected'); } },
    async verifyObject() { return true; }, async downloadObject() {}, async removeObject() {}, async restoreObject() {}
  });
  assert.match(statements[0], /f\.status=IF\(latest\.latest_status='completed','generated','ready'\)/);
  assert.match(statements[0], /active_job\.status IN \('queued','processing'\)/);
  assert.match(statements[1], /f\.status='cleanup_pending'/);
});

test('successful generation schedules cleanup only after a completed job is persisted; failed jobs stay retryable', async () => {
  for (const jobStatus of ['completed', 'failed']) {
    const statements = [];
    await settleTeacherPdfAfterGeneration(async (sql, params) => {
      statements.push({ sql, params });
      if (/SELECT status FROM ai_generation_jobs/.test(sql)) return [[{ status: jobStatus }]];
      return [{ affectedRows: 1 }];
    }, 12, 5);
    assert.match(statements[0].sql, /SELECT status FROM ai_generation_jobs/);
    if (jobStatus === 'completed') {
      assert.match(statements[1].sql, /DATE_ADD\(NOW\(\), INTERVAL \? SECOND\)/);
      assert.equal(statements[1].params[0], 'generated');
      assert.equal(statements[1].params[1], 7 * 24 * 60 * 60);
    } else {
      assert.equal(statements[1].params[0], 'ready');
      assert.equal(statements[1].params[1], null);
    }
  }
});

test('saving approved questions preserves source lifecycle and AI history; upload cancellation stays explicit', async () => {
  const ai = await fs.readFile(path.join(root, 'backend/src/routes/ai.routes.js'), 'utf8');
  const save = ai.slice(ai.indexOf("router.post('/save-to-bank'"));
  assert.match(save, /sourceFileId/);
  assert.match(save, /f\.status='saved'/);
  assert.match(save, /f\.cleanup_after=DATE_ADD\(NOW\(\), INTERVAL 7 DAY\)/);
  assert.match(save, /FROM ai_generation_jobs j WHERE j\.source_file_id=f\.id/);
  assert.match(ai, /LEFT JOIN files f ON f\.id=j\.source_file_id AND f\.owner_id=j\.user_id AND f\.status<>'deleted'/);

  const migration = await fs.readFile(path.join(root, 'database/migrations/2026_11_09_temporary_teacher_pdf_lifecycle.sql'), 'utf8');
  assert.match(migration, /cleanup_after/);
  assert.match(migration, /cleanup_pending/);
  assert.match(migration, /idx_files_cleanup_due/);
  assert.doesNotMatch(migration, /DROP\s+TABLE|DELETE\s+FROM|TRUNCATE/i);
});
