export function pdfCleanupErrorMessage(error) {
  if (Number(error?.status || error?.data?.status) === 409) {
    return 'This PDF is still in use by an AI job or is being kept for retry. It has not been deleted. Try again after the job finishes; remove its failed AI history entry first if you no longer need to retry it.';
  }
  return error?.message || 'The PDF could not be scheduled for cleanup.';
}
