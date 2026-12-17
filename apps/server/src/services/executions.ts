import fs from 'node:fs';
import path from 'node:path';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { ExecutionCreateInput, ExecutionDto, ExecutionResultDto, ExecutionStatus } from '@aqa/shared';
import type { AppContext } from '../context.js';
import { requireAdo } from '../context.js';
import { schema } from '../db/client.js';
import { RegressionError } from '../regression/framework.js';
import { parsePlaywrightJson, readAnalyzerReport, testCaseIdOf, normalizeTitle } from '../regression/results.js';
import { ingestResult } from '../evidence/ingest.js';
import { resolveTest } from '../history/identity.js';
import { refreshLatest } from '../history/latest.js';
import { AzureDevOpsError } from '../azure-devops/client.js';
import { toRelative } from '../security/paths.js';
import { redact } from '../security/redact.js';
import { AppError, badRequest, conflict, notFound } from './errors.js';
import { nowIso, toExecutionDto, toFailureDto } from './mappers.js';
import type { TestCaseService } from './test-cases.js';

const { executionRequests, executionResults, attachments, automationScripts, testCaseMappings, failureAnalyses, bugs, testLatestResults } = schema;

const LOG_TAIL_CHARS = 24_000;

/**
 * AGENT 5 — Test Execution Orchestrator. Requests are created as `pending_approval`; only an explicit approval
 * queues them. One execution runs at a time (the regression pack runs serially on shared automation cases).
 * Only approved test cases with promoted scripts are executed, and only on an allowed UAT environment.
 */
export class ExecutionService {
  private running: { id: number; abort: AbortController } | null = null;
  private onFinished: ((executionId: number) => Promise<void>) | null = null;

  constructor(
    private readonly ctx: AppContext,
    private readonly cases: TestCaseService,
  ) {}

  /** Called after a run finishes (used to start failure analysis). */
  setFinishedHook(fn: (executionId: number) => Promise<void>) {
    this.onFinished = fn;
  }

  /** On start-up: a run that was in progress when the server stopped is marked failed; queued runs resume. */
  recover() {
    this.ctx.db
      .update(executionRequests)
      .set({ state: 'failed', error: 'Interrupted: the server stopped while this execution was running.', finishedAt: nowIso() })
      .where(eq(executionRequests.state, 'running'))
      .run();
    void this.pump();
  }

  private envCheck(env: string) {
    try {
      return this.ctx.framework.assertEnvironmentAllowed(env);
    } catch (err) {
      if (err instanceof RegressionError) throw new AppError(err.message, err.code === 'ENV_BLOCKED' ? 403 : 503, `REGRESSION_${err.code}`);
      throw err;
    }
  }

  create(input: ExecutionCreateInput, actor: string): ExecutionDto {
    this.envCheck(input.environment);
    let testCaseIds = input.testCaseIds;
    let specFiles: string[] = [];
    let grep: string | null = null;

    if (input.scope === 'story') {
      if (!input.storyId) throw badRequest('A user story execution needs a storyId.');
      const mappings = this.ctx.db.select().from(testCaseMappings).where(eq(testCaseMappings.storyId, input.storyId)).all();
      if (testCaseIds.length === 0) testCaseIds = mappings.map((m) => m.testCaseId);
      const cases = this.cases.getMany(testCaseIds);
      const problems: string[] = [];
      for (const id of testCaseIds) {
        const tc = cases.find((c) => c.id === id);
        if (!tc) problems.push(`AQA-${id} not found`);
        else if (tc.storyId !== input.storyId) problems.push(`AQA-${id} belongs to another story`);
        else if (tc.reviewStatus !== 'approved') problems.push(`AQA-${id} is not approved`);
      }
      const scriptIds = [...new Set(mappings.filter((m) => testCaseIds.includes(m.testCaseId) && m.scriptId).map((m) => m.scriptId!))];
      const scripts = scriptIds.length ? this.ctx.db.select().from(automationScripts).where(inArray(automationScripts.id, scriptIds)).all() : [];
      for (const id of testCaseIds) {
        const m = mappings.find((x) => x.testCaseId === id);
        const s = scripts.find((x) => x.id === m?.scriptId);
        if (!s || s.status !== 'promoted') problems.push(`AQA-${id} has no promoted script`);
      }
      if (testCaseIds.length === 0) problems.push('no approved, automated test cases for this story');
      if (problems.length) throw badRequest(`Cannot execute: ${problems.join('; ')}.`, { problems });
      specFiles = [...new Set(scripts.filter((s) => s.status === 'promoted').map((s) => s.targetPath))];
      grep = `\\[AQA-(?:${testCaseIds.join('|')})\\]`;
    } else {
      if (!input.grep?.trim()) throw badRequest('A broader regression execution needs a grep filter (e.g. "@smoke" or "@regression").');
      if (testCaseIds.length) throw badRequest('Broader regression runs are selected by grep, not by test case ids.');
      grep = input.grep.trim();
      try {
        new RegExp(grep);
      } catch {
        throw badRequest('The grep filter is not a valid regular expression.');
      }
    }

    // Test plan / suite of the run: when every requested test case is in the same one.
    const caseMappings = testCaseIds.length ? this.ctx.db.select().from(testCaseMappings).where(inArray(testCaseMappings.testCaseId, testCaseIds)).all() : [];
    const only = (vals: (number | null)[]) => (vals.length && vals.every((v) => v !== null && v === vals[0]) ? vals[0]! : null);
    const adoPlanId = only(caseMappings.map((m) => m.adoPlanId));
    const adoSuiteId = only(caseMappings.map((m) => m.adoSuiteId));
    // Retest: every requested test case's last valid execution failed (or timed out).
    const positions = testCaseIds.length ? this.ctx.db.select().from(testLatestResults).where(inArray(testLatestResults.testCaseId, testCaseIds)).all() : [];
    const isRetest =
      testCaseIds.length > 0 &&
      testCaseIds.every((id) => positions.some((p) => p.testCaseId === id && (p.lastValidOutcome === 'Failed' || p.lastValidOutcome === 'Timed Out')));
    const executionType = input.executionType ?? (isRetest ? 'Retest' : 'Automated');
    const env = input.environment.toLowerCase();
    const name = input.name?.trim() || defaultRunName({ scope: input.scope, storyId: input.storyId ?? null, testCaseIds, grep, environment: env, executionType });

    const row = this.ctx.db
      .insert(executionRequests)
      .values({ storyId: input.storyId ?? null, environment: env, scope: input.scope, state: 'pending_approval', testCaseIds, specFiles, grep, headed: input.headed, requestedBy: actor, name, executionType, source: 'platform', adoPlanId, adoSuiteId })
      .returning()
      .get();
    this.ctx.audit.record(actor, 'execution.request', 'execution', row.id, { scope: input.scope, environment: row.environment, testCaseIds, specFiles, grep, headed: input.headed, name, executionType });
    return toExecutionDto(row);
  }

  approve(id: number, actor: string, comment?: string): ExecutionDto {
    const row = this.getRow(id);
    if (row.state !== 'pending_approval') throw conflict(`Execution ${id} is ${row.state}, not awaiting approval.`);
    this.envCheck(row.environment); // re-checked at approval and again just before the run
    this.ctx.db.update(executionRequests).set({ state: 'queued', approvedBy: actor }).where(eq(executionRequests.id, id)).run();
    this.ctx.audit.record(actor, 'execution.approve', 'execution', id, { comment });
    void this.pump();
    return toExecutionDto(this.getRow(id));
  }

  cancel(id: number, actor: string): ExecutionDto {
    const row = this.getRow(id);
    if (row.state === 'running' && this.running?.id === id) this.running.abort.abort();
    else if (['pending_approval', 'queued'].includes(row.state)) {
      this.ctx.db.update(executionRequests).set({ state: 'cancelled', finishedAt: nowIso() }).where(eq(executionRequests.id, id)).run();
    } else throw conflict(`Execution ${id} is already ${row.state}.`);
    this.ctx.audit.record(actor, 'execution.cancel', 'execution', id);
    return toExecutionDto(this.getRow(id));
  }

  /**
   * Approves or cancels several requests. Each goes through approve()/cancel() with its own checks and audit
   * entry; one that cannot be processed (wrong state, environment refused) is reported and the rest continue.
   * Approved requests queue in id order and still run one at a time.
   */
  bulk(input: { action: 'approve' | 'cancel'; ids: number[]; comment?: string }, actor: string) {
    const ids = [...new Set(input.ids)].sort((a, b) => a - b);
    const succeeded: number[] = [];
    const failed: { id: number; error: string }[] = [];
    for (const id of ids) {
      try {
        if (input.action === 'approve') {
          // Only requests that are still awaiting approval; never re-approve or touch a running one.
          this.approve(id, actor, input.comment);
        } else {
          const row = this.getRow(id);
          if (!['pending_approval', 'queued'].includes(row.state)) throw conflict(`Execution ${id} is ${row.state}; only waiting or queued requests can be cancelled in bulk.`);
          this.cancel(id, actor);
        }
        succeeded.push(id);
      } catch (err) {
        failed.push({ id, error: (err as Error).message });
      }
    }
    this.ctx.audit.record(actor, `execution.bulk_${input.action}`, 'execution', null, { ids, succeeded, failed: failed.map((f) => f.id), comment: input.comment });
    return { action: input.action, requested: ids.length, succeeded, failed };
  }

  private getRow(id: number) {
    const row = this.ctx.db.select().from(executionRequests).where(eq(executionRequests.id, id)).get();
    if (!row) throw notFound(`Execution ${id}`);
    return row;
  }

  list(storyId?: number): ExecutionDto[] {
    const q = this.ctx.db.select().from(executionRequests);
    return (storyId ? q.where(eq(executionRequests.storyId, storyId)) : q).orderBy(desc(executionRequests.id)).limit(200).all().map(toExecutionDto);
  }

  get(id: number): ExecutionDto & { results: ExecutionResultDto[]; analyzerSummary: unknown; adoRunId: number | null } {
    const row = this.getRow(id);
    return { ...toExecutionDto(row), results: this.results(id), analyzerSummary: row.analyzerSummary ?? null, adoRunId: row.adoRunId };
  }

  results(executionId: number): ExecutionResultDto[] {
    const rows = this.ctx.db.select().from(executionResults).where(eq(executionResults.executionId, executionId)).all();
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const atts = this.ctx.db.select().from(attachments).where(inArray(attachments.executionResultId, ids)).all();
    const analyses = this.ctx.db.select().from(failureAnalyses).where(inArray(failureAnalyses.executionResultId, ids)).orderBy(desc(failureAnalyses.id)).all();
    const bugRows = this.ctx.db.select().from(bugs).where(inArray(bugs.executionResultId, ids)).all();
    return rows.map((r) => {
      const fa = analyses.find((a) => a.executionResultId === r.id);
      return {
        id: r.id,
        executionId: r.executionId,
        testCaseId: r.testCaseId,
        title: r.title,
        file: r.file,
        status: r.status as ExecutionStatus,
        durationMs: r.durationMs,
        errorMessage: r.errorMessage,
        attachments: atts.filter((a) => a.executionResultId === r.id).map((a) => ({ id: a.id, kind: a.kind, name: a.name, size: a.size })),
        analysis: fa ? toFailureDto(fa, bugRows.find((b) => b.failureAnalysisId === fa.id)?.id ?? null) : null,
      };
    });
  }

  /** An evidence file from the store (key guarded by the store); refuses files removed by retention. */
  attachment(attachmentId: number) {
    const a = this.ctx.db.select().from(attachments).where(eq(attachments.id, attachmentId)).get();
    if (!a) throw notFound(`Attachment ${attachmentId}`);
    if (a.deletedAt) throw new AppError(`Evidence file ${attachmentId} was removed by the retention policy on ${a.deletedAt}.`, 410, 'EVIDENCE_EXPIRED');
    if (!this.ctx.evidence.exists(a.relPath)) throw notFound(`Attachment file ${attachmentId}`);
    return { row: a, size: this.ctx.evidence.size(a.relPath) };
  }

  // ---------------------------------------------------------------- worker

  private async pump(): Promise<void> {
    if (this.running) return;
    const next = this.ctx.db.select().from(executionRequests).where(eq(executionRequests.state, 'queued')).orderBy(executionRequests.id).limit(1).get();
    if (!next) return;
    const abort = new AbortController();
    this.running = { id: next.id, abort };
    try {
      await this.run(next.id, abort.signal);
    } catch (err) {
      this.ctx.db
        .update(executionRequests)
        .set({ state: 'failed', error: redact(String((err as Error).message ?? err)).slice(0, 4000), finishedAt: nowIso() })
        .where(eq(executionRequests.id, next.id))
        .run();
    } finally {
      this.running = null;
    }
    if (this.onFinished) await this.onFinished(next.id).catch(() => undefined);
    void this.pump();
  }

  /** Waits until no execution is running or queued (used by tests and the CLI). */
  async idle(timeoutMs = 60_000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const pending = this.ctx.db.select().from(executionRequests).where(inArray(executionRequests.state, ['queued', 'running'])).all();
      if (!pending.length && !this.running) return;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private async run(id: number, signal: AbortSignal) {
    const row = this.getRow(id);
    try {
      this.ctx.framework.assertEnvironmentAllowed(row.environment);
    } catch (err) {
      this.ctx.db.update(executionRequests).set({ state: 'blocked', error: (err as Error).message, finishedAt: nowIso() }).where(eq(executionRequests.id, id)).run();
      return;
    }
    const runDir = path.join(this.ctx.config.evidenceDir, `exec-${id}`);
    // executed_by is the identity that runs the tests (the platform runner), never the requester or the approver.
    this.ctx.db.update(executionRequests).set({ state: 'running', startedAt: nowIso(), executedBy: this.ctx.config.history.executorId, runDir: toRelative(this.ctx.config.evidenceDir, runDir) }).where(eq(executionRequests.id, id)).run();

    let log = '';
    let lastFlush = 0;
    const flush = (force = false) => {
      if (!force && Date.now() - lastFlush < 1000) return;
      lastFlush = Date.now();
      this.ctx.db.update(executionRequests).set({ logTail: log.slice(-LOG_TAIL_CHARS) }).where(eq(executionRequests.id, id)).run();
    };
    const outcome = await this.ctx.framework.execute({
      env: row.environment,
      specFiles: row.specFiles,
      grep: row.grep,
      headed: row.headed,
      runDir,
      timeoutMs: this.ctx.config.regression.executionTimeoutMs,
      signal,
      onOutput: (chunk) => {
        log = (log + chunk.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')).slice(-LOG_TAIL_CHARS * 2);
        flush();
      },
    });
    flush(true);
    fs.writeFileSync(path.join(runDir, 'console.log'), redact(log), 'utf8');

    // Results
    const report = fs.existsSync(outcome.jsonFile) ? parsePlaywrightJson(fs.readFileSync(outcome.jsonFile, 'utf8')) : null;
    const analyzer = readAnalyzerReport(outcome.analysisFile);
    const seenCases = new Set<number>();
    for (const r of report?.results ?? []) {
      const tcId = testCaseIdOf(r);
      if (tcId !== null) seenCases.add(tcId);
      ingestResult(this.ctx, {
        executionId: id,
        storyId: row.storyId,
        runDir,
        result: r,
        testCaseId: tcId,
        analyzerEntry: analyzer?.byTitle.get(normalizeTitle(r.title)) ?? null,
        repoRoot: this.ctx.config.regression.projectPath,
      });
    }
    this.ctx.db.transaction((tx) => {
      // Requested test cases without a result: Blocked when the run itself failed, otherwise Not Run.
      const runFailed = !report || report.results.length === 0 || (report.globalErrors.length > 0 && report.results.every((r) => r.status === 'Not Run'));
      for (const tcId of row.testCaseIds) {
        if (seenCases.has(tcId)) continue;
        const status: ExecutionStatus = runFailed ? 'Blocked' : 'Not Run';
        const automationTestId = resolveTest(tx as any, { automationId: null, testCaseId: tcId, playwrightTestId: null, file: null, title: `AQA-${tcId}` });
        tx.insert(executionResults)
          .values({ executionId: id, testCaseId: tcId, automationTestId, title: `AQA-${tcId}`, status, errorMessage: runFailed ? (report?.globalErrors.join('\n') || 'The run produced no results (global setup or configuration failure).').slice(0, 4000) : 'Not executed in this run' })
          .run();
      }
    });

    const all = this.ctx.db.select().from(executionResults).where(eq(executionResults.executionId, id)).all();
    // Current position of every test in this run (history rows are never changed by this).
    refreshLatest(this.ctx.db, [...new Set(all.map((r) => r.automationTestId).filter((x): x is number => x !== null))]);
    const count = (s: ExecutionStatus) => all.filter((r) => r.status === s).length;
    const summary = {
      total: all.length,
      passed: count('Passed'),
      failed: all.filter((r) => r.status === 'Failed' && !r.timedOut).length,
      timedOut: all.filter((r) => r.status === 'Failed' && r.timedOut).length,
      skipped: count('Skipped'),
      blocked: count('Blocked'),
      notRun: count('Not Run'),
      durationMs: report?.stats?.durationMs ?? all.reduce((n, r) => n + r.durationMs, 0),
    };
    const state = outcome.cancelled ? 'cancelled' : outcome.timedOut ? 'failed' : report ? 'completed' : 'failed';
    const error = outcome.cancelled
      ? 'Cancelled by user'
      : outcome.timedOut
        ? `Timed out after ${Math.round(this.ctx.config.regression.executionTimeoutMs / 60000)} min`
        : !report
          ? `Playwright produced no JSON report (exit code ${outcome.exitCode}). See the log.`
          : report.globalErrors.length
            ? report.globalErrors.join('\n').slice(0, 4000)
            : null;
    this.ctx.db
      .update(executionRequests)
      .set({ state, exitCode: outcome.exitCode, finishedAt: nowIso(), summary, analyzerSummary: analyzer?.summary ?? null, error })
      .where(eq(executionRequests.id, id))
      .run();
    this.ctx.audit.record('system', 'execution.finish', 'execution', id, { state, exitCode: outcome.exitCode, summary, command: outcome.command });
  }

  // ---------------------------------------------------------------- publish results to Azure DevOps Test Plans

  async publishResults(executionId: number, actor: string) {
    const ado = requireAdo(this.ctx);
    const exec = this.getRow(executionId);
    if (exec.state !== 'completed') throw badRequest('Only completed executions can be published.');
    if (exec.adoRunId) throw conflict(`Execution ${executionId} was already published as Azure DevOps test run ${exec.adoRunId}.`);
    const results = this.ctx.db.select().from(executionResults).where(eq(executionResults.executionId, executionId)).all().filter((r) => r.testCaseId !== null);
    const mappings = results.length ? this.ctx.db.select().from(testCaseMappings).where(inArray(testCaseMappings.testCaseId, results.map((r) => r.testCaseId!))).all() : [];
    const publishable = results
      .map((r) => ({ r, m: mappings.find((m) => m.testCaseId === r.testCaseId) }))
      .filter((x): x is { r: typeof results[number]; m: typeof mappings[number] } => Boolean(x.m?.adoTestCaseId && x.m.adoPlanId && x.m.adoSuiteId));
    if (!publishable.length) throw badRequest('None of the results belong to test cases published to an Azure DevOps test plan.');
    const planIds = [...new Set(publishable.map((x) => x.m.adoPlanId!))];
    if (planIds.length > 1) throw badRequest('The results belong to more than one test plan; publish per plan is not supported yet.');
    const planId = planIds[0]!;

    try {
      const pointByCase = new Map<number, number>();
      for (const { m } of publishable) {
        const points = await ado.getTestPoints(planId, m.adoSuiteId!, m.adoTestCaseId!);
        if (points[0]) pointByCase.set(m.adoTestCaseId!, points[0].id);
      }
      const pointIds = [...new Set(pointByCase.values())];
      if (!pointIds.length) throw badRequest('No test points found for the published test cases in their suite.');
      const run = await ado.createTestRun({ name: `AQA US${exec.storyId ?? ''} execution #${executionId} (${exec.environment})`, planId, pointIds });
      const adoResults = await ado.getRunResults(run.id);
      const outcomeOf = (s: string): 'Passed' | 'Failed' | 'NotExecuted' | 'Blocked' => (s === 'Passed' ? 'Passed' : s === 'Failed' ? 'Failed' : s === 'Blocked' ? 'Blocked' : 'NotExecuted');
      const updates: Parameters<typeof ado.updateRunResults>[1] = [];
      const resultIdByLocal = new Map<number, number>();
      for (const { r, m } of publishable) {
        const ar = adoResults.find((x) => Number(x.testCase?.id) === m.adoTestCaseId);
        if (!ar) continue;
        resultIdByLocal.set(r.id, ar.id);
        updates.push({
          id: ar.id,
          outcome: outcomeOf(r.status),
          durationInMs: r.durationMs,
          errorMessage: r.errorMessage ? redact(r.errorMessage).slice(0, 1000) : undefined,
          comment: `Executed by AeliusCase AI QA Platform (Playwright, ${exec.environment}). Script: ${m.scriptPath ?? 'n/a'}`,
          automatedTestName: m.playwrightTestId ?? undefined,
        });
      }
      await ado.updateRunResults(run.id, updates);
      let attached = 0;
      if (this.ctx.config.azure.attachEvidence) {
        for (const [localId, adoResultId] of resultIdByLocal) {
          const shots = this.ctx.db.select().from(attachments).where(and(eq(attachments.executionResultId, localId), eq(attachments.kind, 'screenshot'))).all();
          for (const s of shots.slice(0, 3)) {
            if (s.deletedAt || !this.ctx.evidence.exists(s.relPath) || s.size > 20_000_000) continue;
            await ado.attachToTestResult(run.id, adoResultId, path.basename(s.relPath), this.ctx.evidence.readBuffer(s.relPath), s.name);
            attached++;
          }
        }
      }
      await ado.completeTestRun(run.id, `Published from AeliusCase AI QA Platform execution #${executionId}`);
      this.ctx.db.update(executionRequests).set({ adoRunId: run.id }).where(eq(executionRequests.id, executionId)).run();
      this.ctx.audit.record(actor, 'execution.publish_ado', 'execution', executionId, { runId: run.id, results: updates.length, attached });
      return { runId: run.id, webUrl: run.webAccessUrl ?? null, results: updates.length, attached };
    } catch (err) {
      if (err instanceof AzureDevOpsError) throw new AppError(err.message, err.code === 'WRITE_DISABLED' ? 403 : 502, `ADO_${err.code}`);
      throw err;
    }
  }
}

/** Descriptive default name of a platform test run. */
export function defaultRunName(r: { scope: string; storyId: number | null; testCaseIds: number[]; grep: string | null; environment: string; executionType: string }) {
  const env = r.environment.toUpperCase();
  if (r.scope !== 'story') return `Regression "${r.grep ?? ''}" · ${env}`;
  const cases = r.testCaseIds.length <= 3 ? r.testCaseIds.map((id) => `AQA-${id}`).join(', ') : `${r.testCaseIds.length} test cases`;
  return `US${r.storyId ?? '?'} ${cases} · ${env}${r.executionType === 'Retest' ? ' · retest' : ''}`;
}
