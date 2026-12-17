import 'dotenv/config';

const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
const primary = String(process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim();
const fallbacks = String(process.env.GEMINI_FALLBACK_MODELS || 'gemini-3.6-flash,gemini-3.5-flash-lite')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const models = [...new Set([primary, ...fallbacks])];

async function testModel(model) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json',
          Connection: 'close'
        },
        body: JSON.stringify({
          contents: [{
            parts: [{ text: 'Reply with exactly: ASSESSLY_GEMINI_CONNECTED' }]
          }],
          generationConfig: {
            thinkingConfig: { thinkingLevel: 'low' }
          }
        }),
        signal: controller.signal
      }
    );

    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    return {
      ok: response.ok,
      status: response.status,
      message:
        data?.error?.message ||
        data?.candidates?.[0]?.content?.parts?.map((part) => part.text).filter(Boolean).join('') ||
        ''
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function main() {
  if (!apiKey) {
    console.error('GEMINI_API_KEY is missing from backend/.env');
    process.exitCode = 1;
    return;
  }

  console.log('Testing Gemini connectivity with configured models...');
  const last = [];

  for (const model of models) {
    console.log(`Model: ${model}`);

    try {
      const result = await testModel(model);
      console.log(`HTTP: ${result.status}`);

      if (result.ok) {
        console.log(`Gemini connectivity OK with ${model}.`);
        console.log(`Response: ${result.message}`);
        process.exitCode = 0;
        return;
      }

      console.log(`Gemini unavailable on ${model}: ${result.message || 'No error message.'}`);
      last.push({ model, ...result });
    } catch (error) {
      const message = error?.name === 'AbortError'
        ? 'Request timed out after 30 seconds.'
        : error?.message || String(error);
      console.log(`Network error on ${model}: ${message}`);
      last.push({ model, status: null, message });
    }
  }

  console.log('No configured Gemini model is available right now.');
  console.log(JSON.stringify(last, null, 2));
  process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error('Gemini connectivity test failed unexpectedly:', error);
  process.exitCode = 1;
}
