import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { AppContext } from '../context.js';
import { schema } from '../db/client.js';
import { isInsideDir, type NormalizedAttachment, type NormalizedAttempt, type NormalizedResult } from '../regression/results.js';
import { parseTrace, extractFrame, type TraceSummary } from '../regression/trace.js';
import { evidenceKeys, storeFileName } from './store.js';
import { redact } from '../security/redact.js';
import { automationIdOf, resolveTest } from '../history/identity.js';

const { executionResults, executionAttempts, attachments } = schema;

/**
 * Turns one Playwright test result into stored evidence: a result row, one attempt row per run/retry, and every
 * attachment filed under the structured evidence store. The trace of each attempt is parsed for the timeline,
 * console, page errors and failed requests, and the viewport at the failure is extracted from its screencast.
 */

export interface IngestInput {
  executionId: number;
  storyId: number | null;
  runDir: string;
  result: NormalizedResult;
  testCaseId: number | null;
  analyzerEntry: unknown;
  repoRoot: string | null;
}

const relToRepo = (p: string | null, root: string | null) => {
  if (!p) return null;
  const norm = p.replace(/\\/g, '/');
  const r = root ? root.replace(/\\/g, '/').replace(/\/$/, '') : null;
  return r && norm.toLowerCase().startsWith(r.toLowerCase()) ? norm.slice(r.length + 1) : norm;
};

function testRefOf(r: NormalizedResult, testCaseId: number | null): string {
  if (testCaseId) return `TC-AQA-${testCaseId}`;
  // Playwright ids are "<file hash>-<test hash>": a prefix alone is shared by every test in one file.
  const id = crypto.createHash('sha1').update(r.playwrightTestId ?? `${r.file ?? ''}|${r.title}`).digest('hex');
  return `TEST-${id.slice(0, 16)}`;
}

/** Whether an attachment of a passed attempt is kept under EVIDENCE_PASSED_KEEP. */
function keepForPassed(kind: NormalizedAttachment['kind'], policy: 'all' | 'screenshots' | 'none') {
  if (policy === 'all') return true;
  if (policy === 'screenshots') return kind === 'screenshot';
  return false;
}

interface AttemptDiagnostics {
  trace: TraceSummary | null;
  viewport: Buffer | null;
}

function diagnose(attempt: NormalizedAttempt): AttemptDiagnostics {
  const traceAtt = attempt.attachments.find((a) => a.kind === 'trace' && fs.existsSync(a.absPath));
  if (!traceAtt) return { trace: null, viewport: null };
  try {
    const trace = parseTrace(traceAtt.absPath);
    const viewport = attempt.status === 'Failed' ? extractFrame(traceAtt.absPath, trace) : null;
    return { trace, viewport };
  } catch {
    return { trace: null, viewport: null };
  }
}

function attemptLogText(attempt: NormalizedAttempt): string | null {
  const parts = [attempt.stdout ? `--- stdout ---\n${attempt.stdout}` : '', attempt.stderr ? `--- stderr ---\n${attempt.stderr}` : ''].filter(Boolean);
  return parts.length ? parts.join('\n\n') : null;
}

export function ingestResult(ctx: AppContext, input: IngestInput): number {
  const { result: r, executionId, storyId, testCaseId } = input;
  const store = ctx.evidence;
  let resultDir = evidenceKeys.resultDir(storyId, executionId, testRefOf(r, testCaseId));
  // The same test case twice in one execution (e.g. two projects): keep separate folders.
  for (let n = 2; store.exists(`${resultDir}/result.json`); n++) resultDir = `${evidenceKeys.resultDir(storyId, executionId, testRefOf(r, testCaseId))}-${n}`;

  const automationTestId = resolveTest(ctx.db, {
    automationId: automationIdOf(r),
    testCaseId,
    playwrightTestId: r.playwrightTestId,
    file: r.file,
    title: r.title,
    seenAt: r.startedAt,
  });
  const resultRow = ctx.db
    .insert(executionResults)
    .values({
      executionId,
      testCaseId,
      automationTestId,
      timedOut: r.status === 'Failed' && r.timedOut,
      title: r.title,
      file: r.file,
      playwrightTestId: r.playwrightTestId,
      status: r.status,
      durationMs: Math.round(r.durationMs),
      retries: r.retries,
      flaky: r.flaky,
      startedAt: r.startedAt,
      finishedAt: r.finishedAt,
      storageDir: resultDir,
      errorMessage: r.errorMessage,
      errorStack: r.errorStack,
      stdout: r.stdout,
      analyzerEntry: (input.analyzerEntry as any) ?? null,
    })
    .returning({ id: executionResults.id })
    .get();

  const manifest: any[] = [];
  for (const attempt of r.attempts) {
    const dir = evidenceKeys.attemptDir(resultDir, attempt.attemptNo);
    const diag = diagnose(attempt);
    const attemptRow = ctx.db
      .insert(executionAttempts)
      .values({
        executionResultId: resultRow.id,
        attemptNo: attempt.attemptNo,
        status: attempt.status,
        rawStatus: attempt.rawStatus,
        startedAt: attempt.startedAt,
        durationMs: attempt.durationMs,
        errorMessage: attempt.errorMessage,
        errorStack: attempt.errorStack,
        errorLocation: relToRepo(attempt.errorLocation, input.repoRoot),
        stdout: attempt.stdout,
        stderr: attempt.stderr,
        timeline: diag.trace?.timeline ?? null,
        console: diag.trace?.console ?? null,
        network: diag.trace?.network ?? null,
        pageErrors: diag.trace?.pageErrors ?? null,
        storageDir: dir,
      })
      .returning({ id: executionAttempts.id })
      .get();

    const passedAttempt = attempt.status === 'Passed';
    const files: any[] = [];
    const record = (kind: string, name: string, key: string, info: { size: number; sha256: string }, contentType: string | null) => {
      ctx.db.insert(attachments).values({ executionResultId: resultRow.id, attemptId: attemptRow.id, kind, name, relPath: key, contentType, size: info.size, sha256: info.sha256 }).run();
      files.push({ kind, name, key, size: info.size, sha256: info.sha256 });
    };
    const used = new Set<string>();
    for (const a of attempt.attachments) {
      if (!fs.existsSync(a.absPath)) continue;
      const inRun = isInsideDir(input.runDir, a.absPath);
      if (passedAttempt && !keepForPassed(a.kind, ctx.config.evidence.passedKeep)) {
        if (inRun) fs.rmSync(a.absPath, { force: true });
        continue;
      }
      let fileName = storeFileName(path.basename(a.absPath));
      while (used.has(`${a.kind}/${fileName}`)) fileName = `x-${fileName}`;
      used.add(`${a.kind}/${fileName}`);
      const key = `${dir}/${evidenceKeys.folderFor(a.kind)}/${fileName}`;
      const info = ctx.evidence.put(key, a.absPath, { move: inRun });
      const name = a.kind === 'screenshot' && attempt.status === 'Failed' ? 'Failure screenshot (full page)' : a.kind === 'page-snapshot' ? 'Page snapshot at failure (ARIA)' : a.name;
      record(a.kind, name, key, info, a.contentType);
    }
    if (diag.viewport) {
      const key = `${dir}/screenshots/viewport-at-failure.jpeg`;
      record('screenshot', 'Viewport at failure (trace screencast frame)', key, store.putBuffer(key, diag.viewport), 'image/jpeg');
    }
    const log = attemptLogText(attempt);
    if (log) {
      const key = `${dir}/logs/test-output.log`;
      record('log', 'Test output (stdout/stderr)', key, store.putBuffer(key, log), 'text/plain');
    }
    if (diag.trace) {
      if (diag.trace.console.length) {
        const key = `${dir}/logs/browser-console.log`;
        const text = diag.trace.console.map((c) => `${String(c.atMs).padStart(7)}ms ${c.type.padEnd(7)} ${c.text}${c.location ? `  (${c.location})` : ''}`).join('\n');
        record('log', 'Browser console', key, store.putBuffer(key, text), 'text/plain');
      }
      const key = `${dir}/logs/network-failures.json`;
      record('log', 'Network failures', key, store.putBuffer(key, JSON.stringify(diag.trace.network, null, 2)), 'application/json');
    }
    manifest.push({ attempt: attempt.attemptNo, status: attempt.status, startedAt: attempt.startedAt, durationMs: attempt.durationMs, error: attempt.errorMessage?.split('\n')[0] ?? null, files });
  }

  store.putBuffer(
    `${resultDir}/result.json`,
    JSON.stringify(
      redactJson({
        executionId,
        resultId: resultRow.id,
        userStoryId: storyId,
        testCaseId: testCaseId ? `AQA-${testCaseId}` : null,
        title: r.title,
        file: r.file,
        status: r.status,
        timedOut: r.status === 'Failed' && r.timedOut,
        automationTestId,
        flaky: r.flaky,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
        durationMs: Math.round(r.durationMs),
        attempts: manifest,
      }),
      null,
      2,
    ),
  );
  return resultRow.id;
}

function redactJson<T>(v: T): T {
  return JSON.parse(redact(JSON.stringify(v)));
}

/**
 * Backfill for executions ingested before attempts existed: creates the attempt rows from the run's Playwright
 * JSON report, links the existing attachment rows to their attempts and parses the traces. Files stay where they
 * are (no move), so nothing already referenced changes.
 */
export function backfillResult(ctx: AppContext, resultId: number, r: NormalizedResult, repoRoot: string | null) {
  const existing = ctx.db.select().from(executionAttempts).where(eq(executionAttempts.executionResultId, resultId)).all();
  if (existing.length) return false;
  const atts = ctx.db.select().from(attachments).where(eq(attachments.executionResultId, resultId)).all();
  for (const attempt of r.attempts) {
    const diag = diagnose(attempt);
    const row = ctx.db
      .insert(executionAttempts)
      .values({
        executionResultId: resultId,
        attemptNo: attempt.attemptNo,
        status: attempt.status,
        rawStatus: attempt.rawStatus,
        startedAt: attempt.startedAt,
        durationMs: attempt.durationMs,
        errorMessage: attempt.errorMessage,
        errorStack: attempt.errorStack,
        errorLocation: relToRepo(attempt.errorLocation, repoRoot),
        stdout: attempt.stdout,
        stderr: attempt.stderr,
        timeline: diag.trace?.timeline ?? null,
        console: diag.trace?.console ?? null,
        network: diag.trace?.network ?? null,
        pageErrors: diag.trace?.pageErrors ?? null,
      })
      .returning({ id: executionAttempts.id })
      .get();
    const mine = new Set(attempt.attachments.map((a) => path.resolve(a.absPath).toLowerCase()));
    for (const a of atts) {
      const abs = ctx.evidence.localPath(a.relPath);
      if (abs && mine.has(path.resolve(abs).toLowerCase())) {
        const kind = a.name === 'error-context' ? 'page-snapshot' : a.kind;
        const name = kind === 'page-snapshot' ? 'Page snapshot at failure (ARIA)' : kind === 'screenshot' && attempt.status === 'Failed' ? 'Failure screenshot' : a.name;
        ctx.db.update(attachments).set({ attemptId: row.id, kind, name }).where(eq(attachments.id, a.id)).run();
      }
    }
  }
  ctx.db.update(executionResults).set({ flaky: r.flaky, startedAt: r.startedAt, finishedAt: r.finishedAt }).where(eq(executionResults.id, resultId)).run();
  return true;
}
