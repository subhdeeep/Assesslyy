import { createClient } from '@supabase/supabase-js';

const bucket = String(process.env.SUPABASE_STORAGE_BUCKET || 'assessly-files');
let client;

function storageStatus(error, fallback = 502) {
  if (String(error?.error || error?.code || '').toLowerCase().includes('notfound') ||
      /object.{0,20}not found|not found.{0,20}object/i.test(String(error?.message || ''))) return 404;
  const status = Number(error?.statusCode || error?.status || error?.statusCodeValue);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : fallback;
}

function storageFailure(error, fallback = 502) {
  return Object.assign(new Error('Supabase Storage operation failed.'), {
    status: storageStatus(error, fallback),
    code: String(error?.error || error?.code || 'SUPABASE_STORAGE_ERROR').slice(0, 80)
  });
}

export function getStorageClient() {
  const url = String(process.env.SUPABASE_URL || '').trim();
  const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!url || !key) {
    const error = new Error('Supabase Storage is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in backend/.env.');
    error.status = 503;
    throw error;
  }
  if (!client) client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

export async function probeStorageBucket({ storageClient, bucketName = bucket } = {}) {
  try {
    const clientToCheck = storageClient || getStorageClient();
    const { data, error } = await clientToCheck.storage.getBucket(bucketName);
    const ok = !error && Boolean(data);
    return { ok, private: ok && data.public === false };
  } catch {
    return { ok: false, private: false };
  }
}

export function storageObjectKey(storagePath) {
  const value = String(storagePath || '');
  return value.startsWith('supabase:') ? value.slice('supabase:'.length) : null;
}

export async function createSignedUpload(objectKey, contentType, upsert = false) {
  const { data, error } = await getStorageClient()
    .storage.from(bucket)
    .createSignedUploadUrl(objectKey, { upsert });

  if (error) throw Object.assign(new Error(error.message), { status: 502 });

  return { ...data, contentType, bucket };
}

export async function uploadObject(objectKey, buffer, contentType) {
  const { data, error } = await getStorageClient().storage.from(bucket).upload(objectKey, buffer, { contentType, upsert: false });
  if (error) throw Object.assign(new Error(error.message), { status: 502 });
  return data;
}

export async function downloadObject(objectKey, { includeCause = false } = {}) {
  const { data, error } = await getStorageClient().storage.from(bucket).download(objectKey);
  if (error) {
    const failure = storageFailure(error);
    if (includeCause) failure.cause = error;
    throw failure;
  }
  return Buffer.from(await data.arrayBuffer());
}

export async function inspectObjectPrefix(objectKey, maxBytes = 1024) {
  const signedUrl = await createSignedDownload(objectKey, 60);
  let response;
  try {
    response = await fetch(signedUrl, { headers: { Range: `bytes=0-${Math.max(0, maxBytes - 1)}` } });
  } catch (error) {
    throw Object.assign(new Error('Could not inspect the uploaded object in Supabase.'), { status: 502, cause: error });
  }
  if (!response.ok) throw Object.assign(new Error('The uploaded object could not be read from Supabase.'), { status: response.status });
  const contentRange = response.headers.get('content-range') || '';
  const rangeSize = contentRange.match(/\/(\d+)$/)?.[1];
  const contentLength = response.headers.get('content-length');
  const sizeBytes = Number(rangeSize || contentLength);
  if (!response.body?.getReader) {
    const prefix = Buffer.from(await response.arrayBuffer()).subarray(0, maxBytes);
    return { prefix, sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : null };
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value).subarray(0, maxBytes - total);
      chunks.push(chunk);
      total += chunk.length;
    }
  } finally {
    try { await reader.cancel(); } catch {}
  }
  return { prefix: Buffer.concat(chunks, total), sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : null };
}

export async function createSignedDownload(objectKey, expiresIn = 60) {
  const { data, error } = await getStorageClient().storage.from(bucket).createSignedUrl(objectKey, expiresIn, { download: true });
  if (error) throw Object.assign(new Error(error.message), { status: 502 });
  return data.signedUrl;
}

export async function removeObject(objectKey) {
  const { error } = await getStorageClient().storage.from(bucket).remove([objectKey]);
  if (error) throw storageFailure(error);
}

export async function verifyObject(objectKey) {
  const { data, error } = await getStorageClient().storage.from(bucket).createSignedUrl(objectKey, 30);
  if (error) throw storageFailure(error, 404);
  return Boolean(data?.signedUrl);
}

export async function listStorageObjectKeys({ pageSize = 1000 } = {}) {
  const storage = getStorageClient().storage.from(bucket);
  const pendingPrefixes = [''];
  const objectKeys = [];
  while (pendingPrefixes.length) {
    const prefix = pendingPrefixes.shift();
    let offset = 0;
    while (true) {
      const { data, error } = await storage.list(prefix, {
        limit: pageSize,
        offset,
        sortBy: { column: 'name', order: 'asc' }
      });
      if (error) throw storageFailure(error);
      const items = Array.isArray(data) ? data : [];
      for (const item of items) {
        const key = `${prefix}${item.name}`;
        if (item.id == null) pendingPrefixes.push(`${key}/`);
        else objectKeys.push(key);
      }
      if (items.length < pageSize) break;
      offset += pageSize;
    }
  }
  return objectKeys;
}
