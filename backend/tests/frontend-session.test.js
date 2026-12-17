import test from 'node:test';
import assert from 'node:assert/strict';
import { clearAssesslySession } from '../../frontend/src/utils/client-session.js';

test('error recovery clears only Assessly authentication session keys', () => {
  const values = new Map([
    ['assesslyToken', 'token'],
    ['assesslyUser', 'user'],
    ['assessly.lastActivity', 'time'],
    ['assesslyPendingJoin', '/join/abc'],
    ['theme', 'dark'],
    ['assessly.ai-selected-file-id', '17']
  ]);
  const storage = { removeItem: key => values.delete(key) };

  clearAssesslySession(storage);

  assert.equal(values.has('assesslyToken'), false);
  assert.equal(values.has('assesslyUser'), false);
  assert.equal(values.has('assessly.lastActivity'), false);
  assert.equal(values.has('assesslyPendingJoin'), false);
  assert.equal(values.get('theme'), 'dark');
  assert.equal(values.get('assessly.ai-selected-file-id'), '17');
});
