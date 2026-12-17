import 'dotenv/config';
import { GoogleGenAI, createPartFromUri, ThinkingLevel } from '@google/genai';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GEMINI_SDK_VERSION, questionPrompt, generationQuestionSchema } from '../src/services/gemini-reliability.service.js';
import { AI_QUESTION_TYPES } from '../src/services/ai-question-validation.service.js';

const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
const model = String(process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim();
const safeModel = /^[A-Za-z0-9._-]{1,120}$/.test(model) ? model : 'configured-model';
const sdkVersion = GEMINI_SDK_VERSION;

function cleanDiagnosticText(value) {
  return String(value || '')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[redacted-url]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, '[redacted-key]')
    .replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*/g, '[redacted-token]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, 500);
}

function safeProviderDetails(error) {
  const provider = error?.error || error?.response?.data?.error || {};
  const details = Array.isArray(provider.details) ? provider.details.map((item) => ({
    reason: item?.reason ? cleanDiagnosticText(item.reason) : undefined,
    domain: item?.domain ? cleanDiagnosticText(item.domain) : undefined,
    field: item?.field ? cleanDiagnosticText(item.field) : undefined,
    metadata: item?.metadata && typeof item.metadata === 'object'
      ? Object.fromEntries(Object.entries(item.metadata)
        .filter(([key, value]) => /^[a-zA-Z0-9_.-]{1,80}$/.test(key) && ['string', 'number', 'boolean'].includes(typeof value))
        .slice(0, 8).map(([key, value]) => [key, cleanDiagnosticText(value)]))
      : undefined
  })).slice(0, 8) : [];
  return {
    status: Number(error?.status || error?.statusCode || provider.code) || null,
    code: cleanDiagnosticText(provider.status || error?.code),
    message: cleanDiagnosticText(provider.message || error?.message),
    details
  };
}

function schemaSummary(schema) {
  const rootItem = schema?.properties?.questions?.items;
  return {
    rootType: schema?.type,
    rootProperties: Object.keys(schema?.properties || {}),
    questionCountBounds: {
      minItems: schema?.properties?.questions?.minItems,
      maxItems: schema?.properties?.questions?.maxItems
    },
    questionSchemaType: rootItem?.type,
    questionAlternatives: Array.isArray(rootItem?.anyOf) ? rootItem.anyOf.length : 0,
    nestedAnswerAlternatives: Boolean(rootItem?.properties?.correct_answer?.anyOf ||
      rootItem?.anyOf?.some((item) => item?.properties?.correct_answer?.anyOf)),
    answerPropertyTypes: [...new Set([
      rootItem?.properties?.correct_answer?.type,
      ...(rootItem?.anyOf || []).map((item) => item?.properties?.correct_answer?.type)
    ].filter(Boolean))]
  };
}

async function makeDiagnosticPdf(filePath) {
  const stream = 'BT /F1 12 Tf 72 720 Td (Water changes state through evaporation and condensation.) Tj ET\n';
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const object of objects) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += object;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  await fs.writeFile(filePath, pdf);
}

async function main() {
  if (!apiKey) {
    console.log(JSON.stringify({ configured: false, message: 'GEMINI_API_KEY is not configured; no requests were sent.' }));
    process.exitCode = 2;
    return;
  }

  const client = new GoogleGenAI({ apiKey, httpOptions: { timeout: 20_000 } });
  const requestSettings = { paperTitle: 'Diagnostic test', topic: 'water cycle', module: '', number: 1, questionType: 'mcq', questionTypes: ['mcq'] };
  const prompt = questionPrompt(requestSettings);
  const minimalContents = [{ role: 'user', parts: [{ text: 'Reply with the word OK.' }] }];
  const promptContents = [{ role: 'user', parts: [{ text: prompt }] }];
  const simpleSchema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] };
  const mcqSchema = {
    type: 'object',
    properties: { questions: { type: 'array', minItems: '1', maxItems: '1', items: generationQuestionSchema(['mcq']) } },
    required: ['questions']
  };
  const mixedTypes = [...AI_QUESTION_TYPES];
  const mixedSchema = {
    type: 'object',
    properties: { questions: { type: 'array', minItems: '1', maxItems: '1', items: generationQuestionSchema(mixedTypes) } },
    required: ['questions']
  };
  const attempts = [];

  async function attempt(name, contents, config) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    const requestConfig = { ...(config || {}), abortSignal: controller.signal };
    const requestFields = Object.keys(config || {});
    try {
      const response = await client.models.generateContent({ model, contents, config: requestConfig });
      attempts.push({
        stage: name, ok: true, model: safeModel, sdkVersion,
        requestConfigFields: requestFields,
        responseMimeType: config?.responseMimeType || null,
        schema: config?.responseSchema ? schemaSummary(config.responseSchema) : null,
        pdfInputIncluded: contents.some((item) => item?.parts?.some((part) => Boolean(part?.fileData))),
        responseTextPresent: Boolean(String(response?.text || '').trim())
      });
      console.log(`${name}: accepted by ${safeModel}`);
      return true;
    } catch (error) {
      attempts.push({
        stage: name, ok: false, model: safeModel, sdkVersion,
        requestConfigFields: requestFields,
        responseMimeType: config?.responseMimeType || null,
        schema: config?.responseSchema ? schemaSummary(config.responseSchema) : null,
        pdfInputIncluded: contents.some((item) => item?.parts?.some((part) => Boolean(part?.fileData))),
        error: safeProviderDetails(error)
      });
      console.log(`${name}: rejected or unavailable (HTTP ${attempts.at(-1).error.status || 'unknown'}).`);
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  const minimalAccepted = await attempt('1-minimal-text', minimalContents, null);
  if (!minimalAccepted) {
    console.log(JSON.stringify({ configured: true, model: safeModel, sdkVersion, attempts }, null, 2));
    process.exitCode = 1;
    return;
  }
  await attempt('2-generation-prompt', promptContents, null);
  await attempt('3-prompt-plus-json-mime', promptContents, { responseMimeType: 'application/json' });
  await attempt('4-prompt-plus-simple-schema', promptContents, { responseMimeType: 'application/json', responseSchema: simpleSchema });
  await attempt('5-prompt-plus-mcq-schema-and-thinking-config', promptContents, {
    responseMimeType: 'application/json', responseSchema: mcqSchema, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
  });
  await attempt('6-prompt-plus-mixed-schema-and-thinking-config', promptContents, {
    responseMimeType: 'application/json', responseSchema: mixedSchema, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
  });

  const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'assessly-gemini-diagnostic-'));
  let remoteName = null;
  try {
    const pdfPath = path.join(tempDirectory, 'diagnostic.pdf');
    await makeDiagnosticPdf(pdfPath);
    const uploadController = new AbortController();
    const uploadTimeout = setTimeout(() => uploadController.abort(), 20_000);
    let file;
    try {
      file = await client.files.upload({ file: pdfPath, config: { mimeType: 'application/pdf', displayName: 'Assessly diagnostic PDF', abortSignal: uploadController.signal } });
    } finally {
      clearTimeout(uploadTimeout);
    }
    remoteName = file?.name || null;
    if (!file?.uri || !remoteName) throw Object.assign(new Error('Gemini file upload returned no usable file reference.'), { code: 'GEMINI_DIAGNOSTIC_FILE_REFERENCE_INVALID' });
    let readyFile = file;
    for (let retry = 0; retry < 15 && String(readyFile?.state || '').toUpperCase() === 'PROCESSING'; retry += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      readyFile = await client.files.get({ name: remoteName });
    }
    if (String(readyFile?.state || '').toUpperCase() === 'FAILED') throw Object.assign(new Error('Gemini file processing returned FAILED.'), { code: 'GEMINI_DIAGNOSTIC_FILE_PROCESSING_FAILED' });
    const pdfPrompt = questionPrompt(requestSettings);
    const pdfContents = [{ role: 'user', parts: [{ text: pdfPrompt }, createPartFromUri(readyFile.uri, readyFile.mimeType || 'application/pdf')] }];
    const pdfAccepted = await attempt('7-synthetic-pdf-with-full-mcq-generation-config', pdfContents, {
      responseMimeType: 'application/json', responseSchema: mcqSchema, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
    });
    if (pdfAccepted) console.log('Controlled synthetic-PDF question-generation request succeeded.');
  } catch (error) {
    attempts.push({ stage: '7-synthetic-pdf-setup', ok: false, model: safeModel, sdkVersion, error: safeProviderDetails(error) });
  } finally {
    if (remoteName) {
      try { await client.files.delete({ name: remoteName }); }
      catch (error) { attempts.push({ stage: 'temporary-gemini-file-cleanup', ok: false, error: safeProviderDetails(error) }); }
    }
    await fs.rm(tempDirectory, { recursive: true, force: true });
  }

  console.log(JSON.stringify({ configured: true, model: safeModel, sdkVersion, attempts }, null, 2));
  if (attempts.some((item) => item.stage === '7-synthetic-pdf-with-full-mcq-generation-config' && item.ok)) return;
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(JSON.stringify({ configured: true, stage: 'diagnostic_setup', error: safeProviderDetails(error) }));
  process.exitCode = 1;
});
