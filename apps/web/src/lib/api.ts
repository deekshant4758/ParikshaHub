export class ApiError extends Error {
  status: number;
  code?: string;
  body?: any;
  constructor(message: string, status: number, body?: any) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = body?.error;
    this.body = body;
  }
}

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem('parikshahub.token');
  } catch {
    return null;
  }
}

interface ReqOpts {
  method?: string;
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
  raw?: boolean;
  headers?: Record<string, string>;
}

export async function apiFetch<T = any>(path: string, opts: ReqOpts = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json', ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const token = opts.token === undefined ? getStoredToken() : opts.token;
  if (token) headers.authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError('Cannot reach the ParikshaHub API. Is the server running?', 0);
  }
  if (res.status === 401 && token) {
    try {
      window.dispatchEvent(new Event('parikshahub:unauthorized'));
    } catch {
      /* non-browser environment */
    }
  }
  if (opts.raw) {
    if (!res.ok) {
      let body: any;
      try {
        body = await res.json();
      } catch {
        body = undefined;
      }
      throw new ApiError(body?.message ?? `Request failed (${res.status})`, res.status, body);
    }
    return res as unknown as T;
  }
  const text = await res.text();
  let body: any = undefined;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  if (!res.ok) {
    const message =
      (body && typeof body === 'object' && (body.message || body.error)) ||
      (typeof body === 'string' && body.slice(0, 160)) ||
      `Request failed (${res.status})`;
    throw new ApiError(String(message), res.status, body);
  }
  return body as T;
}

export const api = {
  get<T = any>(path: string, opts: Omit<ReqOpts, 'method' | 'body'> = {}) {
    return apiFetch<T>(path, { ...opts, method: 'GET' });
  },
  post<T = any>(path: string, body?: unknown, opts: Omit<ReqOpts, 'method' | 'body'> = {}) {
    return apiFetch<T>(path, { ...opts, method: 'POST', body: body ?? {} });
  },
  put<T = any>(path: string, body?: unknown, opts: Omit<ReqOpts, 'method' | 'body'> = {}) {
    return apiFetch<T>(path, { ...opts, method: 'PUT', body: body ?? {} });
  },
};

export function qs(params: Record<string, string | number | boolean | undefined | null>) {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  }
  const str = s.toString();
  return str ? `?${str}` : '';
}
