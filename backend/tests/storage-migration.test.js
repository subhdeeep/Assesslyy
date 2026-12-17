import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateLocalFileSafely } from '../src/services/local-storage-migration.service.js';
import { buildStorageReconciliationReport } from '../src/services/storage-reconciliation.service.js';
import { probeStorageBucket } from '../src/services/storage.service.js';

const row = { id: 17, owner_id: 5, original_name: 'lesson.pdf', storage_path: 'storage/lesson.pdf', mime_type: 'application/pdf' };

test('storage health reports private bucket access without exposing provider details', async () => {
  const privateResult = await probeStorageBucket({ storageClient: { storage: { getBucket: async name => ({ data: { id: name, public: false }, error: null }) } }, bucketName: 'assessly-files' });
  assert.deepEqual(privateResult, { ok: true, private: true });
  const publicResult = await probeStorageBucket({ storageClient: { storage: { getBucket: async () => ({ data: { public: true }, error: null }) } } });
  assert.deepEqual(publicResult, { ok: true, private: false });
  const unavailable = await probeStorageBucket({ storageClient: { storage: { getBucket: async () => { throw new Error('secret provider diagnostic'); } } } });
  assert.deepEqual(unavailable, { ok: false, private: false });
  assert.equal(JSON.stringify(unavailable).includes('secret provider diagnostic'), false);
});

test('local storage migration resumes from an existing matching cloud object', async () => {
  const calls = [];
  const migrated = await migrateLocalFileSafely({
    row,
    localPath: 'storage/lesson.pdf',
    async readLocal() { return Buffer.from('%PDF-same-bytes'); },
    async uploadObject() { calls.push('upload'); },
    async downloadObject(key) { calls.push(`download:${key}`); return Buffer.from('%PDF-same-bytes'); },
    async verifyObject() { calls.push('verify'); return true; },
    async updateRecord(...args) { calls.push(`update:${args[0]}`); return { affectedRows: 1 }; }
  });
  assert.equal(migrated.status, 'migrated_verified');
  assert.equal(migrated.localRetained, true);
  assert.deepEqual(calls, ['download:5/migrated-17-lesson.pdf', 'verify', 'update:supabase:5/migrated-17-lesson.pdf']);
});

test('ambiguous cloud upload is verified before the MySQL path is updated', async () => {
  const calls = [];
  const migrated = await migrateLocalFileSafely({
    row,
    localPath: 'storage/lesson.pdf',
    async readLocal() { return Buffer.from('local-pdf'); },
    async uploadObject() { calls.push('upload'); throw new Error('lost upload response'); },
    async downloadObject() {
      calls.push('download');
      if (calls.filter(value => value === 'download').length === 1) throw Object.assign(new Error('Object not found'), { status: 404 });
      return Buffer.from('local-pdf');
    },
    async verifyObject() { calls.push('verify'); return true; },
    async updateRecord() { calls.push('update'); return { affectedRows: 1 }; }
  });
  assert.equal(migrated.localRetained, true);
  assert.deepEqual(calls, ['download', 'upload', 'download', 'verify', 'update']);
});

test('mismatched or unverifiable destination never updates MySQL or deletes local source', async () => {
  let updated = false;
  await assert.rejects(migrateLocalFileSafely({
    row,
    localPath: 'storage/lesson.pdf',
    async readLocal() { return Buffer.from('local'); },
    async uploadObject() { assert.fail('existing destination must not be overwritten'); },
    async downloadObject() { return Buffer.from('different'); },
    async verifyObject() { return true; },
    async updateRecord() { updated = true; return { affectedRows: 1 }; }
  }), /differs from the local source/);
  assert.equal(updated, false);
});

test('reconciliation report identifies storage anomalies without deleting anything', () => {
  const now = Date.parse('2026-11-05T12:00:00Z');
  const report = buildStorageReconciliationReport({
    now,
    files: [
      { id: 1, owner_role: 'teacher', status: 'ready', storage_path: 'supabase:1/missing.pdf', created_at: new Date(now) },
      { id: 2, owner_role: 'student', status: 'ready', storage_path: 'supabase:2/orphan.pdf', mime_type: 'application/pdf', attachment_references: 0, created_at: new Date(now) },
      { id: 3, owner_role: 'teacher', status: 'pending', storage_path: 'supabase:3/expired.pdf', created_at: new Date(now - 3 * 60 * 60 * 1000) },
      { id: 4, owner_role: 'teacher', status: 'failed', storage_path: 'supabase:4/failed.pdf', created_at: new Date(now) },
      { id: 5, owner_role: 'teacher', status: 'ready', storage_path: 'storage/legacy.pdf', created_at: new Date(now) },
      { id: 6, owner_role: 'teacher', status: 'generated', storage_path: 'supabase:6/generated.pdf', created_at: new Date(now) },
      { id: 7, owner_role: 'teacher', status: 'cleanup_pending', storage_path: 'supabase:7/cleanup.pdf', created_at: new Date(now) },
      { id: 8, owner_role: 'teacher', status: 'deleted', storage_path: '', created_at: new Date(now) }
    ],
    objectKeys: ['1/missing.pdf', '2/orphan.pdf', '3/expired.pdf', '4/failed.pdf', '6/generated.pdf', '7/cleanup.pdf', '9/no-row.pdf'],
    missingReadyIds: [1]
  });
  assert.deepEqual(report.readyRecordsWithMissingObjects.map(file => file.id), [1]);
  assert.deepEqual(report.orphanObjects.sort(), ['1/missing.pdf', '3/expired.pdf', '4/failed.pdf', '9/no-row.pdf']);
  assert.deepEqual(report.expiredPendingUploads, [3]);
  assert.deepEqual(report.failedUploads, [4]);
  assert.deepEqual(report.unreferencedStudentAttachments.map(file => file.id), [2]);
  assert.deepEqual(report.legacyLocalFiles, [5]);
});
