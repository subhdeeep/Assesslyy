import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

function jwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET must be configured with at least 32 characters.');
  }
  return secret;
}

export function tokenFor(user) {
  return jwt.sign({ id: user.id, role: user.role, sessionVersion: Number(user.session_version ?? user.sessionVersion ?? 0) }, jwtSecret(), {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d'
  });
}

export function verifyToken(token) {
  return jwt.verify(token, jwtSecret());
}

export function randomCode(length = 6) {
  return crypto.randomBytes(Math.ceil(length / 2)).toString('hex').slice(0, length).toUpperCase();
}

export function safeFilename(originalName = 'file') {
  const base = String(originalName).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-140) || 'file';
  return `${crypto.randomUUID()}-${base}`;
}
