import path from 'node:path';
import { createPartFromUri, ThinkingLevel } from '@google/genai';
import { normalizeGeneratedQuestions, plannedQuestionTypes } from './ai-question-validation.service.js';

/**
 * Keep Gemini's structured-output schema deliberately simple and portable.
 * Gemini's supported JSON Schema subset does not consistently accept nested
 * anyOf branches (especially when multiple question types are mixed).
 * Keep to the installed SDK's supported Schema fields: do not send
 * additionalProperties, and enforce exact item counts locally rather than
 * relying on provider-side minItems/maxItems constraints. We ask for one
 * common item shape, then enforce type-specific requirements in
 * normalizeGeneratedQuestions().
 */
export function buildQuestionResponseSchema(questionTypes) {
  const allowedTypes = [...new Set(questionTypes)];
  return {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: allowedTypes },
            question_text: { type: 'string', description: 'The complete assessment question text.' },
            marks: { type: 'number' },
            difficulty: { type: 'string', enum: ['easy', 'medium', 'hard'] },
            options: { type: 'array', items: { type: 'string' } },
            correct_answer: {
              type: 'string',
              description: 'For MCQ use the exact text of one option. For multiple_select join exact option texts with " || ". For true_false use "true" or "false". For fill_blank use the expected answer. Omit for subjective questions.'
            },
            accepted_alternatives: { type: 'array', items: { type: 'string' } },
            explanation: { type: 'string' }
          },
          required: ['type', 'question_text']
        }
      }
    },
    required: ['questions']
  };
}

const NETWORK_ERROR_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

function throwIfAborted(signal) {
  if (signal?.aborted) {
    throw Object.assign(new Error('Generation was cancelled by the teacher.'), {
      status: 409,
      code: 'AI_GENERATION_CANCELLED'
    });
  }
}

async function waitWithAbort(sleepFn, milliseconds, signal) {
  throwIfAborted(signal);
  if (!signal) return sleepFn(milliseconds);
  let onAbort;
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(Object.assign(new Error('Generation was cancelled by the teacher.'), { status: 409, code: 'AI_GENERATION_CANCELLED' }));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([sleepFn(milliseconds), aborted]);
    throwIfAborted(signal);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

function errorText(error) {
  return [error?.message, error?.error?.message, error?.details, error?.response?.data?.error?.message, error?.cause?.message]
    .filter(value => typeof value === 'string')
    .join(' ')
    .toLowerCase();
}

function errorChain(error, limit = 4) {
  const chain = [];
  const seen = new Set();
  for (let current = error; current && chain.length < limit && !seen.has(current); current = current.cause) {
    seen.add(current);
    chain.push(current);
  }
  return chain;
}

function diagnosticText(value) {
  return String(value || '')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted-key]')
    .replace(/\bsb_secret_[0-9A-Za-z_-]+\b/gi, '[redacted-key]')
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, '[redacted-token]')
    .replace(/\b(authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|secret)\b\s*[:=]\s*[^\s,;"']+/gi, '$1=[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 600);
}

function setDiagnosticMetadata(error, metadata) {
  if (!error || (typeof error !== 'object' && typeof error !== 'function')) return error;
  try { error.geminiDiagnostic = { ...(error.geminiDiagnostic || {}), ...metadata }; } catch { }
  return error;
}

function numericStatus(value) {
  const number = Number(value);
  if (Number.isInteger(number) && number >= 100 && number <= 599) return number;
  const symbolic = String(value || '').toUpperCase();
  return ({ INVALID_ARGUMENT: 400, PERMISSION_DENIED: 403, NOT_FOUND: 404, RESOURCE_EXHAUSTED: 429, UNAVAILABLE: 503 })[symbolic] || 0;
}

function getStatus(error) {
  for (const current of errorChain(error)) {
    for (const candidate of [current?.status, current?.statusCode, current?.response?.status, current?.code, current?.error?.code]) {
      const status = numericStatus(candidate);
      if (status) return status;
    }
  }
  return 0;
}

export function classifyGeminiError(error, phase = '') {
  const status = getStatus(error);
  const text = errorText(error);
  const chain = errorChain(error);
  const networkCode = String(chain.map(current => current?.code).find(code => typeof code === 'string' && !/^\d+$/.test(code)) || '').toUpperCase();
  const networkFailure = NETWORK_ERROR_CODES.has(networkCode) || /fetch failed|network error|dns lookup/i.test(text);

  if (chain.some(current => current?.validation)) return { status: status || 502, kind: 'response_validation', retryable: false, fallbackEligible: false };
  if (chain.some(current => current?.code === 'GEMINI_INVALID_RESPONSE')) return { status: status || 502, kind: 'invalid_response', retryable: false, fallbackEligible: false };
  if (status === 400) return { status, kind: 'invalid_request', retryable: false, fallbackEligible: false };
  if (status === 401) return { status, kind: 'authentication', retryable: false, fallbackEligible: false };
  if (status === 403) return { status, kind: 'permissions', retryable: false, fallbackEligible: false };
  if (status === 404) {
    const isFileResource = /\b(files\/|file resource|file uri|uri.*not found)/.test(text);
    const isModelResource = ['generation', 'question_generation'].includes(phase) && !isFileResource && /\b(model|models\/)/.test(text);
    return { status, kind: isModelResource ? 'model_unavailable' : 'resource_unavailable', retryable: false, fallbackEligible: isModelResource };
  }
  if (status === 429) {
    const projectQuota = /(project[- ]wide|per project|project quota|quota.{0,50}project|per day|per month|billing|free.?tier)/.test(text);
    // Only switch models when the provider explicitly scopes the limit to a
    // model. A bare per-minute limit can apply to the whole project.
    const modelScoped = /\bmodel\b.{0,80}(rate.?limit|quota|requests?|tokens?|per minute)|(?:rate.?limit|quota|requests?|tokens?|per minute).{0,80}\bmodel\b/.test(text);
    if (projectQuota) return { status, kind: 'project_quota', retryable: false, fallbackEligible: false };
    if (modelScoped) return { status, kind: 'model_rate_limit', retryable: true, fallbackEligible: true };
    return { status, kind: 'rate_limit_scope_unknown', retryable: true, fallbackEligible: false };
  }
  if (status === 503) {
    // Only treat this as model-specific when Google's message explicitly ties
    // the overload/capacity problem to a model. A general 503 may affect the
    // whole Gemini service, so it should be retried rather than model-hopped.
    const modelUnavailable =
      /\bmodel\b[\s\S]{0,120}\b(?:unavailable|overloaded|high demand|capacity|busy)\b/.test(text) ||
      /\b(?:unavailable|overloaded|high demand|capacity|busy)\b[\s\S]{0,120}\bmodel\b/.test(text);
    return { status, kind: modelUnavailable ? 'model_unavailable' : 'service_unavailable', retryable: true, fallbackEligible: modelUnavailable };
  }
  if (status === 408) return { status, kind: 'request_timeout', retryable: true, fallbackEligible: false };
  if (status === 500) return { status, kind: 'internal_error', retryable: true, fallbackEligible: false };
  if (status === 502) return { status, kind: 'upstream_error', retryable: true, fallbackEligible: false };
  if (status === 504) return { status, kind: 'gateway_timeout', retryable: true, fallbackEligible: false };
  if (networkFailure) return { status: status || 503, kind: networkCode === 'ENOTFOUND' || networkCode === 'EAI_AGAIN' ? 'network_dns' : 'network_error', retryable: true, fallbackEligible: false };
  if (status >= 500 && status <= 599) return { status, kind: 'temporary_failure', retryable: true, fallbackEligible: false };
  return { status: status || 502, kind: 'request_failed', retryable: false, fallbackEligible: false };
}

export function geminiErrorDiagnostics(error, context = {}) {
  const classification = classifyGeminiError(error, context.stage || '');
  const chain = errorChain(error);
  const metadata = error?.geminiDiagnostic || {};
  const validation = chain.map(current => current?.validation).find(Boolean);
  const provider = chain.find(current => current?.message || current?.error?.message) || error;
  const cause = chain.slice(1).find(current => current?.message || current?.code);
  const model = context.model || metadata.model;
  const safeModel = /^[A-Za-z0-9._-]{1,120}$/.test(String(model || '')) ? String(model) : undefined;
  const safeJobId = /^[0-9a-f-]{20,64}$/i.test(String(context.jobId || '')) ? String(context.jobId) : undefined;
  const diagnostic = {
    event: context.event || 'gemini_error',
    name: diagnosticText(error?.name || 'Error'),
    message: diagnosticText(provider?.message || provider?.error?.message || errorText(error)),
    status: classification.status,
    kind: classification.kind,
    sdkCode: diagnosticText(chain.map(current => current?.code || current?.error?.status).find(Boolean) || ''),
    networkCode: diagnosticText(chain.map(current => String(current?.code || '').toUpperCase()).find(code => NETWORK_ERROR_CODES.has(code)) || ''),
    cause: cause ? diagnosticText(cause.message || cause.code) : undefined,
    stage: diagnosticText(context.stage || metadata.stage || 'unknown'),
    model: safeModel,
    jobId: safeJobId,
    retryAttempt: Number.isInteger(context.retryAttempt ?? metadata.retryAttempt) ? (context.retryAttempt ?? metadata.retryAttempt) : undefined,
    fallbackAttempted: Boolean(context.fallbackAttempted ?? metadata.fallbackAttempted),
    validationCode: validation?.code ? diagnosticText(validation.code) : undefined,
    validationQuestionIndex: Number.isInteger(validation?.questionIndex) ? validation.questionIndex : undefined,
    validationQuestionType: validation?.questionType ? diagnosticText(validation.questionType) : undefined,
    missingFields: Array.isArray(validation?.missingFields) ? validation.missingFields.filter(field => ['type', 'question_text', 'options', 'correct_answer', 'questions'].includes(field)) : undefined,
    invalidAnswerReference: validation?.invalidAnswerReference === true ? true : undefined,
    expectedCount: Number.isInteger(validation?.expectedCount) ? validation.expectedCount : undefined,
    receivedCount: Number.isInteger(validation?.receivedCount) ? validation.receivedCount : undefined,
    modelAttempts: Array.isArray(context.modelAttempts || metadata.modelAttempts)
      ? (context.modelAttempts || metadata.modelAttempts).slice(0, 5).map(item => ({
        model: /^[A-Za-z0-9._-]{1,120}$/.test(String(item?.model || '')) ? String(item.model) : undefined,
        stage: item?.stage ? diagnosticText(item.stage) : undefined,
        status: Number(item?.status) || undefined,
        retryAttempt: Number.isInteger(item?.retryAttempt) ? item.retryAttempt : undefined,
        kind: diagnosticText(item?.kind || ''),
        message: diagnosticText(item?.message || ''),
        validationCode: item?.validationCode ? diagnosticText(item.validationCode) : undefined,
        questionIndex: Number.isInteger(item?.questionIndex) ? item.questionIndex : undefined,
        questionType: item?.questionType ? diagnosticText(item.questionType) : undefined,
        missingFields: Array.isArray(item?.missingFields) ? item.missingFields.filter(field => ['type', 'question_text', 'options', 'correct_answer', 'questions'].includes(field)) : undefined
      }))
      : undefined
  };
  return Object.fromEntries(Object.entries(diagnostic).filter(([, value]) => value !== undefined && value !== ''));
}

export function logGeminiDiagnostic(error, context = {}, logger = console.error) {
  logger('[AI] Gemini diagnostic', JSON.stringify(geminiErrorDiagnostics(error, context)));
}

export function sanitizeGeminiError(error, phase = '') {
  const classification = classifyGeminiError(error, phase);
  const validationError = errorChain(error).find(current => current?.validation);
  const safeMessages = {
    invalid_request: 'Gemini rejected the request. Check the PDF and generation settings.',
    authentication: 'Gemini authentication failed. Check the backend API key configuration.',
    permissions: 'Gemini denied API access. Check project permissions and API access settings.',
    model_unavailable: 'The configured Gemini model is unavailable right now.',
    resource_unavailable: 'The Gemini file or resource is unavailable.',
    project_quota: 'The Gemini project quota is exhausted. Check quota availability and try again later.',
    model_rate_limit: 'The selected Gemini model is rate-limiting requests. Assessly will try an eligible fallback when available.',
    rate_limit_scope_unknown: 'Gemini is rate-limiting requests. Try again shortly.',
    service_unavailable: 'Gemini is temporarily unavailable. Try again shortly.',
    request_timeout: 'The Gemini request timed out. Try again.',
    invalid_response: 'Gemini returned invalid or truncated JSON. Generate again.',
    internal_error: 'Gemini encountered an internal error. Try again shortly.',
    upstream_error: 'Gemini returned an upstream service error. Try again shortly.',
    gateway_timeout: 'Gemini did not respond before the gateway timed out. Try again.',
    response_validation: validationError?.message || 'Gemini returned a question that is missing required data or has an invalid answer reference. Review the diagnostic and try again.',
    network_dns: 'Assessly could not resolve the Gemini service address. Check backend network or DNS availability.',
    network_error: 'Assessly could not connect to Gemini. Check backend network availability and try again.',
    temporary_failure: 'Gemini could not complete the request due to a temporary service error.',
    request_failed: 'Gemini request failed. Try again later.'
  };
  const localMessages = {
    GEMINI_NOT_CONFIGURED: 'Gemini is not configured on the backend.',
    GEMINI_PDF_PROCESSING_TIMEOUT: 'Gemini PDF processing timed out.',
    GEMINI_PDF_PROCESSING_FAILED: 'Gemini could not process this PDF. Check the file and try again.',
    GEMINI_SOURCE_PDF_INVALID: 'The selected storage object is empty or is not a valid PDF. Upload the PDF again.',
    GEMINI_INVALID_RESPONSE: 'Gemini returned a response that did not match the required question format.',
    GEMINI_SOURCE_PDF_UNAVAILABLE: 'The source PDF is no longer available. Upload it again and retry.',
    GEMINI_SOURCE_PDF_RETRIEVAL_FAILED: 'Assessly could not retrieve the source PDF from storage. Retry or upload it again.'
  };
  const localMessage = localMessages[error?.code];
  const safe = new Error(localMessage || (classification.kind === 'response_validation' ? validationError?.message : null) || safeMessages[classification.kind]);
  // A provider 401 is an upstream credential failure, not an Assessly session
  // failure. Return it as a gateway error so the frontend keeps its valid JWT.
  safe.status = classification.status === 401 ? 502 : classification.status;
  safe.code = error?.code?.startsWith?.('GEMINI_') ? error.code : `GEMINI_${classification.kind.toUpperCase()}`;
  safe.kind = classification.kind;
  if (validationError?.validation) safe.validation = validationError.validation;
  if (error?.geminiDiagnostic) safe.geminiDiagnostic = error.geminiDiagnostic;
  return safe;
}

export function parseGeminiJson(raw) {
  const text = String(raw || '').trim();
  if (!text) throw Object.assign(new Error('Empty Gemini response.'), { code: 'GEMINI_INVALID_RESPONSE' });
  const clean = text.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(clean); } catch { }
  const startObject = clean.indexOf('{');
  const endObject = clean.lastIndexOf('}');
  if (startObject >= 0 && endObject > startObject) {
    try { return JSON.parse(clean.slice(startObject, endObject + 1)); } catch { }
  }
  const startArray = clean.indexOf('[');
  const endArray = clean.lastIndexOf(']');
  if (startArray >= 0 && endArray > startArray) {
    try { return JSON.parse(clean.slice(startArray, endArray + 1)); } catch { }
  }
  throw Object.assign(new Error('Invalid Gemini response JSON.'), { code: 'GEMINI_INVALID_RESPONSE' });
}

export function responseText(response) {
  const direct = String(response?.text || '').trim();
  if (direct) return direct;
  const parts = response?.candidates?.[0]?.content?.parts;
  return Array.isArray(parts) ? parts.filter(part => !part?.thought && typeof part?.text === 'string').map(part => part.text).join('\n').trim() : '';
}

function questionPrompt({ paperTitle, topic, module, number, questionType, questionTypes }) {
  return `You are Assessly AI, an academic question-paper generator.\n\nGenerate exactly ${number} high-quality assessment questions from the attached PDF.\n\nPaper title: ${paperTitle || 'Not specified'}\nTopic: ${topic || 'Use the PDF content'}\nModule / Unit: ${module || 'Use the PDF content'}\nQuestion type request: ${questionType}\nRequired type for each numbered question, in order: ${JSON.stringify(questionTypes)}\n\nOutput contract:\n- Return only one JSON object with a top-level "questions" array containing exactly ${number} items, in the exact planned order. Do not use markdown fences or add prose.\n- Every item must contain: "type", "question_text", "marks", "difficulty", "options", "correct_answer", "accepted_alternatives", and "explanation".\n- "type" must exactly match the planned type. "question_text" must be non-empty. "marks" must be a positive number. "difficulty" must be "easy", "medium", or "hard".\n- "options" must always be an array of strings. MCQ and multiple_select require exactly four distinct, non-empty options. All other types must use an empty array.\n- "correct_answer" must always be a string. For MCQ, use the exact text of the one correct option. For multiple_select, join correct option texts with " || ". For True/False, use exactly "true" or "false". For fill_blank, provide the primary answer. For short_answer and long_answer, provide a concise suggested/reference answer.\n- "accepted_alternatives" must always be an array of strings. Use it for equivalent fill_blank answers; use an empty array for other types.\n- "explanation" must always be a string. Add a concise explanation for objective questions when useful; otherwise use an empty string.\n- Use only these question types: mcq, multiple_select, true_false, fill_blank, short_answer, and long_answer. Do not generate coding questions.\n- Base every question on the PDF, avoid duplicates, and do not invent missing source facts.`;
}

export async function withGeminiRetries(operation, {
  attempts = 2,
  baseDelayMs = 1200,
  maxDelayMs = 300_000,
  sleepFn = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  randomFn = Math.random,
  phase = '',
  diagnosticContext = {},
  signal
} = {}) {
  const maxAttempts = Math.max(1, Math.min(5, Math.trunc(Number(attempts) || 2)));
  const baseDelay = Math.max(100, Number(baseDelayMs) || 1200);
  const maxDelay = Math.max(baseDelay, Number(maxDelayMs) || 300_000);
  let lastError;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfAborted(signal);
    try {
      return await operation();
    } catch (error) {
      if (signal?.aborted) {
        throw Object.assign(new Error('Generation was cancelled by the teacher.'), {
          status: 409,
          code: 'AI_GENERATION_CANCELLED'
        });
      }

      lastError = error;
      const classification = classifyGeminiError(error, phase);
      setDiagnosticMetadata(error, { ...diagnosticContext, retryAttempt: attempt });

      // Give a transient model overload a short recovery window first. If it
      // remains unavailable after the bounded retry budget, the caller can
      // move to the next configured model. Project-wide quota/auth failures are
      // classified as non-retryable and never trigger model hopping.
      if (!classification.retryable || attempt === maxAttempts) throw error;

      const retryAfter = getRetryAfterMs(error);
      const exponentialCeiling = Math.min(maxDelay, baseDelay * (2 ** (attempt - 1)));
      // Equal jitter avoids synchronized retry bursts while ensuring the delay
      // still grows exponentially. A provider Retry-After value takes priority.
      const jitteredBackoff = Math.floor(
        exponentialCeiling / 2 + randomFn() * (exponentialCeiling / 2)
      );
      const delay = Math.min(maxDelay, Math.max(250, jitteredBackoff, retryAfter || 0));

      logGeminiDiagnostic(error, {
        ...diagnosticContext,
        event: 'gemini_retry',
        retryAttempt: attempt,
        nextDelayMs: delay,
        stage: phase || diagnosticContext.stage
      });
      await waitWithAbort(sleepFn, delay, signal);
    }
  }

  throw lastError;
}

function getRetryAfterMs(error) {
  for (const current of errorChain(error)) {
    const headers = current?.headers || current?.response?.headers;
    let value;
    try { value = headers?.get?.('retry-after'); } catch { }
    value ??= headers?.['retry-after'] ?? headers?.['Retry-After'];
    if (!value) continue;
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
    const date = Date.parse(String(value));
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  return 0;
}

export function createGeminiQuestionGenerator({
  client,
  models,
  sleepFn = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  randomFn = Math.random,
  nowFn = Date.now,
  makePartFromUri = createPartFromUri,
  logger = console,
  thinkingLevel = ThinkingLevel.LOW,
  pollIntervalMs = 2000,
  pollTimeoutMs = 120000,
  retryAttempts = 2,
  retryBaseDelayMs = 1200
}) {
  const configuredModels = [...new Set((models || []).map(model => String(model).trim()).filter(Boolean))];

  async function uploadAndWait(filePath, displayName, onResourceCreated, signal) {
    throwIfAborted(signal);
    const uploaded = await client.files.upload({
      file: filePath,
      config: {
        mimeType: 'application/pdf',
        displayName: displayName || path.basename(filePath),
        abortSignal: signal
      }
    });
    if (uploaded?.name) onResourceCreated(uploaded.name);
    throwIfAborted(signal);
    if (!uploaded?.name || !uploaded?.uri) {
      throw Object.assign(new Error('Gemini did not return a usable PDF file reference.'), { status: 502 });
    }
    let info = uploaded;
    const deadline = nowFn() + pollTimeoutMs;
    while (String(info?.state || '').toUpperCase() === 'PROCESSING') {
      if (nowFn() >= deadline) {
        throw Object.assign(new Error('Gemini PDF processing timed out.'), { status: 504, code: 'GEMINI_PDF_PROCESSING_TIMEOUT' });
      }
      await waitWithAbort(sleepFn, pollIntervalMs, signal);
      info = await withGeminiRetries(() => client.files.get({ name: uploaded.name, config: { abortSignal: signal } }), {
        attempts: retryAttempts, baseDelayMs: retryBaseDelayMs, sleepFn, randomFn, phase: 'file_status',
        diagnosticContext: { stage: 'file_status' }, signal
      });
    }
    if (String(info?.state || '').toUpperCase() === 'FAILED') {
      throw Object.assign(new Error('Gemini could not process the uploaded PDF.'), { status: 422, code: 'GEMINI_PDF_PROCESSING_FAILED' });
    }
    return info;
  }

  async function generateModel(model, fileInfo, requestPrompt, questionTypes, signal) {
    throwIfAborted(signal);
    const response = await client.models.generateContent({
      model,
      contents: [
        { text: requestPrompt },
        makePartFromUri(fileInfo.uri, fileInfo.mimeType || 'application/pdf')
      ],
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: buildQuestionResponseSchema(questionTypes),
        thinkingConfig: { thinkingLevel },
        abortSignal: signal
      }
    });
    // The SDK AbortSignal stops the client-side request. Google notes that
    // work already accepted by the provider may still continue and be billed.
    // Assessly also fences the job locally so any late response is discarded.
    throwIfAborted(signal);
    return parseGeminiJson(responseText(response));
  }

  async function generateQuestionsFromPdf({ filePath, originalName, paperTitle = '', topic = '', module = '', number = 10, questionType = 'mixed', signal }) {
    if (!client) throw Object.assign(new Error('Gemini client is unavailable.'), { status: 503 });
    if (!configuredModels.length) throw Object.assign(new Error('No Gemini models are configured.'), { status: 503 });
    const normalizedNumber = Math.max(1, Math.min(30, Number(number) || 10));
    const questionTypes = plannedQuestionTypes(questionType, normalizedNumber);
    let remoteFileName = null;
    let stage = 'gemini_file_upload';
    let selectedModel = null;
    const modelAttempts = [];
    try {
      throwIfAborted(signal);
      const fileInfo = await uploadAndWait(filePath, originalName, name => { remoteFileName = name; }, signal);
      throwIfAborted(signal);
      stage = 'question_generation';
      const requestPrompt = questionPrompt({ paperTitle, topic, module, number: normalizedNumber, questionType, questionTypes });
      let primaryError = null;
      for (const model of configuredModels) {
        selectedModel = model;
        try {
          const response = await withGeminiRetries(() => generateModel(model, fileInfo, requestPrompt, questionTypes, signal), {
            attempts: retryAttempts,
            baseDelayMs: retryBaseDelayMs,
            sleepFn,
            randomFn,
            phase: 'generation',
            diagnosticContext: { stage: 'question_generation', model },
            signal
          });
          throwIfAborted(signal);
          stage = 'response_validation';
          const questions = normalizeGeneratedQuestions(response, { number: normalizedNumber, questionType });
          const safeModel = /^[A-Za-z0-9._-]{1,120}$/.test(model) ? model : 'unrecognized-model';
          logger.info?.('[AI] Gemini generation succeeded', JSON.stringify({
            event: 'generation_succeeded',
            stage: 'question_validation_complete',
            model: safeModel,
            questionCount: questions.length,
            fallbackAttempted: modelAttempts.length > 0,
            modelAttempts: modelAttempts.map(attempt => ({
              model: /^[A-Za-z0-9._-]{1,120}$/.test(String(attempt.model || '')) ? attempt.model : undefined,
              stage: attempt.stage,
              status: attempt.status,
              retryAttempt: attempt.retryAttempt,
              kind: attempt.kind,
              validationCode: attempt.validationCode,
              questionIndex: attempt.questionIndex,
              questionType: attempt.questionType,
              missingFields: attempt.missingFields
            }))
          }));
          return { questions, model };
        } catch (error) {
          const classification = classifyGeminiError(error, 'generation');
          if (error && typeof error === 'object') {
            try {
              error.status ??= classification.status;
              error.kind ??= classification.kind;
            } catch { }
          }
          modelAttempts.push({
            model,
            stage: error?.geminiDiagnostic?.stage || stage,
            status: classification.status,
            retryAttempt: error?.geminiDiagnostic?.retryAttempt,
            kind: classification.kind,
            message: diagnosticText(error?.message),
            validationCode: error?.validation?.code,
            questionIndex: error?.validation?.questionIndex,
            questionType: error?.validation?.questionType,
            missingFields: error?.validation?.missingFields
          });
          primaryError = error;
          if (!classification.fallbackEligible) {
            // A later model's 400/validation failure is the actionable failure.
            // Do not replace it with an earlier model's 503 just because that
            // earlier attempt triggered fallback.
            setDiagnosticMetadata(error, { stage, model, fallbackAttempted: modelAttempts.length > 1, modelAttempts });
            throw error;
          }
          logGeminiDiagnostic(error, {
            event: 'gemini_model_fallback',
            stage,
            model,
            fallbackAttempted: true,
            modelAttempts
          }, console.warn);
          console.warn(`[AI] Configured Gemini model unavailable (${classification.kind}); trying next configured model.`);
        }
      }
      const failure = modelAttempts.length ? primaryError || Object.assign(new Error('No configured Gemini model was available.'), { status: 503 }) : Object.assign(new Error('No configured Gemini model was available.'), { status: 503 });
      setDiagnosticMetadata(failure, { stage, model: selectedModel || configuredModels[0], fallbackAttempted: modelAttempts.length > 1, modelAttempts });
      throw failure;
    } catch (error) {
      setDiagnosticMetadata(error, {
        stage: error?.geminiDiagnostic?.stage || stage,
        model: error?.geminiDiagnostic?.model || selectedModel || configuredModels[0],
        fallbackAttempted: error?.geminiDiagnostic?.fallbackAttempted || modelAttempts.length > 1,
        modelAttempts: error?.geminiDiagnostic?.modelAttempts || modelAttempts
      });
      throw error;
    } finally {
      if (remoteFileName) {
        try { await client.files.delete({ name: remoteFileName }); }
        catch (error) {
          logGeminiDiagnostic(error, { event: 'gemini_file_cleanup_failed', stage: 'remote_file_cleanup', model: selectedModel, fallbackAttempted: modelAttempts.length > 1 });
        }
      }
    }
  }

  return { generateQuestionsFromPdf };
}
