import { redact } from '../security/redact.js';

/**
 * Low-level Azure DevOps REST client: PAT basic authentication, api-version handling, retry on throttling
 * and transient errors, and error messages that never contain the PAT or the Authorization header.
 *
 * `fetchImpl` is injectable so integration tests can run against a mocked Azure DevOps.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class AzureDevOpsError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: 'NOT_CONFIGURED' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'BAD_REQUEST' | 'CONFLICT' | 'THROTTLED' | 'SERVER' | 'NETWORK' | 'WRITE_DISABLED',
  ) {
    super(message);
    this.name = 'AzureDevOpsError';
  }
}

export interface AzureDevOpsClientOptions {
  orgUrl: string;
  project: string;
  pat: string;
  apiVersion: string;
  fetchImpl?: FetchLike;
  maxRetries?: number;
  timeoutMs?: number;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  /** Raw body (attachments). */
  rawBody?: Buffer;
  contentType?: string;
  query?: Record<string, string | number | boolean | undefined>;
  /** Org-level (no project segment) resource. */
  orgLevel?: boolean;
  apiVersion?: string;
}

export class AzureDevOpsClient {
  private readonly auth: string;
  private readonly fetchImpl: FetchLike;
  readonly orgUrl: string;
  readonly project: string;
  readonly apiVersion: string;

  constructor(private readonly opts: AzureDevOpsClientOptions) {
    this.orgUrl = opts.orgUrl.replace(/\/+$/, '');
    this.project = opts.project;
    this.apiVersion = opts.apiVersion;
    this.auth = `Basic ${Buffer.from(`:${opts.pat}`).toString('base64')}`;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  url(path: string, opts: Pick<RequestOptions, 'query' | 'orgLevel' | 'apiVersion'> = {}): string {
    const base = opts.orgLevel ? this.orgUrl : `${this.orgUrl}/${encodeURIComponent(this.project)}`;
    const u = new URL(`${base}/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    if (!u.searchParams.has('api-version')) u.searchParams.set('api-version', opts.apiVersion ?? this.apiVersion);
    return u.toString();
  }

  /** URL of a work item as used in relations (`vstfs`-style API url). */
  workItemApiUrl(id: number): string {
    return `${this.orgUrl}/_apis/wit/workItems/${id}`;
  }

  async request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const method = opts.method ?? 'GET';
    const url = this.url(path, opts);
    const headers: Record<string, string> = { Authorization: this.auth, Accept: 'application/json' };
    let body: BodyInit | undefined;
    if (opts.rawBody) {
      body = new Uint8Array(opts.rawBody);
      headers['Content-Type'] = opts.contentType ?? 'application/octet-stream';
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers['Content-Type'] = opts.contentType ?? 'application/json';
    }
    const maxRetries = this.opts.maxRetries ?? 3;
    const safePath = redact(path.split('?')[0] ?? path);

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(this.opts.timeoutMs ?? 60_000), redirect: 'manual' });
      } catch (err) {
        if (attempt < maxRetries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new AzureDevOpsError(`Azure DevOps request failed (${method} ${safePath}): ${redact(String((err as Error).message ?? err))}`, null, 'NETWORK');
      }
      // A 203 or a redirect to a sign-in page means the PAT was not accepted.
      if (res.status === 203 || (res.status >= 300 && res.status < 400)) {
        throw new AzureDevOpsError('Azure DevOps did not accept the PAT (redirected to sign-in). Check AZURE_DEVOPS_PAT and its expiry.', res.status, 'UNAUTHORIZED');
      }
      if ((res.status === 429 || res.status === 503 || res.status === 502) && attempt < maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 30_000) : backoff(attempt));
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        let message = text;
        try {
          message = (JSON.parse(text) as { message?: string }).message ?? text;
        } catch {
          /* not JSON */
        }
        const detail = redact(message).slice(0, 500);
        const code =
          res.status === 401 ? 'UNAUTHORIZED'
          : res.status === 403 ? 'FORBIDDEN'
          : res.status === 404 ? 'NOT_FOUND'
          : res.status === 409 ? 'CONFLICT'
          : res.status === 429 ? 'THROTTLED'
          : res.status >= 500 ? 'SERVER'
          : 'BAD_REQUEST';
        throw new AzureDevOpsError(`Azure DevOps ${method} ${safePath} returned ${res.status}: ${detail}`, res.status, code);
      }
      if (res.status === 204) return undefined as T;
      const ct = res.headers.get('content-type') ?? '';
      if (!ct.includes('json')) {
        const text = await res.text();
        if (/<html/i.test(text)) throw new AzureDevOpsError('Azure DevOps returned an HTML page (likely a sign-in page): the PAT was not accepted.', res.status, 'UNAUTHORIZED');
        return text as unknown as T;
      }
      return (await res.json()) as T;
    }
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
function backoff(attempt: number) {
  return Math.min(500 * 2 ** attempt, 8000);
}
