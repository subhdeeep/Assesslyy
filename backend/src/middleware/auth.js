import { verifyToken } from '../utils/security.js';
import { query } from '../config/db.js';

export function createAuthMiddleware({ queryFn = query, verifyTokenFn = verifyToken } = {}) {
  return async function auth(req, res, next) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ message: 'Authentication required' });

    let payload;
    try { payload = verifyTokenFn(token); }
    catch {
      return res.status(401).json({ message: 'Invalid or expired session' });
    }

    let rows;
    try {
      rows = await queryFn('SELECT id, role, email, status, email_verified, session_version FROM users WHERE id=? LIMIT 1', [payload.id]);
    } catch {
      return res.status(503).json({ message: 'Authentication is temporarily unavailable. Please try again shortly.' });
    }
    const user = rows[0];
    if (!user || user.status !== 'active' || Number(user.email_verified) !== 1 || Number(payload.sessionVersion ?? -1) !== Number(user.session_version)) {
      return res.status(401).json({ message: 'Account is not active or email is not verified' });
    }
    req.user = user;
    next();
  };
}

export const auth = createAuthMiddleware();

export function requireRole(...roles) {
  return (req, res, next) => roles.includes(req.user.role)
    ? next()
    : res.status(403).json({ message: 'You do not have permission for this action' });
}
