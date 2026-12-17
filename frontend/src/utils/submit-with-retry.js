const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function submitAssessmentWithRetry({
  submissionId,
  flushAnswers,
  submit,
  readState,
  submitAfterFlushFailure = false,
  waitFn = wait,
  maxAttempts = 3,
  baseDelayMs = 500,
}) {
  try {
    await flushAnswers();
  } catch (error) {
    if (!submitAfterFlushFailure) throw error;
  }
  let lastError;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await submit(submissionId);
    } catch (error) {
      lastError = error;
      const retryable = !Number.isInteger(error?.status) || error.status >= 500 || error.status === 429;
      if (!retryable) throw error;

      let serverState = null;
      try {
        serverState = await readState(submissionId);
      } catch {}
      if (serverState?.status && serverState.status !== 'in_progress') {
        return { ok: true, alreadySubmitted: true, submissionId, status: serverState.status };
      }
      if (attempt + 1 >= maxAttempts) throw error;
      await waitFn(baseDelayMs * 2 ** attempt);
    }
  }

  throw lastError || new Error('Submission could not be confirmed.');
}
