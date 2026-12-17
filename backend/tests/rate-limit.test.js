import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from '../src/utils/rate-limit.js';

function invoke(middleware, { method = 'POST', baseUrl = '', path = '/api/test', ip = '192.0.2.1' } = {}) {
  const state = { status: 200, body: null, headers: {}, nextCalled: false };
  const res = {
    setHeader(name, value) { state.headers[name] = value; },
    status(code) { state.status = code; return this; },
    json(body) { state.body = body; return this; }
  };
  middleware({ method, baseUrl, path, ip, socket: { remoteAddress: ip } }, res, () => { state.nextCalled = true; });
  return state;
}

test('rate limiter blocks requests after the configured threshold', () => {
  const limiter = createRateLimiter({ max: 2, windowMs: 60_000 });
  assert.equal(invoke(limiter).status, 200);
  assert.equal(invoke(limiter).status, 200);
  const blocked = invoke(limiter);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.message, 'Too many requests. Please try again shortly.');
  assert.ok(Number(blocked.headers['Retry-After']) >= 1);
});

test('router-mounted API paths are rate limited', () => {
  const limiter = createRateLimiter({ max: 1, windowMs: 60_000 });
  assert.equal(invoke(limiter, { baseUrl: '/api/auth', path: '/signin' }).status, 200);
  assert.equal(invoke(limiter, { baseUrl: '/api/auth', path: '/signin' }).status, 429);
});

test('non-API and CORS preflight requests bypass the API limiter', () => {
  const limiter = createRateLimiter({ max: 1, windowMs: 60_000 });
  assert.equal(invoke(limiter, { path: '/health' }).nextCalled, true);
  assert.equal(invoke(limiter, { method: 'OPTIONS' }).nextCalled, true);
});

test('rate limiter bounds its in-memory key store', () => {
  const limiter = createRateLimiter({ max: 5, maxEntries: 3, windowMs: 60_000 });
  for (let i = 0; i < 20; i += 1) {
    const result = invoke(limiter, { ip: `192.0.2.${i + 1}` });
    assert.equal(result.status, 200);
    assert.ok(limiter.getStoreSize() <= 3);
  }
  assert.equal(invoke(limiter, { ip: '198.51.100.9' }).status, 200);
  assert.ok(limiter.getStoreSize() <= 3);
});
