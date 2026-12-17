export function resolveFrontendOrigin({ nodeEnv = process.env.NODE_ENV, frontendUrl = process.env.FRONTEND_URL } = {}) {
  const production = String(nodeEnv || '').toLowerCase() === 'production';
  const raw = String(frontendUrl || '').trim();
  if (!raw && production) throw new Error('FRONTEND_URL must be configured in production.');
  if (!raw) return 'http://localhost:5173';

  let parsed;
  try { parsed = new URL(raw); }
  catch { throw new Error('FRONTEND_URL must be a valid absolute origin.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('FRONTEND_URL must contain only an absolute origin, without credentials, path, query, or fragment.');
  }
  if (production && parsed.protocol !== 'https:') throw new Error('FRONTEND_URL must use HTTPS in production.');
  return parsed.origin;
}

export function resolveTrustedProxyHops(value = process.env.TRUST_PROXY_HOPS) {
  const raw = String(value ?? '').trim();
  if (!raw) return 0;
  if (!/^\d+$/.test(raw)) throw new Error('TRUST_PROXY_HOPS must be a non-negative integer.');
  const hops = Number(raw);
  if (!Number.isSafeInteger(hops) || hops > 5) throw new Error('TRUST_PROXY_HOPS must be between 0 and 5.');
  return hops;
}

export function createHttpsEnforcement({ nodeEnv = process.env.NODE_ENV } = {}) {
  const production = String(nodeEnv || '').toLowerCase() === 'production';
  return (req, res, next) => {
    if (production && !req.secure) return res.status(426).json({ message: 'HTTPS is required.' });
    if (production) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  };
}

export function assertProductionConfiguration(env = process.env) {
  if (String(env.NODE_ENV || '').toLowerCase() !== 'production') return;
  const required = [
    'DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'JWT_SECRET', 'FRONTEND_URL',
    'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_STORAGE_BUCKET', 'GEMINI_API_KEY',
    'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'
  ];
  const missing = required.filter(name => !String(env[name] || '').trim());
  if (missing.length) throw new Error(`Missing required production settings: ${missing.join(', ')}.`);
  const exampleValue = /(REPLACE_WITH|your-project-ref|(?:^|[./@])example(?:\.com)?(?:[:/]|$))/i;
  const placeholders = required.filter(name => exampleValue.test(String(env[name] || '')));
  if (placeholders.length) throw new Error(`Replace placeholder production settings: ${placeholders.join(', ')}.`);
  if (String(env.DB_SSL || '').toLowerCase() !== 'true') throw new Error('DB_SSL=true is required in production.');
  if (String(env.ASSESSLY_TEST_MODE || '').toLowerCase() === 'true') throw new Error('ASSESSLY_TEST_MODE must be false in production.');
  resolveFrontendOrigin({ nodeEnv: env.NODE_ENV, frontendUrl: env.FRONTEND_URL });
  resolveTrustedProxyHops(env.TRUST_PROXY_HOPS);
  if (String(env.JWT_SECRET).length < 32) throw new Error('JWT_SECRET must contain at least 32 characters.');
}

const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

export function logOperationalError(scope, error, context = {}) {
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'production') {
    const code = SAFE_CODE.test(String(error?.code || '')) ? error.code : 'INTERNAL_ERROR';
    const fields = Object.fromEntries(Object.entries(context).filter(([, value]) => value !== undefined && value !== null));
    console.error(JSON.stringify({ level: 'error', event: scope, code, ...fields }));
    return;
  }
  console.error(`[${scope}]`, error);
}
