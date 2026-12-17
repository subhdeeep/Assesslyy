import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireSchedulerLock } from '../src/services/scheduler-lock.service.js';

test('scheduler lock prevents a second application instance from running scheduled work', async () => {
  const calls = [];
  const connection = { execute: async (...args) => { calls.push(args); return [[{ acquired: 0 }]]; } };
  assert.equal(await acquireSchedulerLock(connection), null);
  assert.equal(calls.length, 1);
});

test('scheduler lock is released on its owning database connection', async () => {
  const calls = [];
  const connection = { execute: async (...args) => {
    calls.push(args);
    return [[{ [args[0].includes('GET_LOCK') ? 'acquired' : 'released']: 1 }]];
  } };
  const release = await acquireSchedulerLock(connection);
  assert.equal(typeof release, 'function');
  assert.equal(await release(), true);
  assert.equal(calls.length, 2);
  assert.match(calls[1][0], /RELEASE_LOCK/);
});
