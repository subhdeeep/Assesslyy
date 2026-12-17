const API = (import.meta.env.VITE_API_URL || '/api').replace(/\/$/, '');

async function request(path, options = {}) {
  const token = sessionStorage.getItem('assesslyToken');
  const headers = { ...(options.headers || {}) };
  if (!(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(options.timeout || 15000));
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;

  try {
    const response = await fetch(`${API}${path}`, { ...options, headers, signal });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && token) {
        sessionStorage.removeItem('assesslyToken');
        sessionStorage.removeItem('assesslyUser');
      }
      const error = new Error(data.message || 'Request failed');
      error.status = response.status;
      error.data = data;
      error.retryAfterSeconds = Number(data.retryAfterSeconds || response.headers.get('Retry-After') || 0) || 0;
      throw error;
    }
    return data;
  } catch (error) {
    if (options.signal?.aborted) throw new Error('Upload cancelled.');
    if (error.name === 'AbortError') throw new Error(options.timeoutMessage || 'Request timed out. Check the server connection and try again.');
    if (error instanceof TypeError && /fetch/i.test(error.message || '')) {
      throw new Error(`Could not reach the Assessly server at ${API}. Start the backend or set VITE_API_URL for the deployed API.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function getBlob(path, options = {}) {
  const token = sessionStorage.getItem('assesslyToken');
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(options.timeout || 60000));
  const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;

  try {
    const response = await fetch(`${API}${path}`, { headers, signal });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      if (response.status === 401 && token) {
        sessionStorage.removeItem('assesslyToken');
        sessionStorage.removeItem('assesslyUser');
      }
      const error = new Error(data.message || 'Could not preview this file.');
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return await response.blob();
  } catch (error) {
    if (options.signal?.aborted) throw new Error('Preview cancelled.');
    if (error.name === 'AbortError') throw new Error('PDF preview timed out. Please try again.');
    if (error instanceof TypeError && /fetch/i.test(error.message || '')) {
      throw new Error(`Could not reach the Assessly server at ${API}.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function download(path) {
  const token = sessionStorage.getItem('assesslyToken');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`${API}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.message || 'Download failed');
    }
    const blob = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const filename = match ? decodeURIComponent(match[1]) : 'download';
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  } finally {
    clearTimeout(timeout);
  }
}

export const api = {
  get: (path, options = {}) => request(path, options),
  post: (path, body, options = {}) => request(path, { ...options, method: 'POST', body: body instanceof FormData ? body : JSON.stringify(body) }),
  put: (path, body, options = {}) => request(path, { ...options, method: 'PUT', body: JSON.stringify(body) }),
  patch: (path, body, options = {}) => request(path, { ...options, method: 'PATCH', body: JSON.stringify(body) }),
  delete: (path, options = {}) => request(path, { ...options, method: 'DELETE' }),
  blob: getBlob,
  download,
};
