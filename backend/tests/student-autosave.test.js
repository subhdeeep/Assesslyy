import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { attemptDraftKey, mergeAttemptDraft, readAttemptDraft, writeAttemptDraft } from '../../frontend/src/utils/attempt-draft.js';

function memoryStorage() {
  const items = new Map();
  return {
    getItem(key) { return items.get(key) ?? null; },
    setItem(key, value) { items.set(key, String(value)); },
    removeItem(key) { items.delete(key); }
  };
}

test('pending student answers survive refresh and merge only into the same submission questions', () => {
  const storage = memoryStorage();
  const draft = { 101: { value: 'latest typed answer', attachmentId: null, marked: false } };
  writeAttemptDraft(storage, 77, draft);
  const restored = readAttemptDraft(storage, 77);
  const merged = mergeAttemptDraft({ 101: { value: 'previously saved' }, 102: { value: 'server answer' } }, restored, [101, 102]);
  assert.equal(storage.getItem(attemptDraftKey(77)) !== null, true);
  assert.deepEqual(merged, { 101: draft[101], 102: { value: 'server answer' } });
  assert.deepEqual(mergeAttemptDraft({}, restored, [102]), {});
});

test('successful answer flush clears the session draft and malformed cache is ignored', () => {
  const storage = memoryStorage();
  writeAttemptDraft(storage, 77, { 101: { value: 'pending' } });
  assert.deepEqual(readAttemptDraft(storage, 77), { 101: { value: 'pending' } });
  writeAttemptDraft(storage, 77, {});
  assert.equal(storage.getItem(attemptDraftKey(77)), null);
  storage.setItem(attemptDraftKey(77), '{invalid');
  assert.deepEqual(readAttemptDraft(storage, 77), {});
});

test('submission endpoint returns existing terminal state without grading or notifying twice', async () => {
  const source = await readFile(new URL('../src/routes/submissions.routes.js', import.meta.url), 'utf8');
  const route = source.slice(source.indexOf("router.post('/:id/submit'"), source.indexOf("router.get('/history'"));
  assert.match(route, /WHERE s\.id=\? AND s\.student_id=\? FOR UPDATE/);
  const terminalCheck = route.indexOf("if (sub.status !== 'in_progress')");
  const grading = route.indexOf('gradeSubmission(conn, sub.id');
  const notification = route.indexOf('INSERT INTO notifications');
  assert.ok(terminalCheck >= 0 && terminalCheck < grading);
  assert.ok(terminalCheck < notification);
  assert.match(route, /alreadySubmitted: true/);
});
