import test from 'node:test';
import assert from 'node:assert/strict';
import { submitAssessmentWithRetry } from '../../frontend/src/utils/submit-with-retry.js';

test('submission retry checks server state and uses bounded exponential backoff', async () => {
  let calls = 0;
  const waits = [];
  const result = await submitAssessmentWithRetry({
    submissionId: 8,
    flushAnswers: async () => {},
    submit: async () => {
      calls += 1;
      if (calls < 3) throw new Error('temporary network failure');
      return { ok: true };
    },
    readState: async () => ({ status: 'in_progress' }),
    waitFn: async milliseconds => waits.push(milliseconds),
    maxAttempts: 3,
    baseDelayMs: 100
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [100, 200]);
});

test('submission recovery checks the server before retrying a lost response', async () => {
  let calls = 0;
  const result = await submitAssessmentWithRetry({
    submissionId: 9,
    flushAnswers: async () => {},
    submit: async () => { calls += 1; throw new Error('response lost'); },
    readState: async () => ({ status: 'evaluating' }),
    waitFn: async () => assert.fail('completed submission should not be retried')
  });
  assert.equal(result.alreadySubmitted, true);
  assert.equal(result.status, 'evaluating');
  assert.equal(calls, 1);
});

test('failed answer flush never starts a submission request', async () => {
  let submitted = false;
  await assert.rejects(submitAssessmentWithRetry({
    submissionId: 10,
    flushAnswers: async () => { throw new Error('answer save failed'); },
    submit: async () => { submitted = true; },
    readState: async () => ({ status: 'in_progress' })
  }), /answer save failed/);
  assert.equal(submitted, false);
});

test('automatic submission proceeds if the final answer flush fails at expiry', async () => {
  let submitted = false;
  const result = await submitAssessmentWithRetry({
    submissionId: 4,
    flushAnswers: async () => { throw new Error('deadline passed'); },
    submit: async () => { submitted = true; return { ok: true, autoSubmitted: true }; },
    readState: async () => ({ status: 'in_progress' }),
    submitAfterFlushFailure: true
  });
  assert.equal(submitted, true);
  assert.equal(result.autoSubmitted, true);
});

test('non-retryable submission errors stop without repeating the request', async () => {
  let calls = 0;
  let stateChecks = 0;
  await assert.rejects(submitAssessmentWithRetry({
    submissionId: 11,
    flushAnswers: async () => {},
    submit: async () => { calls += 1; throw Object.assign(new Error('not allowed'), { status: 403 }); },
    readState: async () => { stateChecks += 1; return { status: 'in_progress' }; },
    waitFn: async () => assert.fail('403 should not retry')
  }), /not allowed/);
  assert.equal(calls, 1);
  assert.equal(stateChecks, 0);
});
