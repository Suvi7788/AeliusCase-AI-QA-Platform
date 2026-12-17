import fs from 'node:fs';
import path from 'node:path';
import { desc, eq, inArray, and } from 'drizzle-orm';
import { broadFailureClass, type FailureCategory } from '@aqa/shared';
import type { AppContext } from '../context.js';
import { schema } from '../db/client.js';
import { notFound } from './errors.js';
import { toFailureDto } from './mappers.js';
import { parsePlaywrightJson, normalizeTitle } from '../regression/results.js';
import { backfillResult } from '../evidence/ingest.js';

const { executionResults, executionRequests, executionAttempts, attachments, failureAnalyses, testCases, testCaseMappings, automationScripts, bugs } = schema;

export interface ResultFilters {
  storyId?: number;
  testCaseId?: number;
  module?: string;
  caseType?: string;
  environment?: string;
  from?: string;
  to?: string;
  category?: string;
  status?: string;
  flaky?: boolean;
  awaiting?: boolean;
  executionId?: number;
  limit?: number;
}

/** Executed tests: the Test Results list, the Test Execution Details page and the dashboard statistics. */
export class ResultService {
  constructor(private readonly ctx: AppContext) {}

  private latestAnalyses(resultIds: number[]) {
    if (!resultIds.length) return new Map<number, typeof failureAnalyses.$inferSelect>();
    const rows = this.ctx.db.select().from(failureAnalyses).where(inArray(failureAnalyses.executionResultId, resultIds)).orderBy(desc(failureAnalyses.id)).all();
    const map = new Map<number, typeof failureAnalyses.$inferSelect>();
    for (const r of rows) if (!map.has(r.executionResultId)) map.set(r.executionResultId, r);
    return map;
  }

  list(f: ResultFilters = {}) {
    const where = [];
    if (f.executionId) where.push(eq(executionResults.executionId, f.executionId));
    if (f.testCaseId) where.push(eq(executionResults.testCaseId, f.testCaseId));
    if (f.status) where.push(eq(executionResults.status, f.status));
    if (f.storyId) where.push(eq(executionRequests.storyId, f.storyId));
    if (f.environment) where.push(eq(executionRequests.environment, f.environment.toLowerCase()));
    const rows = this.ctx.db
      .select({ r: executionResults, e: executionRequests, tc: testCases })
      .from(executionResults)
      .innerJoin(executionRequests, eq(executionRequests.id, executionResults.executionId))
      .leftJoin(testCases, eq(testCases.id, executionResults.testCaseId))
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(executionResults.id))
      .limit(Math.min(f.limit ?? 500, 5000))
      .all();
    const analyses = this.latestAnalyses(rows.map((x) => x.r.id));
    const attemptCounts = new Map<number, number>();
    if (rows.length) {
      for (const a of this.ctx.db.select({ id: executionAttempts.executionResultId }).from(executionAttempts).where(inArray(executionAttempts.executionResultId, rows.map((x) => x.r.id))).all()) {
        attemptCounts.set(a.id, (attemptCounts.get(a.id) ?? 0) + 1);
      }
    }
    let out = rows.map(({ r, e, tc }) => {
      const fa = analyses.get(r.id);
      const details = (fa?.details ?? null) as { inconclusive?: boolean } | null;
      const when = r.startedAt ?? e.startedAt ?? r.createdAt;
      return {
        id: r.id,
        executionId: r.executionId,
        storyId: e.storyId,
        testCaseId: r.testCaseId,
        title: r.title,
        testCaseTitle: tc?.title ?? null,
        module: tc?.module ?? null,
        caseType: tc?.caseType ?? null,
        environment: e.environment,
        status: r.status,
        flaky: r.flaky,
        attempts: attemptCounts.get(r.id) ?? Math.max(1, r.retries + 1),
        durationMs: r.durationMs,
        startedAt: when,
        finishedAt: r.finishedAt ?? e.finishedAt,
        errorMessage: r.errorMessage ? r.errorMessage.split('\n').find((l) => l.trim())?.slice(0, 300) ?? null : null,
        category: fa?.category ?? null,
        broadClass: fa ? broadFailureClass(fa.category as FailureCategory, Boolean(details?.inconclusive)) : null,
        confidence: fa?.confidence ?? null,
        reviewStatus: fa?.reviewStatus ?? null,
        awaitingInvestigation: r.status === 'Failed' && (!fa || fa.reviewStatus === 'pending'),
      };
    });
    if (f.module) out = out.filter((x) => (x.module ?? '').toLowerCase().includes(f.module!.toLowerCase()));
    if (f.caseType) out = out.filter((x) => x.caseType === f.caseType);
    if (f.category) out = out.filter((x) => x.category === f.category || x.broadClass === f.category);
    if (f.flaky !== undefined) out = out.filter((x) => x.flaky === f.flaky);
    if (f.awaiting) out = out.filter((x) => x.awaitingInvestigation);
    if (f.from) out = out.filter((x) => (x.startedAt ?? '') >= f.from!);
    if (f.to) out = out.filter((x) => (x.startedAt ?? '') <= `${f.to}T23:59:59.999Z`);
    return out;
  }

  /** Everything the Test Execution Details page shows. */
  detail(resultId: number) {
    const r = this.ctx.db.select().from(executionResults).where(eq(executionResults.id, resultId)).get();
    if (!r) throw notFound(`Test result ${resultId}`);
    const e = this.ctx.db.select().from(executionRequests).where(eq(executionRequests.id, r.executionId)).get()!;
    const tc = r.testCaseId ? this.ctx.db.select().from(testCases).where(eq(testCases.id, r.testCaseId)).get() ?? null : null;
    const steps = tc ? this.ctx.db.select().from(schema.testSteps).where(eq(schema.testSteps.testCaseId, tc.id)).all().sort((a, b) => a.stepNo - b.stepNo) : [];
    const mapping = r.testCaseId ? this.ctx.db.select().from(testCaseMappings).where(eq(testCaseMappings.testCaseId, r.testCaseId)).get() ?? null : null;
    const script = mapping?.scriptId ? this.ctx.db.select({ id: automationScripts.id, targetPath: automationScripts.targetPath, status: automationScripts.status }).from(automationScripts).where(eq(automationScripts.id, mapping.scriptId)).get() ?? null : null;
    const attempts = this.ctx.db.select().from(executionAttempts).where(eq(executionAttempts.executionResultId, resultId)).orderBy(executionAttempts.attemptNo).all();
    const atts = this.ctx.db.select().from(attachments).where(eq(attachments.executionResultId, resultId)).all();
    const analyses = this.ctx.db.select().from(failureAnalyses).where(eq(failureAnalyses.executionResultId, resultId)).orderBy(desc(failureAnalyses.id)).all();
    const bugRows = analyses.length ? this.ctx.db.select().from(bugs).where(inArray(bugs.failureAnalysisId, analyses.map((a) => a.id))).all() : [];
    const history = r.testCaseId
      ? this.list({ testCaseId: r.testCaseId, limit: 20 }).filter((x) => x.id !== resultId).map((x) => ({ id: x.id, executionId: x.executionId, status: x.status, flaky: x.flaky, startedAt: x.startedAt, category: x.category }))
      : [];
    const attView = (a: typeof attachments.$inferSelect) => ({ id: a.id, kind: a.kind, name: a.name, size: a.size, contentType: a.contentType, file: path.posix.basename(a.relPath), path: a.relPath, deletedAt: a.deletedAt, available: !a.deletedAt && this.ctx.evidence.exists(a.relPath) });
    const attemptViews = attempts.length
      ? attempts.map((a) => ({
          id: a.id,
          attemptNo: a.attemptNo,
          status: a.status,
          rawStatus: a.rawStatus,
          startedAt: a.startedAt,
          durationMs: a.durationMs,
          errorMessage: a.errorMessage,
          errorStack: a.errorStack,
          errorLocation: a.errorLocation,
          stdout: a.stdout,
          stderr: a.stderr,
          timeline: a.timeline ?? null,
          console: a.console ?? null,
          network: a.network ?? null,
          pageErrors: a.pageErrors ?? null,
          storageDir: a.storageDir,
          attachments: atts.filter((x) => x.attemptId === a.id).map(attView),
        }))
      : // Results without attempt rows (no Playwright result, e.g. Blocked): one synthetic attempt with what exists.
        [{ id: 0, attemptNo: 1, status: r.status, rawStatus: null, startedAt: r.startedAt, durationMs: r.durationMs, errorMessage: r.errorMessage, errorStack: r.errorStack, errorLocation: null, stdout: r.stdout, stderr: null, timeline: null, console: null, network: null, pageErrors: null, storageDir: r.storageDir, attachments: atts.map(attView) }];
    const unassigned = attempts.length ? atts.filter((x) => !x.attemptId).map(attView) : [];
    const latest = analyses[0] ?? null;
    return {
      summary: {
        resultId: r.id,
        executionId: r.executionId,
        storyId: e.storyId,
        testCaseId: r.testCaseId,
        adoTestCaseId: tc?.adoTestCaseId ?? null,
        testCaseTitle: tc?.title ?? null,
        title: r.title,
        module: tc?.module ?? null,
        caseType: tc?.caseType ?? null,
        environment: e.environment,
        headed: e.headed,
        status: r.status,
        flaky: r.flaky,
        attempts: attemptViews.length,
        finalAttempt: attemptViews[attemptViews.length - 1]?.attemptNo ?? 1,
        durationMs: r.durationMs,
        startedAt: r.startedAt ?? e.startedAt,
        finishedAt: r.finishedAt ?? e.finishedAt,
        file: r.file,
        script: script ? { id: script.id, path: script.targetPath, status: script.status } : r.file ? { id: null, path: r.file, status: null } : null,
        playwrightTest: mapping?.playwrightTestId ?? null,
        storageDir: r.storageDir,
        requestedBy: e.requestedBy,
        approvedBy: e.approvedBy,
      },
      testCase: tc ? { id: tc.id, title: tc.title, description: tc.description, preconditions: tc.preconditions, steps: steps.map((s) => ({ action: s.action, expected: s.expected })) } : null,
      attempts: attemptViews,
      otherEvidence: unassigned,
      analysis: latest
        ? {
            ...toFailureDto(latest, bugRows.find((b) => b.failureAnalysisId === latest.id)?.id ?? null),
            details: latest.details ?? null,
            broadClass: broadFailureClass(latest.category as FailureCategory, Boolean((latest.details as any)?.inconclusive)),
            provider: latest.provider,
          }
        : null,
      analysisHistory: analyses.slice(1).map((a) => ({ id: a.id, category: a.category, confidence: a.confidence, createdAt: a.createdAt, provider: a.provider, isMock: a.isMock })),
      history,
    };
  }

  /**
   * One-time backfill for executions ingested before attempts were stored: reads each run's Playwright JSON report
   * and creates attempts, links attachments and parses traces. Safe to run repeatedly (skips results with attempts).
   */
  backfill(): { executions: number; results: number } {
    let executions = 0;
    let results = 0;
    const execs = this.ctx.db.select().from(executionRequests).all().filter((x) => x.runDir);
    for (const ex of execs) {
      const json = path.join(this.ctx.config.evidenceDir, ex.runDir!, 'results.json');
      if (!fs.existsSync(json)) continue;
      const rows = this.ctx.db.select().from(executionResults).where(eq(executionResults.executionId, ex.id)).all();
      const pending = rows.filter((row) => !this.ctx.db.select({ id: executionAttempts.id }).from(executionAttempts).where(eq(executionAttempts.executionResultId, row.id)).get());
      if (!pending.length) continue;
      let report;
      try {
        report = parsePlaywrightJson(fs.readFileSync(json, 'utf8'));
      } catch {
        continue;
      }
      let touched = false;
      for (const row of pending) {
        const match = report.results.find((x) => normalizeTitle(x.title) === normalizeTitle(row.title));
        if (match && backfillResult(this.ctx, row.id, match, this.ctx.config.regression.projectPath)) {
          results++;
          touched = true;
        }
      }
      if (touched) executions++;
    }
    return { executions, results };
  }
}
