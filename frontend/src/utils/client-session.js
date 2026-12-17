const AUTH_SESSION_KEYS = ['assesslyToken', 'assesslyUser', 'assessly.lastActivity', 'assesslyPendingJoin'];

export function clearAssesslySession(storage) {
  for (const key of AUTH_SESSION_KEYS) storage.removeItem(key);
}
