import AdmZip from 'adm-zip';
import { redact } from '../security/redact.js';

/**
 * Reads a Playwright trace.zip (format of Playwright 1.4x–1.5x) and extracts what the platform shows and gives to
 * the AI: the test-step timeline, browser console messages, page errors, failed network requests and the
 * screencast frames. The original trace.zip is kept unchanged for the Playwright Trace Viewer.
 *
 * Every text taken out of the trace is redacted; URLs lose their query strings (tokens live there).
 */

export interface TimelineEntry {
  callId: string;
  title: string;
  category: 'test.step' | 'expect' | 'pw:api' | 'hook' | 'fixture' | 'other';
  depth: number;
  startMs: number; // relative to the first event of the trace
  durationMs: number | null;
  error: string | null;
  selector: string | null;
}

export interface ConsoleEntry {
  type: string;
  text: string;
  atMs: number;
  location: string | null;
}

export interface NetworkFailure {
  method: string;
  url: string;
  status: number | null;
  statusText: string | null;
  failure: string | null;
  atMs: number | null;
}

export interface TraceSummary {
  timeline: TimelineEntry[];
  console: ConsoleEntry[];
  pageErrors: string[];
  network: { total: number; failed: NetworkFailure[] };
  frames: { sha1: string; atMs: number; width: number | null; height: number | null }[];
  failedAtMs: number | null;
}

const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

/** URL without query string and fragment (keeps the path for diagnosis). */
export function safeUrl(u: string): string {
  try {
    const url = new URL(u);
    return `${url.protocol}//${url.host}${url.pathname}${url.search ? '?…' : ''}`;
  } catch {
    return redact(u.split('?')[0] ?? u);
  }
}

function lines(zip: AdmZip, name: string): any[] {
  const entry = zip.getEntry(name);
  if (!entry) return [];
  const out: any[] = [];
  for (const line of entry.getData().toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a truncated last line (trace written while the browser closed): ignore */
    }
  }
  return out;
}

function categoryOf(method: string | undefined, callId: string): TimelineEntry['category'] {
  const m = method ?? callId.split('@')[0] ?? '';
  if (m === 'test.step') return 'test.step';
  if (m === 'expect') return 'expect';
  if (m === 'pw:api') return 'pw:api';
  if (m === 'hook') return 'hook';
  if (m === 'fixture') return 'fixture';
  return 'other';
}

export function parseTrace(zipPath: string): TraceSummary {
  const zip = new AdmZip(zipPath);
  const names = zip.getEntries().map((e) => e.entryName);
  const testEvents = lines(zip, 'test.trace');
  const contextFiles = names.filter((n) => /^\d+-trace\.trace$/.test(n) || n === 'trace.trace');
  const networkFiles = names.filter((n) => /^\d+-trace\.network$/.test(n) || n === 'trace.network');
  const ctxEvents = contextFiles.flatMap((n) => lines(zip, n));
  const netEvents = networkFiles.flatMap((n) => lines(zip, n));

  const times: number[] = [];
  for (const e of [...testEvents, ...ctxEvents]) {
    const t = Number(e.startTime ?? e.time ?? e.timestamp ?? e.monotonicTime);
    if (Number.isFinite(t) && t > 0) times.push(t);
  }
  const t0 = times.length ? Math.min(...times) : 0;
  const rel = (t: unknown) => (Number.isFinite(Number(t)) ? Math.round(Number(t) - t0) : null);

  // ---- timeline from the test runner's events (steps, expects, API calls), nested by parentId
  const before = new Map<string, any>();
  const after = new Map<string, any>();
  for (const e of testEvents) {
    if (e.type === 'before') before.set(e.callId, e);
    else if (e.type === 'after') after.set(e.callId, e);
  }
  const depthOf = (id: string, guard = 0): number => {
    const p = before.get(id)?.parentId;
    return p && guard < 20 ? 1 + depthOf(p, guard + 1) : 0;
  };
  let failedAtMs: number | null = null;
  const timeline: TimelineEntry[] = [];
  for (const [id, b] of before) {
    const a = after.get(id);
    const err = a?.error ? stripAnsi(String(a.error.message ?? a.error)).split('\n')[0]! : null;
    const start = rel(b.startTime) ?? 0;
    const end = a ? rel(a.endTime) : null;
    if (err && (failedAtMs === null || (end ?? start) > failedAtMs)) failedAtMs = end ?? start;
    let selector: string | null = null;
    try {
      const params = typeof b.params === 'string' ? JSON.parse(b.params) : b.params;
      if (params && typeof params.selector === 'string') selector = params.selector;
    } catch {
      /* params not JSON */
    }
    timeline.push({
      callId: id,
      title: redact(stripAnsi(String(b.title ?? b.apiName ?? id))).slice(0, 300),
      category: categoryOf(b.method, id),
      depth: depthOf(id),
      startMs: start,
      durationMs: end !== null ? Math.max(0, end - start) : null,
      error: err ? redact(err).slice(0, 500) : null,
      selector: selector ? redact(selector).slice(0, 300) : null,
    });
  }
  timeline.sort((x, y) => x.startMs - y.startMs);
  const testError = testEvents.find((e) => e.type === 'error');
  if (testError && failedAtMs === null) failedAtMs = timeline.length ? timeline[timeline.length - 1]!.startMs : null;

  // ---- browser console and page errors
  const consoleEntries: ConsoleEntry[] = [];
  const pageErrors: string[] = [];
  for (const e of ctxEvents) {
    if (e.type === 'console') {
      const loc = e.location?.url ? `${safeUrl(e.location.url)}:${e.location.lineNumber ?? 0}` : null;
      const text = String(e.text ?? '').replace(/(?:https?|wss?):\/\/[^\s'"]+/g, (u) => safeUrl(u.replace(/^ws/, 'http')).replace(/^http/, u.startsWith('ws') ? 'ws' : 'http'));
      consoleEntries.push({ type: String(e.messageType ?? 'log'), text: redact(text).slice(0, 1000), atMs: rel(e.time) ?? 0, location: loc });
    } else if (e.type === 'event' && (e.method === 'pageError' || e.method === 'pageerror')) {
      const err = e.params?.error?.error ?? e.params?.error ?? {};
      pageErrors.push(redact(String(err.message ?? JSON.stringify(err))).slice(0, 1000));
    }
  }

  // ---- network: failed (status >= 400) and aborted (status <= 0 or failure text) requests
  const failed: NetworkFailure[] = [];
  for (const e of netEvents) {
    const s = e.snapshot;
    if (!s?.request) continue;
    const status = typeof s.response?.status === 'number' ? s.response.status : null;
    const failure = s._failureText ?? s.response?._failureText ?? null;
    if ((status !== null && (status >= 400 || status <= 0)) || failure) {
      failed.push({
        method: String(s.request.method ?? ''),
        url: safeUrl(String(s.request.url ?? '')),
        status: status !== null && status > 0 ? status : null,
        statusText: status !== null && status > 0 ? (s.response?.statusText ?? null) : 'no response (aborted or failed)',
        failure: failure ? redact(String(failure)).slice(0, 300) : null,
        atMs: rel(s._monotonicTime ? Number(s._monotonicTime) * 1000 : undefined),
      });
    }
  }

  // ---- screencast frames (present when the trace records screenshots)
  const frames = ctxEvents
    .filter((e) => e.type === 'screencast-frame' && e.sha1)
    .map((e) => ({ sha1: String(e.sha1), atMs: rel(e.timestamp) ?? 0, width: e.width ?? null, height: e.height ?? null }));

  return { timeline, console: consoleEntries, pageErrors, network: { total: netEvents.length, failed }, frames, failedAtMs };
}

/** The last screencast frame at or before the failure (the viewport the user would have seen). */
export function extractFrame(zipPath: string, summary: TraceSummary): Buffer | null {
  if (!summary.frames.length) return null;
  const limit = summary.failedAtMs ?? Number.POSITIVE_INFINITY;
  const candidates = summary.frames.filter((f) => f.atMs <= limit + 500);
  const frame = (candidates.length ? candidates : summary.frames)[(candidates.length ? candidates : summary.frames).length - 1]!;
  const zip = new AdmZip(zipPath);
  const entry = zip.getEntry(`resources/${frame.sha1}`);
  return entry ? entry.getData() : null;
}

/**
 * Elements in the trace's DOM snapshots whose text contains one of the terms, with their ancestors' tag, class and
 * inline style (e.g. `span.badge style="color: white; background-color: green"`). Snapshots are searched from the
 * latest backwards; unchanged nodes in later snapshots are back-references, so the latest snapshot that literally
 * contains the text shows the element as it last changed. Returns at most `max` findings.
 */
export function domEvidence(zipPath: string, terms: string[], max = 4): string[] {
  const wanted = [...new Set(terms.map((t) => t.trim().toLowerCase()).filter((t) => t.length >= 3))];
  if (!wanted.length) return [];
  const zip = new AdmZip(zipPath);
  const names = zip.getEntries().map((e) => e.entryName).filter((n) => /^\d+-trace\.trace$/.test(n) || n === 'trace.trace');
  const snapshots = names.flatMap((n) => lines(zip, n)).filter((e) => e.type === 'frame-snapshot' && e.snapshot?.html);
  const describe = (node: any[]) => {
    const [tag, attrs] = node as [string, Record<string, string> | undefined];
    const a = attrs && typeof attrs === 'object' && !Array.isArray(attrs) ? attrs : {};
    const cls = a.class ? `.${String(a.class).trim().split(/\s+/).slice(0, 4).join('.')}` : '';
    const role = a.role ? ` role="${a.role}"` : '';
    const style = a.style ? ` style="${String(a.style).slice(0, 300)}"` : '';
    return `<${String(tag).toLowerCase()}${cls ? ` class="${cls.slice(1).replace(/\./g, ' ')}"` : ''}${role}${style}>`;
  };
  const found: string[] = [];
  const seen = new Set<string>();
  for (let i = snapshots.length - 1; i >= 0 && found.length < max; i--) {
    const walk = (node: any, chain: any[][]) => {
      if (found.length >= max) return;
      if (typeof node === 'string') {
        const text = node.toLowerCase();
        if (wanted.some((w) => text.includes(w))) {
          const key = `${node.trim()}|${chain.slice(-3).map(describe).join('')}`;
          if (seen.has(key)) return;
          seen.add(key);
          const ancestors = chain.slice(-3).map(describe).join(' > ');
          found.push(redact(`${ancestors} text "${node.trim().slice(0, 160)}"`).slice(0, 900));
        }
        return;
      }
      if (!Array.isArray(node) || typeof node[0] !== 'string') return; // back-reference [[a, b]] or malformed
      const hasAttrs = node[1] && typeof node[1] === 'object' && !Array.isArray(node[1]);
      for (const child of node.slice(hasAttrs ? 2 : 1)) walk(child, [...chain, node]);
    };
    walk(snapshots[i].snapshot.html, []);
  }
  return found;
}

/** Search terms for domEvidence from an error message: locator texts, quoted strings and capitalised phrases. */
export function domTermsFromError(error: string | null): string[] {
  if (!error) return [];
  const first = stripAnsi(error).split('\n').find((l) => l.trim()) ?? '';
  const quoted = [...first.matchAll(/["'“]([^"'”]{3,60})["'”]/g)].map((m) => m[1]!);
  const located = [...error.matchAll(/(?:hasText:\s*\/|name:\s*['"/]|getByText\(\s*['"/]|text=)([^/'"]{3,40})/gi)].map((m) => m[1]!);
  const capitalised = [...first.matchAll(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\b/g)].map((m) => m[1]!).filter((p) => !/^(Error|Expected|Received|Timeout)\b/.test(p));
  return [...new Set([...located, ...quoted, ...capitalised])].slice(0, 6);
}

/** Compact text of the trace for an AI prompt: steps around the failure, console errors, failed requests. */
export function traceForPrompt(t: TraceSummary, maxSteps = 40): string {
  const steps = t.timeline.filter((s) => s.category !== 'fixture' && s.category !== 'hook');
  const failIdx = steps.findIndex((s) => s.error);
  const from = Math.max(0, (failIdx >= 0 ? failIdx : steps.length) - maxSteps + 5);
  const shown = steps.slice(from, from + maxSteps);
  const lines = [
    'Steps (relative ms, category, title, duration, error):',
    ...shown.map((s) => `${'  '.repeat(Math.min(s.depth, 4))}${s.startMs}ms [${s.category}] ${s.title}${s.durationMs !== null ? ` (${s.durationMs}ms)` : ''}${s.error ? ` -> ERROR: ${s.error}` : ''}`),
    `Console errors/warnings (${t.console.filter((c) => c.type === 'error' || c.type === 'warning').length}):`,
    ...t.console.filter((c) => c.type === 'error' || c.type === 'warning').slice(-15).map((c) => `  ${c.atMs}ms ${c.type}: ${c.text.slice(0, 250)}`),
    `Page errors (${t.pageErrors.length}):`,
    ...t.pageErrors.slice(-5).map((e) => `  ${e.slice(0, 300)}`),
    `Failed network requests (${t.network.failed.length} of ${t.network.total}):`,
    ...t.network.failed.slice(-20).map((n) => `  ${n.atMs ?? '?'}ms ${n.method} ${n.url} -> ${n.status ?? n.statusText}${n.failure ? ` (${n.failure})` : ''}`),
  ];
  return lines.join('\n');
}
