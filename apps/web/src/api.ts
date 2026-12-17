import { notifications } from '@mantine/notifications';

/** Thin REST client. The reviewer name is sent as X-QA-User so approvals are attributed. */

const USER_KEY = 'aqa.reviewer';
const TOKEN_KEY = 'aqa.apiToken';

export const reviewer = {
  get: () => localStorage.getItem(USER_KEY) ?? '',
  set: (v: string) => localStorage.setItem(USER_KEY, v.trim()),
};
export const apiToken = {
  get: () => sessionStorage.getItem(TOKEN_KEY) ?? '',
  set: (v: string) => sessionStorage.setItem(TOKEN_KEY, v.trim()),
};

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
  }
}

export async function api<T = any>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const user = reviewer.get();
  if (user) headers['x-qa-user'] = user;
  const token = apiToken.get();
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const details = Array.isArray(data?.details) ? ` (${data.details.map((d: any) => `${d.path}: ${d.message}`).join('; ')})` : '';
    throw new ApiError(`${data?.message ?? res.statusText}${details}`, res.status, data?.error ?? 'ERROR');
  }
  return data as T;
}

export const get = <T = any>(url: string) => api<T>('GET', url);
export const post = <T = any>(url: string, body: unknown = {}) => api<T>('POST', url, body);
export const patch = <T = any>(url: string, body: unknown) => api<T>('PATCH', url, body);
export const del = <T = any>(url: string) => api<T>('DELETE', url);

export function notifyError(err: unknown) {
  notifications.show({ color: 'red', title: 'Action failed', message: err instanceof Error ? err.message : String(err), autoClose: 10000 });
}
export function notifyOk(message: string) {
  notifications.show({ color: 'teal', title: 'Done', message });
}

/** Adds the API token to links opened in a new tab (evidence, reports). */
export function withToken(url: string) {
  const t = apiToken.get();
  return t ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(t)}` : url;
}
