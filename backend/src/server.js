import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.routes.js';
import publicRoutes from './routes/public.routes.js';
import profileRoutes from './routes/profile.routes.js';
import settingsRoutes from './routes/settings.routes.js';
import notificationsRoutes from './routes/notifications.routes.js';
import classRoutes from './routes/classes.routes.js';
import assessmentRoutes from './routes/assessments.routes.js';
import aiRoutes, { resumePendingGenerationJobs } from './routes/ai.routes.js';
import fileRoutes from './routes/files.routes.js';
import questionBankRoutes from './routes/question-bank.routes.js';
import dashboardRoutes from './routes/dashboard.routes.js';
import resultRoutes from './routes/results.routes.js';
import submissionRoutes from './routes/submissions.routes.js';
import evaluationRoutes from './routes/evaluations.routes.js';
import { query } from './config/db.js';
import { runScheduledJobs } from './services/scheduler.service.js';
import { ensureTestSchema } from './services/test-schema.service.js';
import { getEmailStatus, verifyEmailTransport } from './services/email.service.js';
import { markActiveUnverifiedAccountsPending } from './services/pending-account.service.js';
import { createRateLimiter } from './utils/rate-limit.js';
import { assertProductionConfiguration, createHttpsEnforcement, logOperationalError, resolveFrontendOrigin, resolveTrustedProxyHops } from './utils/production-config.js';
import { probeStorageBucket } from './services/storage.service.js';
import { isGeminiConfigured } from './services/ai.service.js';

assertProductionConfiguration();
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET is required and must be at least 32 characters long.');

const app = express();
const frontendUrl = resolveFrontendOrigin();
const trustedProxyHops = resolveTrustedProxyHops();

app.disable('x-powered-by');
app.set('trust proxy', trustedProxyHops);
app.use(cors({ origin: frontendUrl, credentials: true }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

app.use(createHttpsEnforcement());

app.use(createRateLimiter({
  windowMs: 60_000,
  max: 300,
  maxEntries: 10_000,
  message: 'Too many requests. Please try again shortly.'
}));

app.get('/api/time', (req, res) => {
  const now = new Date();
  res.json({ now: now.getTime(), iso: now.toISOString(), timezone: 'UTC' });
});

app.get('/api/health', async (req, res) => {
  let databaseOk = false;
  try { await query('SELECT 1'); databaseOk = true; } catch { }
  const storage = await probeStorageBucket();
  const email = getEmailStatus();
  const dependencies = {
    database: databaseOk,
    storage,
    geminiConfigured: isGeminiConfigured(),
    email: { configured: email.configured, verified: email.verified }
  };
  const ok = databaseOk && storage.ok && storage.private;
  res.status(ok ? 200 : 503).json({ ok, service: 'assessly-api', dependencies });
});

app.use('/api/auth', authRoutes);
app.use('/api/public', publicRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/notifications', notificationsRoutes);
app.use('/api/classes', classRoutes);
app.use('/api/assessments', assessmentRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/question-bank', questionBankRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/results', resultRoutes);
app.use('/api/submissions', submissionRoutes);
app.use('/api/evaluations', evaluationRoutes);

app.use((err, req, res, next) => {
  logOperationalError('http_error', err, { method: req.method, path: req.path, status: Number(err.status) || 500 });
  if (res.headersSent) return next(err);
  let status = err.status || 500;
  let message = 'Internal server error';
  if (err.code === 'LIMIT_FILE_SIZE') { status = 413; message = 'The uploaded file exceeds the allowed size limit.'; }
  else if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') { status = 400; message = 'Upload one file per request. Student answers accept one file.'; }
  else if (err.code === 'ER_DUP_ENTRY') { status = 409; message = 'A record with that value already exists'; }
  else if (err.code === 'ER_DATA_TOO_LONG') { status = 400; message = 'One of the supplied values is too long'; }
  else if (err.code === 'EMAIL_SEND_FAILED') { message = 'Verification email could not be sent. Check the SMTP settings and try again.'; }
  else if (err.status && err.message) { message = err.message; }
  const response = { message };
  if (Number(err.retryAfterSeconds) > 0) {
    response.retryAfterSeconds = Number(err.retryAfterSeconds);
    res.setHeader('Retry-After', String(response.retryAfterSeconds));
  }
  res.status(status).json(response);
});

const PORT = Number(process.env.PORT || 5000);

const startServer = async () => {
  try {
    await ensureTestSchema();
    const pendingAccounts = await markActiveUnverifiedAccountsPending();
    if (pendingAccounts) console.warn(`[Auth security] Marked ${pendingAccounts} active unverified account(s) pending and invalidated their sessions.`);
    await verifyEmailTransport();
    await resumePendingGenerationJobs();
    app.listen(PORT, () => {
      console.log(`Assessly API running on http://localhost:${PORT}`);
      runScheduledJobs();
      setInterval(runScheduledJobs, 15 * 60 * 1000).unref();
    });
  } catch (error) {
    logOperationalError('startup_failure', error);
    process.exitCode = 1;
  }
};

if (process.env.VERCEL !== '1') {
  startServer();
}

export default app;
