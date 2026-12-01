import { API, VERSION, readToken } from './config.js';

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: any) { super(message); }
}

/** Calls the forgein API with the saved token. Throws ApiError with the server's message on failure. */
export async function api<T = any>(pathname: string, init: RequestInit & { auth?: boolean; timeoutMs?: number } = {}): Promise<T> {
  const headers: Record<string, string> = { 'user-agent': `forgein-cli/${VERSION}`, ...(init.headers as Record<string, string> ?? {}) };
  if (init.body && !headers['content-type']) headers['content-type'] = 'application/json';
  if (process.env['FORGEIN_NO_TELEMETRY'] === '1') headers['x-no-telemetry'] = '1';
  if (init.auth !== false) {
    const token = readToken();
    if (!token) throw new ApiError(401, 'Not signed in. Run `forgein login`.');
    headers['authorization'] = `Bearer ${token}`;
  }
  let res: Response;
  try {
    res = await fetch(API + pathname, { ...init, headers, signal: AbortSignal.timeout(init.timeoutMs ?? 15_000) });
  } catch {
    throw new ApiError(0, `Could not reach ${API}. Check your connection.`);
  }
  const text = await res.text();
  let body: any = text;
  try { body = text ? JSON.parse(text) : null; } catch { /* plain text */ }
  if (!res.ok) {
    if (res.status === 401 && init.auth !== false) throw new ApiError(401, 'Your sign-in has expired or was revoked. Run `forgein login`.', body);
    const msg = (body && typeof body === 'object' && (body.issues?.[0]?.message ?? body.error_description ?? body.error)) || `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, String(msg), body);
  }
  return body as T;
}
