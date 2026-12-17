export async function uploadTeacherPdf(file, { createIntent, uploadSigned, complete, cancelPending, signal }) {
  let pendingId = null;
  try {
    let intent;
    try { intent = await createIntent(file); }
    catch (error) { throw Object.assign(error, { uploadStage: 'Prepare upload' }); }
    pendingId = intent?.file?.id;
    if (!pendingId || !intent?.signedUrl) throw new Error('The upload could not be prepared.');
    if (signal?.aborted) throw new DOMException('Upload cancelled.', 'AbortError');
    await uploadSigned(intent.signedUrl, file, signal);
    if (signal?.aborted) throw new DOMException('Upload cancelled.', 'AbortError');
    try { return await complete(pendingId); }
    catch (firstError) {
      // Completion is idempotent. Retry once after a network timeout or
      // transient server failure so a committed upload is not misreported as
      // failed when only the response was lost.
      if (signal?.aborted) throw firstError;
      if (firstError?.status && firstError.status < 500) throw Object.assign(firstError, { fileId: pendingId });
      try { return await complete(pendingId); }
      catch (error) { throw Object.assign(error, { uploadStage: 'Verify and save upload', fileId: pendingId }); }
    }
  } catch (error) {
    if (pendingId != null) {
      try { await cancelPending(pendingId); } catch {}
    }
    if (signal?.aborted || error?.name === 'AbortError') {
      throw Object.assign(new Error('Upload cancelled.'), { name: 'AbortError', uploadStage: 'Supabase transfer' });
    }
    throw error;
  }
}

export function uploadSignedPdf(url, file, { signal, onProgress, xhrFactory = () => new XMLHttpRequest() } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = xhrFactory();
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      callback(value);
    };
    const abort = () => xhr.abort();
    xhr.open('PUT', url, true);
    xhr.setRequestHeader('Content-Type', 'application/pdf');
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) onProgress?.(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300
      ? finish(resolve)
      : finish(reject, Object.assign(new Error(`Supabase transfer failed with status ${xhr.status}.`), { uploadStage: 'Supabase transfer', status: xhr.status }));
    xhr.onerror = () => finish(reject, Object.assign(new Error('Supabase transfer failed: network request failed.'), { uploadStage: 'Supabase transfer' }));
    xhr.onabort = () => finish(reject, new DOMException('Upload cancelled.', 'AbortError'));
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}
