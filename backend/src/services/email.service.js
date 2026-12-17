import nodemailer from 'nodemailer';
import { logOperationalError } from '../utils/production-config.js';

function readSmtpConfig() {
  const host = String(process.env.SMTP_HOST || '').trim();
  const user = String(process.env.SMTP_USER || '').trim();
  const pass = String(process.env.SMTP_PASS || '').trim();
  const from = String(process.env.SMTP_FROM || '').trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = String(process.env.SMTP_SECURE || 'false').trim().toLowerCase() === 'true';
  const configured = Boolean(host && user && pass && from);
  return { host, user, pass, from, port, secure, configured };
}

let transporter = null;
let transporterFingerprint = '';
let lastVerification = null;

function getTransporter() {
  const config = readSmtpConfig();
  if (!config.configured) return null;
  const fingerprint = [config.host, config.port, config.secure, config.user, config.pass, config.from].join('\u001f');
  if (!transporter || transporterFingerprint !== fingerprint) {
    if (transporter) {
      try { transporter.close(); } catch {}
    }
    transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: !config.secure && config.port === 587,
      auth: { user: config.user, pass: config.pass },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000
    });
    transporterFingerprint = fingerprint;
  }
  return transporter;
}

export function isEmailConfigured() {
  return readSmtpConfig().configured;
}

export function getEmailStatus() {
  const config = readSmtpConfig();
  return {
    configured: config.configured,
    host: config.host || null,
    port: config.port,
    secure: config.secure,
    user: config.user || null,
    from: config.from || null,
    verified: lastVerification?.ok === true,
    lastError: lastVerification?.ok === false ? lastVerification.message : null
  };
}

export async function verifyEmailTransport({ silent = false } = {}) {
  const config = readSmtpConfig();
  if (!config.configured) {
    lastVerification = { ok: false, message: 'SMTP is not configured. Fill SMTP_HOST, SMTP_USER, SMTP_PASS, and SMTP_FROM.' };
    if (!silent) console.warn('[SMTP] Not configured. OTP emails will use the development console fallback.');
    return false;
  }

  const mailer = getTransporter();
  try {
    await mailer.verify();
    lastVerification = { ok: true };
    if (!silent) console.log(`[SMTP] Connection verified: ${config.host}:${config.port}`);
    return true;
  } catch (error) {
    lastVerification = { ok: false, message: error?.message || String(error) };
    logOperationalError('smtp_verify_failure', error);
    return false;
  }
}

export async function sendMail({ to, subject, html, text }) {
  const config = readSmtpConfig();
  let mailer = getTransporter();

  if (!mailer) {
    if (process.env.NODE_ENV === 'production') {
      const error = new Error('Email service is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS, and SMTP_FROM.');
      error.status = 503;
      error.code = 'EMAIL_NOT_CONFIGURED';
      throw error;
    }
    console.log(`\n[Assessly dev email]\nTo: ${to}\nSubject: ${subject}\n${text || html}\n`);
    return { devMode: true };
  }

  try {
    // Verify the same transporter that will send the message. This gives a useful
    // SMTP authentication/connection error before attempting the actual message.
    await mailer.verify();
    const result = await mailer.sendMail({ from: config.from, to, subject, text, html });
    lastVerification = { ok: true };
    return result;
  } catch (error) {
    lastVerification = { ok: false, message: error?.message || String(error) };
    logOperationalError('smtp_send_failure', error);

    // Recreate the transporter once in case a stale socket caused the failure.
    try {
      transporter = null;
      transporterFingerprint = '';
      mailer = getTransporter();
      if (mailer) {
        await mailer.verify();
        const retryResult = await mailer.sendMail({ from: config.from, to, subject, text, html });
        lastVerification = { ok: true };
        return retryResult;
      }
    } catch (retryError) {
      lastVerification = { ok: false, message: retryError?.message || String(retryError) };
      logOperationalError('smtp_retry_failure', retryError);
      error.retryError = retryError;
    }

    const wrapped = new Error('Verification email could not be sent. Check the SMTP settings, Gmail App Password, and backend SMTP log.');
    wrapped.status = 502;
    wrapped.code = 'EMAIL_SEND_FAILED';
    wrapped.cause = error;
    throw wrapped;
  }
}
