import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  GEMINI_SDK_VERSION,
  classifyGeminiError,
  createGeminiQuestionGenerator,
  geminiErrorDiagnostics,
  logGeminiDiagnostic,
  parseGeminiJson,
  responseText,
  sanitizeGeminiError,
  withGeminiRetries
} from '../src/services/gemini-reliability.service.js';
import { sanitizeGeminiError as sanitizeGeminiErrorFromAiService } from '../src/services/ai.service.js';
import {
  claimGenerationJob,
  cancelClaimedGenerationJob,
  completeClaimedGenerationJob,
  ensureGenerationJob,
  failClaimedGenerationJob,
  heartbeatGenerationJob,
  withTemporaryPdfFromStorage
} from '../src/services/ai-generation-job.service.js';

const questionResponse = { text: JSON.stringify({ questions: [{ type: 'short_answer', question: 'Explain the main idea.', marks: 1 }] }) };

function makeMockClient({ upload, status, generateContent, remove } = {}) {
  const calls = { uploads: [], statuses: [], generations: [], removals: [] };
  const client = {
    files: {
      async upload(args) { calls.uploads.push(args); return upload || { name: 'files/mock-1', uri: 'https://file.invalid/mock-1', mimeType: 'application/pdf', state: 'ACTIVE' }; },
      async get(args) { calls.statuses.push(args); return status || { name: 'files/mock-1', uri: 'https://file.invalid/mock-1', mimeType: 'application/pdf', state: 'ACTIVE' }; },
      async delete(args) { calls.removals.push(args); if (remove) return remove(args); return {}; }
    },
    models: {
      async generateContent(args) { calls.generations.push(args); return generateContent ? generateContent(args) : questionResponse; }
    }
  };
  return { client, calls };
}

function createGenerator(client, overrides = {}) {
  return createGeminiQuestionGenerator({
    client,
    models: ['configured-primary', 'configured-fallback'],
    sleepFn: async () => {},
    randomFn: () => 0,
    retryBaseDelayMs: 0,
    ...overrides
  });
}

const request = { filePath: 'mock.pdf', originalName: 'lesson.pdf', number: 1, questionType: 'short_answer' };

test('Gemini errors are classified into the requested HTTP groups', () => {
  assert.equal(classifyGeminiError(Object.assign(new Error('bad prompt'), { status: 400 })).kind, 'invalid_request');
  assert.equal(classifyGeminiError(Object.assign(new Error('forbidden'), { status: 403 })).kind, 'permissions');
  assert.equal(classifyGeminiError(Object.assign(new Error('models/configured-primary not found'), { status: 404 }), 'generation').kind, 'model_unavailable');
  assert.equal(classifyGeminiError(Object.assign(new Error('models/configured-primary not found'), { status: 404 }), 'question_generation').kind, 'model_unavailable');
  assert.equal(classifyGeminiError(Object.assign(new Error('files/mock-1 not found'), { status: 404 }), 'generation').fallbackEligible, false);
  assert.equal(classifyGeminiError(Object.assign(new Error('Quota exceeded for requests per project per day'), { status: 429 })).kind, 'project_quota');
  assert.equal(classifyGeminiError(Object.assign(new Error('Model rate limit: requests per minute'), { status: 429 })).kind, 'model_rate_limit');
  assert.equal(classifyGeminiError(Object.assign(new Error('Quota exceeded for requests per minute'), { status: 429 })).fallbackEligible, false);
  assert.equal(classifyGeminiError(Object.assign(new Error('Model unavailable due to high demand'), { status: 503 })).fallbackEligible, true);
  assert.equal(classifyGeminiError(Object.assign(new Error('Regional service outage'), { status: 503 })).fallbackEligible, false);
});

test('Gemini status and nested network errors retain distinct classifications', () => {
  assert.equal(classifyGeminiError(Object.assign(new Error('unauthorized'), { status: 401 })).kind, 'authentication');
  const upstreamAuth = sanitizeGeminiError(Object.assign(new Error('bad provider key'), { status: 401 }));
  assert.equal(upstreamAuth.kind, 'authentication');
  assert.equal(upstreamAuth.status, 502);
  assert.equal(classifyGeminiError(Object.assign(new Error('timeout'), { status: 408 })).kind, 'request_timeout');
  assert.equal(classifyGeminiError(Object.assign(new Error('internal'), { status: 500 })).kind, 'internal_error');
  assert.equal(classifyGeminiError(Object.assign(new Error('bad gateway'), { status: 502 })).kind, 'upstream_error');
  assert.equal(classifyGeminiError(Object.assign(new Error('unavailable'), { status: 503 })).kind, 'service_unavailable');
  assert.equal(classifyGeminiError(Object.assign(new Error('gateway timeout'), { status: 504 })).kind, 'gateway_timeout');
  assert.equal(classifyGeminiError(Object.assign(new Error('fetch failed', { cause: Object.assign(new Error('lookup failed'), { code: 'ENOTFOUND' }) }))).kind, 'network_dns');
  assert.equal(classifyGeminiError(Object.assign(new Error('fetch failed', { cause: Object.assign(new Error('socket reset'), { code: 'ECONNRESET' }) }))).kind, 'network_error');
});

test('structured Gemini diagnostics retain provider details while redacting credentials and URLs', () => {
  const cause = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
  const error = Object.assign(new Error('upstream returned 502 at https://generativelanguage.googleapis.com/path?key=AIza1234567890abcdefghijklmnop Bearer abc.def.ghi'), {
    status: 502, code: 'UPSTREAM_FAILURE', cause,
    geminiDiagnostic: { stage: 'question_generation', model: 'configured-primary', retryAttempt: 2, fallbackAttempted: true }
  });
  const details = geminiErrorDiagnostics(error, { jobId: '5d3445af-8aa7-44f3-8b4c-af26e742d28d' });
  assert.equal(details.status, 502);
  assert.equal(details.kind, 'upstream_error');
  assert.equal(details.networkCode, 'ECONNRESET');
  assert.equal(details.model, 'configured-primary');
  assert.equal(details.jobId, '5d3445af-8aa7-44f3-8b4c-af26e742d28d');
  assert.equal(details.retryAttempt, 2);
  assert.equal(details.fallbackAttempted, true);
  assert.match(details.message, /502/);
  assert.doesNotMatch(JSON.stringify(details), /AIza|abc\.def\.ghi|generativelanguage\.googleapis\.com/);

  let logged;
  logGeminiDiagnostic(error, { jobId: details.jobId }, (...args) => { logged = args; });
  assert.equal(logged[0], '[AI] Gemini diagnostic');
  assert.equal(JSON.parse(logged[1]).status, 502);
});

test('invalid-argument diagnostics include sanitized provider reason, SDK version, and request schema summary', () => {
  const error = Object.assign(new Error('Request contains an invalid argument.'), {
    status: 400,
    error: {
      code: 400,
      status: 'INVALID_ARGUMENT',
      message: 'Request contains an invalid argument.',
      details: [{
        reason: 'SCHEMA_VALIDATION_FAILED', field: 'generationConfig.responseSchema',
        metadata: { method: 'models.generateContent', api_key: 'must-not-log', quota_metric: 'safe-quota-metric', user_id: 'private-user' }
      }]
    },
    geminiDiagnostic: {
      stage: 'question_generation', model: 'gemini-3.8-flash', retryAttempt: 1,
      requestConfig: {
        sdkVersion: '2.26.0', configFields: ['responseMimeType', 'responseSchema', 'thinkingConfig'],
        responseMimeType: 'application/json', thinkingLevel: 'LOW', clientAbortSignalIncluded: false,
        pdfInputIncluded: true, questionTypes: ['mcq'],
        responseSchema: { rootType: 'object', rootProperties: ['questions'], questionCountMin: '1', questionCountMax: '1', questionItemType: 'object', questionTypeAlternatives: 0, hasNestedAnswerAlternatives: false }
      }
    }
  });
  const diagnostic = geminiErrorDiagnostics(error);
  assert.equal(diagnostic.status, 400);
  assert.equal(diagnostic.kind, 'invalid_request');
  assert.equal(diagnostic.sdkVersion, '2.26.0');
  assert.equal(diagnostic.providerDetails[0].reason, 'SCHEMA_VALIDATION_FAILED');
  assert.equal(diagnostic.providerDetails[0].metadata.method, 'models.generateContent');
  assert.equal(diagnostic.providerDetails[0].metadata.quota_metric, 'safe-quota-metric');
  assert.match(JSON.stringify(diagnostic.requestConfig.responseSchema), /questionCountMin/);
  assert.doesNotMatch(JSON.stringify(diagnostic), /must-not-log|private-user|api_key|user_id/);
});

test('Gemini retries honor Retry-After while preserving bounded retry count', async () => {
  const delays = [];
  let calls = 0;
  const failure = Object.assign(new Error('temporary upstream error'), { status: 502, headers: { 'retry-after': '2' } });
  await assert.rejects(withGeminiRetries(async () => {
    calls += 1;
    throw failure;
  }, { attempts: 2, baseDelayMs: 10, randomFn: () => 0, sleepFn: async delay => delays.push(delay), phase: 'question_generation' }), { status: 502 });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [2000]);
});

test('Gemini response parsing handles JSON fences and rejects invalid or truncated JSON safely', () => {
  assert.deepEqual(parseGeminiJson('```json\n{"questions":[]}\n```'), { questions: [] });
  for (const response of ['', '{"questions":[', '```json\n{"questions":[']) {
    assert.throws(() => parseGeminiJson(response), error => error.code === 'GEMINI_INVALID_RESPONSE');
  }
  assert.equal(responseText({ candidates: [{ content: { parts: [{ thought: true, text: 'ignore' }, { text: '{"ok":true}' }] } }] }), '{"ok":true}');
});

test('Gemini 3.8 503 retries are bounded and a fenced Gemini 3.6 MCQ is normalized', async () => {
  const validFallback = '```json\n' + JSON.stringify({ questions: [{
    type: 'mcq', question_text: 'Which answer is correct?', options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
    correct_answer: 'B', marks: 2, explanation: 'Beta follows from the source.'
  }] }) + '\n```';
  const { client, calls } = makeMockClient({
    generateContent: async ({ model }) => {
      if (model === 'gemini-3.8-flash') throw Object.assign(new Error('This model is currently experiencing high demand.'), { status: 503, code: 'UNAVAILABLE' });
      return { text: validFallback };
    }
  });
  const successLogs = [];
  const generator = createGeminiQuestionGenerator({
    client,
    models: ['gemini-3.8-flash', 'gemini-3.6-flash'],
    sleepFn: async () => {}, randomFn: () => 0, retryBaseDelayMs: 0,
    logger: { info: (...args) => successLogs.push(args) }
  });
  const result = await generator.generateQuestionsFromPdf({ ...request, questionType: 'mcq' });
  assert.equal(result.model, 'gemini-3.6-flash');
  assert.equal(result.questions[0].question, 'Which answer is correct?');
  assert.equal(result.questions[0].correctAnswer, 'Beta');
  assert.deepEqual(calls.generations.map(call => call.model), ['gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.6-flash']);
  const itemSchema = calls.generations[2].config.responseSchema.properties.questions.items;
  assert.deepEqual(calls.generations[0].config.responseSchema, calls.generations[2].config.responseSchema);
  assert.deepEqual(itemSchema.required, ['type', 'question_text', 'marks', 'options', 'correct_answer']);
  assert.equal(itemSchema.properties.correct_answer.type, 'string');
  assert.equal(itemSchema.properties.marks.type, 'number');
  assert.equal(itemSchema.properties.marks.minimum, 1);
  assert.ok(itemSchema.required.includes('marks'));
  assert.equal(itemSchema.properties.options.minItems, '4');
  assert.equal(itemSchema.properties.options.maxItems, '4');
  assert.equal(Object.hasOwn(itemSchema, 'additionalProperties'), false);
  assert.equal(successLogs[0][0], '[AI] Gemini generation succeeded');
  const successDiagnostic = JSON.parse(successLogs[0][1]);
  assert.equal(successDiagnostic.fallbackAttempted, true);
  assert.equal(successDiagnostic.model, 'gemini-3.6-flash');
  assert.equal(successDiagnostic.modelAttempts[0].status, 503);
});

test('application validation errors include specific safe missing-field diagnostics and are not retried', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async () => ({ text: JSON.stringify({ questions: [{ type: 'mcq', question_text: 'Choose one.', marks: 1, options: ['A', 'B', 'C', 'D'] }] }) })
  });
  const generator = createGenerator(client);
  await assert.rejects(generator.generateQuestionsFromPdf({ ...request, questionType: 'mcq' }), error => {
    assert.equal(error.code, 'GEMINI_QUESTION_VALIDATION');
    assert.equal(error.validation.code, 'MISSING_CORRECT_ANSWER');
    assert.deepEqual(error.validation.missingFields, ['correct_answer']);
    const diagnostics = geminiErrorDiagnostics(error);
    assert.equal(diagnostics.validationCode, 'MISSING_CORRECT_ANSWER');
    assert.deepEqual(diagnostics.missingFields, ['correct_answer']);
    const safeError = sanitizeGeminiError(error, 'generation');
    assert.match(safeError.message, /missing the required correct_answer field/);
    return true;
  });
  assert.equal(calls.generations.length, 1);
});

test('HTTP 400 invalid arguments are not retried or resent to fallback models', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async () => {
      throw Object.assign(new Error('Request contains an invalid argument.'), { status: 400, code: 'INVALID_ARGUMENT' });
    }
  });
  await assert.rejects(createGenerator(client).generateQuestionsFromPdf(request), error => {
    assert.equal(error.status, 400);
    assert.equal(error.geminiDiagnostic.retryAttempt, 1);
    assert.equal(error.geminiDiagnostic.fallbackAttempted, false);
    assert.equal(error.geminiDiagnostic.modelAttempts.length, 1);
    const attempt = error.geminiDiagnostic.modelAttempts[0];
    assert.equal(attempt.status, 400);
    assert.equal(attempt.kind, 'invalid_request');
    assert.equal(attempt.requestConfig.sdkVersion, GEMINI_SDK_VERSION);
    assert.equal(attempt.requestConfig.pdfInputIncluded, true);
    assert.deepEqual(attempt.requestConfig.configFields, ['responseMimeType', 'responseSchema', 'thinkingConfig']);
    return true;
  });
  assert.equal(calls.generations.length, 1);
  assert.deepEqual(calls.generations.map(call => call.model), ['configured-primary']);
});

test('a fallback validation error is shown specifically while retaining the primary 503 diagnostics', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async ({ model }) => {
      if (model === 'configured-primary') throw Object.assign(new Error('This model is experiencing high demand.'), { status: 503 });
      return { text: JSON.stringify({ questions: [{ type: 'mcq', question_text: 'Choose one.', marks: 1, options: ['A', 'B', 'C', 'D'] }] }) };
    }
  });
  const generator = createGenerator(client);
  await assert.rejects(generator.generateQuestionsFromPdf({ ...request, questionType: 'mcq' }), error => {
    assert.equal(error.validation.code, 'MISSING_CORRECT_ANSWER');
    assert.equal(error.geminiDiagnostic.modelAttempts[0].status, 503);
    assert.equal(error.geminiDiagnostic.modelAttempts[1].validationCode, 'MISSING_CORRECT_ANSWER');
    assert.deepEqual(error.geminiDiagnostic.modelAttempts[1].missingFields, ['correct_answer']);
    return true;
  });
  assert.deepEqual(calls.generations.map(call => call.model), ['configured-primary', 'configured-primary', 'configured-fallback']);
});

test('mixed output uses per-type schemas and normalizes objective and subjective questions', async () => {
  const response = { text: JSON.stringify({ questions: [
    { type: 'mcq', question_text: 'Choose one.', options: ['A1', 'A2', 'A3', 'A4'], correct_answer: 'A', marks: 2 },
    { type: 'short_answer', question_text: 'Explain this concept.', marks: 3 },
    { type: 'multiple_select', question_text: 'Choose all.', marks: 2, options: ['B1', 'B2', 'B3', 'B4'], correct_answer: ['B2', 'B4'] },
    { type: 'long_answer', question_text: 'Discuss this topic.', marks: 5 },
    { type: 'true_false', question_text: 'This statement is true.', marks: 1, correct_answer: true },
    { type: 'coding', question_text: 'Write a program that sorts a list.', marks: 3 },
    { type: 'fill_blank', question_text: 'Water freezes at ___ degrees.', marks: 1, correct_answer: '0', accepted_alternatives: ['zero'] }
  ] }) };
  const { client, calls } = makeMockClient({ generateContent: async () => response });
  const generator = createGeminiQuestionGenerator({ client, models: ['configured-model'], sleepFn: async () => {} });
  const result = await generator.generateQuestionsFromPdf({ ...request, number: 7, questionType: 'mixed' });
  assert.deepEqual(result.questions.map(question => question.type), ['mcq', 'short_answer', 'multiple_select', 'long_answer', 'true_false', 'coding', 'fill_blank']);
  assert.equal(result.questions[0].correctAnswer, 'A1');
  assert.equal(result.questions[2].correctAnswer, 'B2 || B4');
  assert.equal(result.questions[4].correctAnswer, 'True');
  assert.equal(result.questions[5].correctAnswer, '');
  assert.equal(result.questions[6].correctAnswer, '0 || zero');
  const itemSchema = calls.generations[0].config.responseSchema.properties.questions.items;
  assert.equal(itemSchema.anyOf.length, 7);
  const codingSchema = itemSchema.anyOf.find(schema => schema.properties.type.enum[0] === 'coding');
  assert.equal(codingSchema.properties.correct_answer, undefined);
});

test('truncated Gemini JSON is not retried or sent to another configured model', async () => {
  const { client, calls } = makeMockClient({ generateContent: async () => ({ text: '{"questions":[' }) });
  await assert.rejects(createGenerator(client).generateQuestionsFromPdf({ ...request, questionType: 'mcq' }), { code: 'GEMINI_INVALID_RESPONSE' });
  assert.equal(calls.generations.length, 1);
});

test('invalid requests retain provider details internally, remain sanitized for public storage, and delete the remote file', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async () => { throw Object.assign(new Error('private diagnostic detail'), { status: 400 }); }
  });
  await assert.rejects(createGenerator(client).generateQuestionsFromPdf(request), error => {
    assert.equal(error.status, 400);
    assert.match(error.message, /private diagnostic detail/);
    const safeError = sanitizeGeminiError(error, 'generation');
    assert.match(safeError.message, /rejected the request/);
    assert.doesNotMatch(safeError.message, /private diagnostic detail/);
    return true;
  });
  assert.equal(calls.generations.length, 1);
  assert.deepEqual(calls.removals, [{ name: 'files/mock-1' }]);
});

test('project-wide quota exhaustion does not retry or switch models', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async () => { throw Object.assign(new Error('Quota exceeded for this project per day'), { status: 429 }); }
  });
  await assert.rejects(createGenerator(client).generateQuestionsFromPdf(request), { status: 429, kind: 'project_quota' });
  assert.equal(calls.generations.length, 1);
  assert.equal(calls.generations[0].model, 'configured-primary');
  assert.equal(calls.removals.length, 1);
});

test('model-scoped rate limits retry a bounded number of times then use configured fallback', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async ({ model }) => {
      if (model === 'configured-primary') throw Object.assign(new Error('Rate limit for model configured-primary per minute'), { status: 429 });
      return questionResponse;
    }
  });
  const result = await createGenerator(client).generateQuestionsFromPdf(request);
  assert.equal(result.model, 'configured-fallback');
  assert.deepEqual(calls.generations.map(call => call.model), ['configured-primary', 'configured-primary', 'configured-fallback']);
  assert.equal(calls.removals.length, 1);
});

test('model-not-found error switches to fallback without retrying the unavailable model', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async ({ model }) => {
      if (model === 'configured-primary') throw Object.assign(new Error('models/configured-primary not found'), { status: 404 });
      return questionResponse;
    }
  });
  const result = await createGenerator(client).generateQuestionsFromPdf(request);
  assert.equal(result.model, 'configured-fallback');
  assert.deepEqual(calls.generations.map(call => call.model), ['configured-primary', 'configured-fallback']);
});

test('all configured models failing preserves the primary error and records safe fallback diagnostics', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async ({ model }) => {
      if (model === 'configured-primary') throw Object.assign(new Error('models/configured-primary not found'), { status: 404 });
      throw Object.assign(new Error('fallback was denied'), { status: 403 });
    }
  });
  await assert.rejects(createGenerator(client).generateQuestionsFromPdf(request), error => {
    assert.equal(error.status, 404);
    assert.match(error.message, /configured-primary not found/);
    assert.equal(error.geminiDiagnostic.fallbackAttempted, true);
    assert.deepEqual(error.geminiDiagnostic.modelAttempts.map(item => item.status), [404, 403]);
    return true;
  });
  assert.deepEqual(calls.generations.map(call => call.model), ['configured-primary', 'configured-fallback']);
});

test('Gemini generator preserves the original upstream error for diagnostics', async () => {
  const providerError = Object.assign(new Error('Gemini upstream said overloaded in region'), { status: 502, code: 'UPSTREAM_FAILURE' });
  const { client } = makeMockClient({ generateContent: async () => { throw providerError; } });
  await assert.rejects(createGenerator(client).generateQuestionsFromPdf(request), error => {
    assert.equal(error, providerError);
    assert.equal(error.status, 502);
    assert.equal(error.kind, 'upstream_error');
    assert.equal(error.geminiDiagnostic.stage, 'question_generation');
    assert.equal(error.geminiDiagnostic.model, 'configured-primary');
    return true;
  });
});

test('403 permission failures do not trigger retries or model fallback', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async () => { throw Object.assign(new Error('denied'), { status: 403 }); }
  });
  await assert.rejects(createGenerator(client).generateQuestionsFromPdf(request), { status: 403 });
  assert.equal(calls.generations.length, 1);
  assert.equal(calls.removals.length, 1);
});

test('temporary model-specific unavailability uses fallback after bounded retries', async () => {
  const { client, calls } = makeMockClient({
    generateContent: async ({ model }) => {
      if (model === 'configured-primary') throw Object.assign(new Error('Model unavailable due to high demand'), { status: 503 });
      return questionResponse;
    }
  });
  const result = await createGenerator(client).generateQuestionsFromPdf(request);
  assert.equal(result.model, 'configured-fallback');
  assert.equal(calls.generations.length, 3);
});

test('failed Gemini Files processing deletes the created remote resource', async () => {
  const { client, calls } = makeMockClient({
    upload: { name: 'files/mock-1', uri: 'https://file.invalid/mock-1', mimeType: 'application/pdf', state: 'PROCESSING' },
    status: { name: 'files/mock-1', state: 'FAILED' }
  });
  await assert.rejects(createGenerator(client).generateQuestionsFromPdf(request), { status: 422, code: 'GEMINI_PDF_PROCESSING_FAILED' });
  assert.deepEqual(calls.removals, [{ name: 'files/mock-1' }]);
  assert.equal(calls.generations.length, 0);
});

test('Supabase object key and temporary PDF cleanup are correct even when Gemini throws', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'assessly-ai-test-'));
  let downloadedKey;
  let tempFile;
  try {
    await assert.rejects(withTemporaryPdfFromStorage({
      storagePath: 'supabase:teacher-7/unique-lesson.pdf',
      originalName: 'lesson.pdf',
      tempRoot,
      async downloadObject(key) { downloadedKey = key; return Buffer.from('%PDF-test'); },
      async generate(filePath) { tempFile = filePath; assert.equal((await fs.readFile(filePath)).toString(), '%PDF-test'); throw new Error('mocked Gemini failure'); }
    }), /mocked Gemini failure/);
    assert.equal(downloadedKey, 'teacher-7/unique-lesson.pdf');
    await assert.rejects(fs.stat(path.dirname(tempFile)), { code: 'ENOENT' });
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

test('temporary directory is removed when Supabase download fails before generation', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'assessly-ai-download-test-'));
  await assert.rejects(withTemporaryPdfFromStorage({
    storagePath: 'supabase:teacher-7/lesson.pdf',
    originalName: 'lesson.pdf',
    tempRoot,
    async downloadObject() { throw Object.assign(new Error('private storage diagnostic'), { status: 503 }); },
    async generate() { assert.fail('generation must not run when download fails'); }
  }), error => {
    assert.equal(error.code, 'GEMINI_SOURCE_PDF_RETRIEVAL_FAILED');
    assert.match(error.message, /Source PDF download failed/);
    const safeError = sanitizeGeminiError(error, 'storage');
    assert.match(safeError.message, /could not retrieve the source PDF/);
    assert.doesNotMatch(safeError.message, /private storage diagnostic/);
    return true;
  });
  assert.deepEqual(await fs.readdir(tempRoot), []);
  await fs.rm(tempRoot, { recursive: true, force: true });
});

test('empty or non-PDF Supabase bytes are rejected before sending anything to Gemini', async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'assessly-ai-invalid-pdf-'));
  for (const bytes of [Buffer.alloc(0), Buffer.from('not a pdf')]) {
    await assert.rejects(withTemporaryPdfFromStorage({
      storagePath: 'supabase:teacher-7/lesson.pdf',
      originalName: 'lesson.pdf',
      tempRoot,
      async downloadObject() { return bytes; },
      async generate() { assert.fail('invalid bytes must not be passed to Gemini'); }
    }), { code: 'GEMINI_SOURCE_PDF_INVALID', status: 422 });
  }
  assert.deepEqual(await fs.readdir(tempRoot), []);
  await fs.rm(tempRoot, { recursive: true, force: true });
});

test('generation-job fencing prevents stale workers from saving or failing a newer claim', async () => {
  const statements = [];
  const execute = async (sql, params) => {
    statements.push({ sql, params });
    if (sql.includes("SET status='processing'")) return [{ affectedRows: 1 }];
    if (sql.includes("SET status='completed'")) return [{ affectedRows: 0 }];
    if (sql.includes("SET status='failed'")) return [{ affectedRows: 0 }];
    if (sql.includes('SET updated_at=NOW()')) return [{ affectedRows: 1 }];
    return [{ affectedRows: 0 }];
  };
  assert.equal(await claimGenerationJob(execute, 'job-1', 'claim-a'), true);
  assert.equal(await heartbeatGenerationJob(execute, 'job-1', 'claim-a'), true);
  assert.equal(await completeClaimedGenerationJob(execute, 'job-1', 'claim-a', [{ question: 'old result' }], 'm'), false);
  assert.equal(await failClaimedGenerationJob(execute, 'job-1', 'claim-a', new Error('late failure')), false);
  assert.ok(statements.every(({ sql }) => /claim_token/.test(sql)));
  const safeStatements = [];
  await failClaimedGenerationJob(async (sql, params) => { safeStatements.push({ sql, params }); return [{ affectedRows: 1 }]; }, 'job-2', 'claim-b', Object.assign(new Error('secret provider response'), { status: 403 }));
  assert.match(safeStatements[0].params[1], /denied API access/);
  assert.doesNotMatch(safeStatements[0].params[1], /secret provider response/);
  assert.equal(safeStatements[0].params[0], null);
});

test('teacher cancellation fences active jobs and rejects non-owned or terminal jobs', async () => {
  let currentStatus = 'processing';
  let updateAffected = 1;
  const statements = [];
  const execute = async (sql, params) => {
    statements.push({ sql, params });
    if (sql.startsWith('SELECT status')) return currentStatus ? [{ status: currentStatus }] : [];
    if (sql.includes("SET status='cancelled'")) {
      if (updateAffected) currentStatus = 'cancelled';
      return [{ affectedRows: updateAffected }];
    }
    throw new Error('Unexpected SQL');
  };

  const cancelled = await cancelClaimedGenerationJob(execute, 'job-1', 7);
  assert.deepEqual(cancelled, { cancelled: true, reason: null, previousStatus: 'processing' });
  assert.match(statements[1].sql, /claim_token=NULL/);
  assert.match(statements[1].sql, /status IN \('queued','processing'\)/);

  assert.deepEqual(await cancelClaimedGenerationJob(execute, 'job-1', 7), {
    cancelled: false, reason: 'not_active', previousStatus: 'cancelled'
  });
  currentStatus = null;
  assert.deepEqual(await cancelClaimedGenerationJob(execute, 'missing', 7), {
    cancelled: false, reason: 'not_found', previousStatus: null
  });
  currentStatus = 'processing';
  updateAffected = 0;
  assert.deepEqual(await cancelClaimedGenerationJob(execute, 'job-1', 7), {
    cancelled: false, reason: 'state_changed', previousStatus: 'processing'
  });
});

test('Gemini upload and generation requests receive the job cancellation signal', async () => {
  const { client, calls } = makeMockClient();
  const controller = new AbortController();
  const result = await createGenerator(client).generateQuestionsFromPdf({ ...request, signal: controller.signal });
  assert.equal(result.questions.length, 1);
  assert.equal(calls.uploads[0].config.abortSignal, controller.signal);
  assert.equal(calls.generations[0].config.abortSignal, controller.signal);
});

test('generation request retries reuse the same job without accepting changed input', async () => {
  const saved = new Map();
  const execute = async (sql, params) => {
    if (sql.startsWith('INSERT INTO ai_generation_jobs')) {
      if (!saved.has(params[0])) saved.set(params[0], {
        id: params[0], user_id: params[1], source_file_id: params[2],
        request_json: params[4], status: 'queued'
      });
      return { affectedRows: 1 };
    }
    if (sql.startsWith('SELECT id,user_id,source_file_id,request_json,status')) return [saved.get(params[0])].filter(Boolean);
    throw new Error('Unexpected SQL');
  };
  const input = { jobId: 'e44e7e1a-7a3f-47b3-82c1-a51c4cd9d801', userId: 4, sourceFileId: 9, sourceFileName: 'source.pdf', request: { number: 3, questionType: 'mixed' } };
  const created = await ensureGenerationJob(execute, input);
  const retried = await ensureGenerationJob(execute, input);
  const changed = await ensureGenerationJob(execute, { ...input, request: { number: 4, questionType: 'mixed' } });
  assert.equal(created.id, input.jobId);
  assert.equal(retried.id, input.jobId);
  assert.equal(changed, null);
  assert.equal(saved.size, 1);
});

test('sanitized provider errors never persist arbitrary API diagnostics', () => {
  const safe = sanitizeGeminiError(Object.assign(new Error('secret diagnostic text'), { status: 403 }));
  assert.equal(safe.status, 403);
  assert.match(safe.message, /denied API access/);
  assert.doesNotMatch(safe.message, /secret diagnostic text/);
  assert.equal(safe.cause, undefined);
});

test('AI service re-exports its sanitizer and hides credentials and provider stack details', () => {
  const raw = Object.assign(new Error('provider failed: AIza1234567890abcdefghijklmnop Bearer private-token'), { status: 403 });
  raw.stack = 'Error: provider failed with private-token\n at provider-internal-frame';
  const safe = sanitizeGeminiErrorFromAiService(raw, 'generation');
  assert.equal(safe.status, 403);
  assert.match(safe.message, /denied API access/);
  assert.doesNotMatch(safe.message, /AIza|Bearer|private-token|provider-internal-frame|provider failed/);
});
