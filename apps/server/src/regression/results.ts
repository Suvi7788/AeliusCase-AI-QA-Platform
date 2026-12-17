import fs from 'node:fs';
import path from 'node:path';
import type { ExecutionStatus } from '@aqa/shared';
import { redact } from '../security/redact.js';

/**
 * Normalises a Playwright JSON report into per-test results with evidence, and joins the regression
 * framework's own failure analysis (analysis.json, schema 6) to each failed test.
 */

export interface NormalizedAttachment {
  name: string;
  kind: 'screenshot' | 'trace' | 'video' | 'log' | 'page-snapshot' | 'other';
  contentType: string | null;
  absPath: string;
}

export interface NormalizedResult {
  title: string; // full title: describe › test
  shortTitle: string;
  file: string | null;
  line: number | null;
  playwrightTestId: string | null;
  status: ExecutionStatus;
  rawStatus: string;
  durationMs: number;
  retries: number;
  errorMessage: string | null;
  errorStack: string | null;
  stdout: string | null;
  annotations: { type: string; description?: string }[];
  tags: string[];
  attachments: NormalizedAttachment[];
  /** Every attempt: the first run and each retry, in order. */
  attempts: NormalizedAttempt[];
  /** Failed at least once, then passed on retry. */
  flaky: boolean;
  /** The final attempt ended in a Playwright time-out (status is 'Failed'). */
  timedOut: boolean;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface NormalizedAttempt {
  attemptNo: number;
  status: ExecutionStatus;
  rawStatus: string;
  startedAt: string | null;
  durationMs: number;
  errorMessage: string | null;
  errorStack: string | null;
  errorLocation: string | null;
  stdout: string | null;
  stderr: string | null;
  attachments: NormalizedAttachment[];
}

/** Status of one attempt (Playwright result status). */
export function mapAttemptStatus(status: string | undefined): ExecutionStatus {
  if (status === 'passed') return 'Passed';
  if (status === 'failed' || status === 'timedOut') return 'Failed';
  if (status === 'skipped') return 'Skipped';
  return 'Not Run';
}

export interface ParsedReport {
  results: NormalizedResult[];
  globalErrors: string[];
  stats: { expected: number; unexpected: number; flaky: number; skipped: number; durationMs: number } | null;
}

const stripAnsi = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');

function kindOf(name: string, contentType: string | null, p: string | null): NormalizedAttachment['kind'] {
  const n = `${name} ${contentType ?? ''} ${p ?? ''}`.toLowerCase();
  if (n.includes('error-context')) return 'page-snapshot';
  if (n.includes('trace')) return 'trace';
  if (n.includes('screenshot') || n.includes('image/')) return 'screenshot';
  if (n.includes('video')) return 'video';
  if (n.includes('text/plain') || n.includes('.log') || n.includes('stdout') || n.includes('stderr')) return 'log';
  return 'other';
}

/** Maps Playwright's test outcome to the platform's execution status. */
export function mapStatus(testStatus: string, lastResultStatus: string | undefined): ExecutionStatus {
  switch (testStatus) {
    case 'expected':
    case 'flaky':
      return lastResultStatus === 'skipped' ? 'Skipped' : 'Passed';
    case 'unexpected':
      return lastResultStatus === 'interrupted' ? 'Not Run' : 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      return 'Not Run';
  }
}

export function parsePlaywrightJson(jsonText: string): ParsedReport {
  const json = JSON.parse(jsonText);
  const results: NormalizedResult[] = [];
  const visit = (suite: any, titles: string[]) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const runs: any[] = test.results ?? [];
        const last = runs[runs.length - 1];
        const err = last?.error ?? (last?.errors ?? [])[0] ?? null;
        const attachments: NormalizedAttachment[] = [];
        for (const r of runs) {
          for (const a of r.attachments ?? []) {
            if (!a.path) continue;
            attachments.push({ name: a.name, kind: kindOf(a.name, a.contentType ?? null, a.path), contentType: a.contentType ?? null, absPath: a.path });
          }
        }
        const stdout = (last?.stdout ?? []).map((o: any) => o.text ?? '').join('').slice(0, 20_000);
        const fullTitle = [...titles, spec.title].filter(Boolean).join(' › ');
        const attempts: NormalizedAttempt[] = runs.map((r, i) => {
          const e = r.error ?? (r.errors ?? [])[0] ?? null;
          const loc = r.errorLocation ?? e?.location ?? null;
          const out = (arr: any[]) => {
            const t = (arr ?? []).map((o: any) => o.text ?? '').join('').slice(0, 20_000);
            return t ? redact(stripAnsi(t)) : null;
          };
          return {
            attemptNo: (typeof r.retry === 'number' ? r.retry : i) + 1,
            status: mapAttemptStatus(r.status),
            rawStatus: String(r.status ?? 'unknown'),
            startedAt: r.startTime ?? null,
            durationMs: Math.round(r.duration ?? 0),
            errorMessage: e?.message ? redact(stripAnsi(e.message)).slice(0, 8000) : null,
            errorStack: e?.stack ? redact(stripAnsi(e.stack)).slice(0, 16000) : null,
            errorLocation: loc?.file ? `${String(loc.file).replace(/\\/g, '/')}:${loc.line ?? 0}:${loc.column ?? 0}` : null,
            stdout: out(r.stdout),
            stderr: out(r.stderr),
            attachments: (r.attachments ?? []).filter((a: any) => a.path).map((a: any) => ({ name: a.name, kind: kindOf(a.name, a.contentType ?? null, a.path), contentType: a.contentType ?? null, absPath: a.path })),
          };
        });
        const firstStart = attempts.find((a) => a.startedAt)?.startedAt ?? null;
        const lastAttempt = attempts[attempts.length - 1];
        const finishedAt = lastAttempt?.startedAt ? new Date(new Date(lastAttempt.startedAt).getTime() + lastAttempt.durationMs).toISOString() : null;
        results.push({
          attempts,
          flaky: test.status === 'flaky',
          timedOut: last?.status === 'timedOut',
          startedAt: firstStart,
          finishedAt,
          title: fullTitle,
          shortTitle: spec.title,
          file: spec.file ? `tests/${String(spec.file).replace(/\\/g, '/')}`.replace(/^tests\/tests\//, 'tests/') : null,
          line: spec.line ?? null,
          playwrightTestId: spec.id ?? null,
          status: mapStatus(test.status, last?.status),
          rawStatus: `${test.status}/${last?.status ?? 'none'}`,
          durationMs: runs.reduce((n, r) => n + (r.duration ?? 0), 0),
          retries: Math.max(0, runs.length - 1),
          errorMessage: err?.message ? redact(stripAnsi(err.message)).slice(0, 8000) : null,
          errorStack: err?.stack ? redact(stripAnsi(err.stack)).slice(0, 16000) : null,
          stdout: stdout ? redact(stripAnsi(stdout)) : null,
          annotations: test.annotations ?? spec.annotations ?? [],
          tags: spec.tags ?? [],
          attachments,
        });
      }
    }
    for (const child of suite.suites ?? []) {
      const isFile = /\.(spec|test)\.(js|ts|mjs|cjs)$/.test(child.title ?? '');
      visit(child, isFile ? titles : [...titles, child.title]);
    }
  };
  for (const s of json.suites ?? []) visit(s, []);
  const globalErrors = (json.errors ?? []).map((e: any) => redact(stripAnsi(e.message ?? String(e))).slice(0, 4000));
  const stats = json.stats
    ? { expected: json.stats.expected ?? 0, unexpected: json.stats.unexpected ?? 0, flaky: json.stats.flaky ?? 0, skipped: json.stats.skipped ?? 0, durationMs: Math.round(json.stats.duration ?? 0) }
    : null;
  return { results, globalErrors, stats };
}

/** Finds the platform test case id of a result: annotation `aqa-test-case`, or an `@AQA-<id>` tag in the title. */
export function testCaseIdOf(r: Pick<NormalizedResult, 'annotations' | 'title' | 'tags'>): number | null {
  const ann = r.annotations.find((a) => a.type === 'aqa-test-case');
  if (ann?.description && /^\d+$/.test(ann.description)) return Number(ann.description);
  const m = `${r.title} ${r.tags.join(' ')}`.match(/@AQA-(\d+)\b/);
  return m ? Number(m[1]) : null;
}

export interface AnalyzerEntry {
  category: string | null;
  confidence: number | null;
  rootCause: string | null;
  recommendation: string | null;
  source: string | null;
  isMock: boolean;
}

/** Reads the framework's analysis.json and indexes its failures by title (and file). */
export function readAnalyzerReport(file: string): { isMock: boolean; provider: string | null; byTitle: Map<string, AnalyzerEntry>; summary: unknown } | null {
  if (!fs.existsSync(file)) return null;
  let json: any;
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const byTitle = new Map<string, AnalyzerEntry>();
  for (const f of json.failures ?? []) {
    const own = f.testDiagnosis?.assessment;
    const entry: AnalyzerEntry = {
      category: own?.category ?? f.classification?.category ?? null,
      confidence: typeof own?.confidence === 'number' ? own.confidence : (f.classification?.confidenceScore ?? f.classification?.score ?? null),
      rootCause: f.testDiagnosis?.rootCause?.summary ?? f.testDiagnosis?.rootCause ?? f.classification?.rootCause ?? f.classification?.reason ?? null,
      recommendation: f.recommendation?.type ?? f.recommendation?.summary ?? null,
      source: f.classification?.source ?? null,
      isMock: Boolean(json.isMock),
    };
    if (typeof entry.rootCause !== 'string') entry.rootCause = entry.rootCause ? JSON.stringify(entry.rootCause).slice(0, 1000) : null;
    const key = normalizeTitle(f.title ?? '');
    byTitle.set(key, entry);
  }
  return {
    isMock: Boolean(json.isMock),
    provider: json.provider ?? json.aiRun?.provider ?? null,
    byTitle,
    summary: { totals: json.totals ?? null, mode: json.mode ?? null, provider: json.provider ?? null, isMock: Boolean(json.isMock), execution: json.execution ?? null },
  };
}

export function normalizeTitle(t: string): string {
  return t.replace(/\s+/g, ' ').replace(/\s*›\s*/g, ' › ').trim().toLowerCase();
}

/** Copies evidence into the platform's evidence store (it is already there when --output pointed at the run dir). */
export function evidenceSize(absPath: string): number {
  try {
    return fs.statSync(absPath).size;
  } catch {
    return 0;
  }
}

export function isInsideDir(dir: string, file: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(file));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
