import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertProductionConfiguration, createHttpsEnforcement, logOperationalError, resolveFrontendOrigin, resolveTrustedProxyHops } from '../src/utils/production-config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('production CORS requires one HTTPS origin and normalizes its trailing slash', () => {
  assert.equal(resolveFrontendOrigin({ nodeEnv: 'development', frontendUrl: '' }), 'http://localhost:5173');
  assert.equal(resolveFrontendOrigin({ nodeEnv: 'production', frontendUrl: 'https://assessly.example/' }), 'https://assessly.example');
  assert.throws(() => resolveFrontendOrigin({ nodeEnv: 'production', frontendUrl: '' }), /must be configured/);
  assert.throws(() => resolveFrontendOrigin({ nodeEnv: 'production', frontendUrl: 'http://assessly.example' }), /must use HTTPS/);
  assert.throws(() => resolveFrontendOrigin({ nodeEnv: 'production', frontendUrl: 'https://assessly.example/path' }), /only an absolute origin/);
});

test('reverse-proxy trust accepts only a bounded numeric hop count', () => {
  assert.equal(resolveTrustedProxyHops(''), 0);
  assert.equal(resolveTrustedProxyHops('1'), 1);
  assert.throws(() => resolveTrustedProxyHops('true'), /non-negative integer/);
  assert.throws(() => resolveTrustedProxyHops('6'), /between 0 and 5/);
});

test('production HTTPS guard rejects insecure requests and adds HSTS to secure responses', () => {
  const middleware = createHttpsEnforcement({ nodeEnv: 'production' });
  let statusCode = 0;
  let body;
  let nextCalls = 0;
  const headers = {};
  const response = {
    status(value) { statusCode = value; return this; },
    json(value) { body = value; return this; },
    setHeader(name, value) { headers[name] = value; }
  };
  middleware({ secure: false }, response, () => { nextCalls += 1; });
  assert.equal(statusCode, 426);
  assert.equal(body.message, 'HTTPS is required.');
  assert.equal(nextCalls, 0);
  middleware({ secure: true }, response, () => { nextCalls += 1; });
  assert.equal(headers['Strict-Transport-Security'], 'max-age=31536000');
  assert.equal(nextCalls, 1);
});

test('production configuration requires service settings and encrypted MySQL', () => {
  const base = {
    NODE_ENV: 'production', DB_HOST: 'mysql.test', DB_USER: 'assessly', DB_PASSWORD: 'test-only-password', DB_NAME: 'assessly',
    DB_SSL: 'true', JWT_SECRET: 'test-only-random-secret-that-is-longer-than-thirty-two-characters', FRONTEND_URL: 'https://assessly.test',
    SUPABASE_URL: 'https://project-id.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test-only-service-role-key', SUPABASE_STORAGE_BUCKET: 'assessly-files',
    GEMINI_API_KEY: 'test-only-gemini-api-key', SMTP_HOST: 'smtp.test', SMTP_USER: 'test-user', SMTP_PASS: 'test-password', SMTP_FROM: 'Assessly <no-reply@assessly.test>'
  };
  assert.doesNotThrow(() => assertProductionConfiguration(base));
  assert.throws(() => assertProductionConfiguration({ ...base, DB_SSL: 'false' }), /DB_SSL=true/);
  assert.throws(() => assertProductionConfiguration({ ...base, GEMINI_API_KEY: '' }), /GEMINI_API_KEY/);
  assert.throws(() => assertProductionConfiguration({ ...base, FRONTEND_URL: 'https://assessly.example.com' }), /placeholder production settings/);
  assert.throws(() => assertProductionConfiguration({ ...base, ASSESSLY_TEST_MODE: 'true' }), /ASSESSLY_TEST_MODE/);
});

test('production operational logs omit raw provider or database error details', () => {
  const oldEnv = process.env.NODE_ENV;
  const oldError = console.error;
  let line = '';
  process.env.NODE_ENV = 'production';
  console.error = value => { line = String(value); };
  try {
    logOperationalError('http_error', Object.assign(new Error('sensitive database query and parameter'), { code: 'ER_ACCESS_DENIED_ERROR' }), { path: '/api/auth/me', status: 503 });
  } finally {
    console.error = oldError;
    if (oldEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldEnv;
  }
  assert.doesNotMatch(line, /sensitive database query and parameter/);
  assert.match(line, /ER_ACCESS_DENIED_ERROR/);
});

test('free-platform migration only deactivates plans and cancels active or trial subscriptions', async () => {
  const migration = await fs.readFile(path.join(root, 'database/migrations/2026_11_05_disable_monetization.sql'), 'utf8');
  assert.match(migration, /UPDATE platform_plans SET is_active=0/i);
  assert.match(migration, /UPDATE subscriptions SET status='cancelled' WHERE status IN \('active','trialing'\)/i);
  assert.doesNotMatch(migration, /\b(DROP TABLE|TRUNCATE|DELETE FROM)\b/i);
  assert.match(migration, /Do not drop payments, subscriptions, platform_plans/i);
});

test('migration runner records checksums and never runs automatically at server startup', async () => {
  const runner = await fs.readFile(path.join(root, 'backend/scripts/migrations.js'), 'utf8');
  const server = await fs.readFile(path.join(root, 'backend/src/server.js'), 'utf8');
  assert.match(runner, /CREATE TABLE IF NOT EXISTS schema_migrations/);
  assert.match(runner, /createHash\('sha256'\)/);
  assert.match(runner, /Migration checksum changed after application/);
  assert.match(runner, /effect === 'partial'/);
  assert.match(runner, /command === 'apply' && !requestedFile/);
  assert.doesNotMatch(server, /migrations\.js|schema_migrations|runMigrations/i);
});
