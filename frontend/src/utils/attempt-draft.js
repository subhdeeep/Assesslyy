export function attemptDraftKey(submissionId) {
  return `assessly.attempt-draft.${submissionId}`;
}

export function readAttemptDraft(storage, submissionId) {
  try {
    const value = JSON.parse(storage.getItem(attemptDraftKey(submissionId)) || 'null');
    return value && typeof value.answers === 'object' && !Array.isArray(value.answers) ? value.answers : {};
  } catch {
    return {};
  }
}

export function writeAttemptDraft(storage, submissionId, answers) {
  const entries = Object.entries(answers || {});
  if (entries.length) storage.setItem(attemptDraftKey(submissionId), JSON.stringify({ answers: Object.fromEntries(entries) }));
  else storage.removeItem(attemptDraftKey(submissionId));
}

export function mergeAttemptDraft(serverAnswers, draftAnswers, questionIds) {
  const validIds = new Set(questionIds.map(String));
  const validDraft = Object.fromEntries(Object.entries(draftAnswers || {}).filter(([id]) => validIds.has(String(id))));
  return { ...serverAnswers, ...validDraft };
}
