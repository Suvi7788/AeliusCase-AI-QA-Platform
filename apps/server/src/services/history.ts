import { desc, eq, inArray, isNull, isNotNull, and } from 'drizzle-orm';
import { broadFailureClass, reportOutcome, runIdOf, type FailureCategory, type ReportOutcome, type RunRecordInput } from '@aqa/shared';
import type { AppContext } from '../context.js';
import { schema } from '../db/client.js';
import { badRequest, conflict, forbidden, notFound } from './errors.js';
import { nowIso, toExecutionDto } from './mappers.js';
import { defaultRunName } from './executions.js';
import { canonicalMap, backfillIdentities, resolveTest } from '../history/identity.js';
import { activeExclusions, refreshLatest } from '../history/latest.js';
import { chronological, currentStatus, historicalStats, positions, resolutions, runCounts, runStatus, type HistRow, type RunCounts } from '../history/calc.js';

const { executionResults, executionRequests, executionAttempts, attachments, failureAnalyses, testCases, testCaseMappings, resultExclusions, automationTests, automationTestAliases } = schema;

/** Filters shared by the three Execution Centre views (all combinable). */
export interface HistoryFilters {
  from?: string;
  to?: string;
  /** Outcome: Passed | Failed | Timed Out | Skipped | Blocked | Not Run (run status in the Test Runs view). */
  status?: string;
  executedBy?: string;
  requestedBy?: string;
  /** Test run id: 55 or RUN-000055. */
  runId?: string;
  executionType?: string;
  environment?: string;
  storyId?: number;
  suiteId?: number;
  testCaseId?: number;
  testId?: number;
  category?: string;
  flaky?: boolean;
  /** All Executions view: include (default, flagged) | only | hide. */
  excluded?: 'include' | 'only' | 'hide';
  limit?: number;
}

export interface ExclusionView {
  id: number;
  reason: string;
  excludedBy: string;
  excludedAt: string;
  revokedBy: string | null;
  revokedAt: string | null;
  revokeReason: string | null;
}

const parseRunId = (v: string | undefined) => {
  if (!v) return undefined;
  const m = v.trim().match(/^(?:RUN-)?0*(\d+)$/i);
  return m ? Number(m[1]) : -1;
};
const ci = (a: string | null | undefined, b: string) => (a ?? '').toLowerCase().includes(b.trim().toLowerCase());

/**
 * Execution history: test runs, every execution record, the current position per test, exclusions and identity
 * merges. Reads history; the only things it writes are exclusions, merges, recorded runs and the materialised latest
 * positions. Execution records, evidence and AI analyses are never changed or deleted here.
 */
export class HistoryService {
  constructor(private readonly ctx: AppContext) {}

  /** Startup: identities for older records, then every current position. */
  maintain() {
    const mapped = backfillIdentities(this.ctx.db);
    // Platform runs started before executed_by existed were executed by the platform runner (not by the approver).
    // Only runs that actually started; runs that never started keep executed_by empty.
    const legacy = this.ctx.db
      .select({ id: executionRequests.id })
      .from(executionRequests)
      .where(and(isNull(executionRequests.executedBy), eq(executionRequests.source, 'platform'), isNotNull(executionRequests.startedAt)))
      .all()
      .map((r) => r.id);
    if (legacy.length) this.ctx.db.update(executionRequests).set({ executedBy: this.ctx.config.history.executorId }).where(inArray(executionRequests.id, legacy)).run();
    const named = this.nameLegacyRuns();
    const tests = refreshLatest(this.ctx.db);
    return { mappedResults: mapped, runsAttributed: legacy.length, runsNamed: named, tests };
  }

  /**
   * Platform runs created before test runs had names (name is set at creation for every newer run): a default name,
   * and execution type Retest when every requested test case's last valid execution before the run had failed.
   */
  private nameLegacyRuns() {
    const legacy = this.ctx.db.select().from(executionRequests).where(and(isNull(executionRequests.name), eq(executionRequests.source, 'platform'))).orderBy(executionRequests.id).all();
    if (!legacy.length) return 0;
    const records = this.allRecords();
    for (const e of legacy) {
      const before = records.filter((x) => x.executionId < e.id && x.testCaseId !== null && e.testCaseIds.includes(x.testCaseId));
      const pos = positions(before.map((x) => ({ resultId: x.resultId, executionId: x.executionId, testId: x.testCaseId!, status: x.status, timedOut: x.timedOut, executedAt: x.executedAt, excluded: Boolean(x.excluded) })));
      const retest = e.testCaseIds.length > 0 && e.testCaseIds.every((id) => ['Failed', 'Timed Out'].includes(pos.get(id)?.lastValid?.outcome ?? ''));
      const executionType = retest ? 'Retest' : e.executionType;
      this.ctx.db.update(executionRequests).set({ name: defaultRunName({ ...e, executionType }), executionType }).where(and(eq(executionRequests.id, e.id), isNull(executionRequests.name))).run();
    }
    return legacy.length;
  }

  canManage(actor: string) {
    return this.ctx.config.history.qaLeads.some((u) => u.toLowerCase() === actor.toLowerCase());
  }

  private requireLead(actor: string, what: string) {
    if (!this.ctx.config.history.qaLeads.length) throw forbidden(`${what} is disabled: no QA leads are configured (set QA_LEADS in .env).`);
    if (!this.canManage(actor)) throw forbidden(`${what} requires a QA lead (QA_LEADS). "${actor}" is not one.`);
  }

  // ---------------------------------------------------------------- base rows

  private exclusionsByResult(ids?: number[]) {
    const q = this.ctx.db.select().from(resultExclusions);
    const rows = (ids ? (ids.length ? q.where(inArray(resultExclusions.executionResultId, ids)).all() : []) : q.all()).sort((a, b) => a.id - b.id);
    const map = new Map<number, ExclusionView[]>();
    for (const r of rows) map.set(r.executionResultId, [...(map.get(r.executionResultId) ?? []), r]);
    return map;
  }

  /** Every execution record with its run, test, analysis, exclusion and resolution (unfiltered). */
  private allRecords() {
    const db = this.ctx.db;
    const canon = canonicalMap(db);
    const rows = db
      .select({ r: executionResults, e: executionRequests, tc: testCases, m: testCaseMappings })
      .from(executionResults)
      .innerJoin(executionRequests, eq(executionRequests.id, executionResults.executionId))
      .leftJoin(testCases, eq(testCases.id, executionResults.testCaseId))
      .leftJoin(testCaseMappings, eq(testCaseMappings.testCaseId, executionResults.testCaseId))
      .all();
    const ids = rows.map((x) => x.r.id);
    const analyses = new Map<number, typeof failureAnalyses.$inferSelect>();
    if (ids.length) for (const a of db.select().from(failureAnalyses).orderBy(desc(failureAnalyses.id)).all()) if (!analyses.has(a.executionResultId)) analyses.set(a.executionResultId, a);
    const attempts = new Map<number, number>();
    for (const a of db.select({ id: executionAttempts.executionResultId }).from(executionAttempts).all()) attempts.set(a.id, (attempts.get(a.id) ?? 0) + 1);
    const excl = this.exclusionsByResult();
    const tests = new Map(db.select().from(automationTests).all().map((t) => [t.id, t]));
    const hist: HistRow[] = [];
    const records = rows.map(({ r, e, tc, m }) => {
      const testId = r.automationTestId !== null ? canon.get(r.automationTestId) ?? r.automationTestId : null;
      const allExcl = excl.get(r.id) ?? [];
      const active = allExcl.find((x) => !x.revokedAt) ?? null;
      const fa = analyses.get(r.id);
      const outcome = reportOutcome(r.status, r.timedOut);
      const executedAt = r.startedAt ?? e.startedAt ?? r.createdAt;
      if (testId !== null) hist.push({ resultId: r.id, executionId: r.executionId, testId, status: r.status, timedOut: r.timedOut, executedAt, excluded: Boolean(active) });
      const t = testId !== null ? tests.get(testId) : undefined;
      return {
        resultId: r.id,
        executionId: r.executionId,
        runId: runIdOf(r.executionId),
        runName: e.name,
        runState: e.state,
        executionType: e.executionType,
        source: e.source,
        environment: e.environment,
        storyId: e.storyId,
        requestedBy: e.requestedBy,
        approvedBy: e.approvedBy,
        executedBy: e.executedBy,
        adoPlanId: m?.adoPlanId ?? e.adoPlanId,
        adoSuiteId: m?.adoSuiteId ?? e.adoSuiteId,
        testId,
        testName: t?.title ?? r.title,
        automationId: t?.automationId ?? null,
        testCaseId: r.testCaseId,
        testCaseTitle: tc?.title ?? null,
        module: tc?.module ?? null,
        title: r.title,
        file: r.file,
        status: r.status,
        outcome,
        timedOut: r.timedOut,
        flaky: r.flaky,
        attempts: attempts.get(r.id) ?? Math.max(1, r.retries + 1),
        durationMs: r.durationMs,
        executedAt,
        finishedAt: r.finishedAt ?? e.finishedAt,
        failureReason: r.errorMessage ? r.errorMessage.split('\n').find((l) => l.trim())?.slice(0, 300) ?? null : null,
        category: fa?.category ?? null,
        broadClass: fa ? broadFailureClass(fa.category as FailureCategory, Boolean((fa.details as any)?.inconclusive)) : null,
        confidence: fa?.confidence ?? null,
        analysisReview: fa?.reviewStatus ?? null,
        excluded: active,
        exclusionHistory: allExcl,
        resolvedBy: null as null | { resultId: number; executionId: number; runId: string; at: string },
      };
    });
    const res = resolutions(hist);
    for (const rec of records) {
      const by = res.get(rec.resultId);
      if (by) rec.resolvedBy = { resultId: by.resultId, executionId: by.executionId, runId: runIdOf(by.executionId), at: by.executedAt };
    }
    return records;
  }

  /** Scope filters: everything except status / category / exclusion view, which apply per view. */
  private inScope(rec: ReturnType<HistoryService['allRecords']>[number], f: HistoryFilters) {
    const runId = parseRunId(f.runId);
    if (runId !== undefined && rec.executionId !== runId) return false;
    if (f.from && rec.executedAt < f.from) return false;
    if (f.to && rec.executedAt > `${f.to}T23:59:59.999Z`) return false;
    if (f.executedBy && !ci(rec.executedBy, f.executedBy)) return false;
    if (f.requestedBy && !ci(rec.requestedBy, f.requestedBy)) return false;
    if (f.executionType && rec.executionType !== f.executionType) return false;
    if (f.environment && rec.environment !== f.environment.toLowerCase()) return false;
    if (f.storyId && rec.storyId !== f.storyId) return false;
    if (f.suiteId && rec.adoSuiteId !== f.suiteId) return false;
    if (f.testCaseId && rec.testCaseId !== f.testCaseId) return false;
    if (f.testId && rec.testId !== f.testId) return false;
    if (f.flaky !== undefined && rec.flaky !== f.flaky) return false;
    return true;
  }

  // ---------------------------------------------------------------- the three views

  /** ALL EXECUTIONS: every execution record (newest first); excluded records are flagged, not hidden. */
  executions(f: HistoryFilters = {}) {
    const mode = f.excluded ?? 'include';
    return this.allRecords()
      .filter((x) => this.inScope(x, f))
      .filter((x) => !f.status || x.outcome === f.status)
      .filter((x) => !f.category || x.category === f.category || x.broadClass === f.category)
      .filter((x) => (mode === 'only' ? x.excluded : mode === 'hide' ? !x.excluded : true))
      .sort((a, b) => (a.executedAt < b.executedAt ? 1 : a.executedAt > b.executedAt ? -1 : b.resultId - a.resultId))
      .slice(0, Math.min(f.limit ?? 1000, 20000))
      .map(({ exclusionHistory, ...x }) => ({ ...x, exclusionCount: exclusionHistory.length }));
  }

  /**
   * LATEST RESULTS: one row per test in scope. Latest execution (any outcome) and last valid execution (Passed /
   * Failed / Timed Out) are computed within the selected scope; the status filter applies to the latest outcome.
   */
  latest(f: HistoryFilters = {}) {
    const scoped = this.allRecords().filter((x) => this.inScope(x, f) && x.testId !== null);
    const byId = new Map(scoped.map((x) => [x.resultId, x]));
    const pos = positions(scoped.map((x) => ({ resultId: x.resultId, executionId: x.executionId, testId: x.testId!, status: x.status, timedOut: x.timedOut, executedAt: x.executedAt, excluded: Boolean(x.excluded) })));
    const view = (id: number | undefined) => {
      const x = id ? byId.get(id) : undefined;
      return x ? { resultId: x.resultId, executionId: x.executionId, runId: x.runId, outcome: x.outcome, at: x.executedAt, executedBy: x.executedBy, failureReason: x.failureReason, category: x.category, broadClass: x.broadClass } : null;
    };
    const rows = [...pos.values()].map((p) => {
      const any = scoped.filter((x) => x.testId === p.testId).sort((a, b) => b.resultId - a.resultId)[0]!;
      const latest = view(p.latest?.resultId);
      const lastValid = view(p.lastValid?.resultId);
      return {
        testId: p.testId,
        testName: any.testName,
        automationId: any.automationId,
        testCaseId: any.testCaseId,
        testCaseTitle: any.testCaseTitle,
        storyId: any.storyId,
        file: any.file,
        latest,
        lastValid,
        executions: p.executions,
        failures: p.failures,
        passes: p.passes,
        excluded: p.excluded,
        /** Latest valid result passed after earlier failures in scope. */
        resolved: p.lastValid?.outcome === 'Passed' && p.failures > 0,
      };
    });
    return rows
      .filter((r) => !f.status || r.latest?.outcome === f.status || (f.status === 'Excluded only' && !r.latest))
      .sort((a, b) => ((a.latest?.at ?? '') < (b.latest?.at ?? '') ? 1 : -1));
  }

  /** TEST RUNS: grouped runs with their counts and overall status (newest first). */
  runs(f: HistoryFilters = {}) {
    const records = this.allRecords();
    const byRun = new Map<number, typeof records>();
    for (const r of records) byRun.set(r.executionId, [...(byRun.get(r.executionId) ?? []), r]);
    const runId = parseRunId(f.runId);
    const runs = this.ctx.db.select().from(executionRequests).orderBy(desc(executionRequests.id)).all();
    const out = [];
    for (const e of runs) {
      const recs = byRun.get(e.id) ?? [];
      const when = e.startedAt ?? e.requestedAt;
      if (runId !== undefined && e.id !== runId) continue;
      if (f.from && when < f.from) continue;
      if (f.to && when > `${f.to}T23:59:59.999Z`) continue;
      if (f.executedBy && !ci(e.executedBy, f.executedBy)) continue;
      if (f.requestedBy && !ci(e.requestedBy, f.requestedBy)) continue;
      if (f.executionType && e.executionType !== f.executionType) continue;
      if (f.environment && e.environment !== f.environment.toLowerCase()) continue;
      if (f.storyId && e.storyId !== f.storyId) continue;
      if (f.suiteId && e.adoSuiteId !== f.suiteId && !recs.some((x) => x.adoSuiteId === f.suiteId)) continue;
      if (f.testCaseId && !recs.some((x) => x.testCaseId === f.testCaseId) && !e.testCaseIds.includes(f.testCaseId)) continue;
      if (f.testId && !recs.some((x) => x.testId === f.testId)) continue;
      const counts = runCounts(recs.map((x) => ({ status: x.status, timedOut: x.timedOut, excluded: Boolean(x.excluded) })));
      const status = runStatus(e.state, counts);
      if (f.status && status !== f.status) continue;
      out.push({ ...this.runSummary(e, counts), status });
      if (out.length >= Math.min(f.limit ?? 500, 5000)) break;
    }
    return out;
  }

  private runSummary(e: typeof executionRequests.$inferSelect, counts: RunCounts) {
    const dto = toExecutionDto(e);
    const { logTail: _log, ...rest } = dto;
    return { ...rest, counts, durationMs: e.startedAt && e.finishedAt ? new Date(e.finishedAt).getTime() - new Date(e.startedAt).getTime() : null };
  }

  /** One test run with every record (excluded ones flagged). */
  run(id: number) {
    const e = this.ctx.db.select().from(executionRequests).where(eq(executionRequests.id, id)).get();
    if (!e) throw notFound(`Test run ${runIdOf(id)}`);
    const records = this.executions({ runId: String(id), limit: 20000 }).sort((a, b) => a.resultId - b.resultId);
    const counts = runCounts(records.map((x) => ({ status: x.status, timedOut: x.timedOut, excluded: Boolean(x.excluded) })));
    return { run: { ...this.runSummary(e, counts), status: runStatus(e.state, counts), logTail: e.logTail, analyzerSummary: e.analyzerSummary ?? null, adoRunId: e.adoRunId }, results: records };
  }

  // ---------------------------------------------------------------- one test's history

  /** A test identity by id (canonical), or by AQA test case id. */
  resolveTestRef(ref: { testId?: number; testCaseId?: number }): number {
    const canon = canonicalMap(this.ctx.db);
    if (ref.testId) {
      if (!canon.has(ref.testId)) throw notFound(`Test ${ref.testId}`);
      return canon.get(ref.testId)!;
    }
    if (ref.testCaseId) {
      const a = this.ctx.db.select().from(automationTestAliases).where(and(eq(automationTestAliases.kind, 'test-case'), eq(automationTestAliases.value, String(ref.testCaseId)))).get();
      if (!a) throw notFound(`Execution history of AQA-${ref.testCaseId}`);
      return canon.get(a.automationTestId) ?? a.automationTestId;
    }
    throw badRequest('Give a test id or a test case id.');
  }

  /** Chronological execution history of one test, with evidence, AI analysis, exclusions and resolutions. */
  testHistory(testId: number) {
    const canon = canonicalMap(this.ctx.db);
    const id = canon.get(testId) ?? testId;
    const t = this.ctx.db.select().from(automationTests).where(eq(automationTests.id, id)).get();
    if (!t) throw notFound(`Test ${testId}`);
    const memberIds = [...canon].filter(([, c]) => c === id).map(([m]) => m);
    const identities = this.ctx.db.select().from(automationTests).where(inArray(automationTests.id, memberIds)).all();
    const aliases = this.ctx.db.select().from(automationTestAliases).where(inArray(automationTestAliases.automationTestId, memberIds)).all();
    const records = chronological(this.allRecords().filter((x) => x.testId === id));
    const ids = records.map((x) => x.resultId);
    const atts = ids.length ? this.ctx.db.select().from(attachments).where(inArray(attachments.executionResultId, ids)).all() : [];
    const attemptRows = ids.length ? this.ctx.db.select({ id: executionAttempts.id, resultId: executionAttempts.executionResultId, attemptNo: executionAttempts.attemptNo }).from(executionAttempts).where(inArray(executionAttempts.executionResultId, ids)).all() : [];
    const attemptNo = new Map(attemptRows.map((a) => [a.id, a.attemptNo]));
    const analyses = ids.length ? this.ctx.db.select().from(failureAnalyses).where(inArray(failureAnalyses.executionResultId, ids)).orderBy(desc(failureAnalyses.id)).all() : [];
    const ev = (resultId: number, kinds: string[]) =>
      atts
        .filter((a) => a.executionResultId === resultId && kinds.includes(a.kind))
        .map((a) => ({ id: a.id, name: a.name, kind: a.kind, attemptNo: a.attemptId ? attemptNo.get(a.attemptId) ?? null : null, size: a.size, available: !a.deletedAt && this.ctx.evidence.exists(a.relPath), deletedAt: a.deletedAt }));
    const pos = positions(records.map((x) => ({ resultId: x.resultId, executionId: x.executionId, testId: id, status: x.status, timedOut: x.timedOut, executedAt: x.executedAt, excluded: Boolean(x.excluded) }))).get(id) ?? null;
    return {
      test: {
        id,
        title: t.title,
        testCaseTitle: t.testCaseId ? this.ctx.db.select({ title: testCases.title }).from(testCases).where(eq(testCases.id, t.testCaseId)).get()?.title ?? null : null,
        storyId: records[records.length - 1]?.storyId ?? null,
        file: t.file,
        automationId: t.automationId,
        testCaseId: t.testCaseId,
        playwrightTestId: t.playwrightTestId,
        firstSeenAt: t.firstSeenAt,
        lastSeenAt: t.lastSeenAt,
        mergedIdentities: identities.filter((x) => x.id !== id).map((x) => ({ id: x.id, title: x.title, file: x.file, mergedBy: x.mergedBy, mergedAt: x.mergedAt, mergeReason: x.mergeReason })),
        aliases: aliases.map((a) => ({ kind: a.kind, value: a.value })),
      },
      position: pos
        ? {
            latest: pos.latest ? { resultId: pos.latest.resultId, runId: runIdOf(pos.latest.executionId), outcome: pos.latest.outcome, at: pos.latest.executedAt } : null,
            lastValid: pos.lastValid ? { resultId: pos.lastValid.resultId, runId: runIdOf(pos.lastValid.executionId), outcome: pos.lastValid.outcome, at: pos.lastValid.executedAt } : null,
            executions: pos.executions,
            failures: pos.failures,
            passes: pos.passes,
            excluded: pos.excluded,
          }
        : null,
      executions: records.map((x) => {
        const fa = analyses.find((a) => a.executionResultId === x.resultId);
        return {
          ...x,
          evidence: {
            screenshots: ev(x.resultId, ['screenshot']),
            videos: ev(x.resultId, ['video']),
            traces: ev(x.resultId, ['trace']),
            logs: ev(x.resultId, ['log', 'page-snapshot']),
          },
          analysis: fa
            ? { id: fa.id, category: fa.category, confidence: fa.confidence, rootCause: fa.rootCause, recommendedAction: fa.recommendedAction, broadClass: x.broadClass, reviewStatus: fa.reviewStatus, provider: fa.provider, isMock: fa.isMock, inconclusive: Boolean((fa.details as any)?.inconclusive), createdAt: fa.createdAt }
            : null,
        };
      }),
    };
  }

  /** History context of one result: its run, outcome, exclusion, resolution and the test's other executions. */
  forResult(resultId: number) {
    const rec = this.allRecords().find((x) => x.resultId === resultId);
    if (!rec) throw notFound(`Execution result ${resultId}`);
    const others = rec.testId !== null ? chronological(this.allRecords().filter((x) => x.testId === rec.testId)) : [rec];
    const pos = rec.testId !== null ? positions(others.map((x) => ({ resultId: x.resultId, executionId: x.executionId, testId: rec.testId!, status: x.status, timedOut: x.timedOut, executedAt: x.executedAt, excluded: Boolean(x.excluded) }))).get(rec.testId) : undefined;
    return {
      ...rec,
      isLatest: pos?.latest?.resultId === resultId,
      position: pos
        ? { latest: pos.latest ? { resultId: pos.latest.resultId, runId: runIdOf(pos.latest.executionId), outcome: pos.latest.outcome } : null, lastValid: pos.lastValid ? { resultId: pos.lastValid.resultId, runId: runIdOf(pos.lastValid.executionId), outcome: pos.lastValid.outcome } : null, executions: pos.executions, failures: pos.failures }
        : null,
      timeline: others.map((x) => ({ resultId: x.resultId, runId: x.runId, outcome: x.outcome, at: x.executedAt, excluded: Boolean(x.excluded), current: x.resultId === resultId })),
    };
  }

  // ---------------------------------------------------------------- exclusions (QA leads, reason, reversible, audited)

  private result(resultId: number) {
    const r = this.ctx.db.select().from(executionResults).where(eq(executionResults.id, resultId)).get();
    if (!r) throw notFound(`Execution result ${resultId}`);
    return r;
  }

  exclusionHistory(resultId: number) {
    this.result(resultId);
    return this.exclusionsByResult([resultId]).get(resultId) ?? [];
  }

  exclude(resultId: number, reason: string, actor: string) {
    this.requireLead(actor, 'Excluding a result from reporting');
    const r = this.result(resultId);
    if (this.exclusionHistory(resultId).some((x) => !x.revokedAt)) throw conflict(`Result ${resultId} is already excluded from reporting.`);
    const row = this.ctx.db.insert(resultExclusions).values({ executionResultId: resultId, reason: reason.trim(), excludedBy: actor, excludedAt: nowIso() }).returning().get();
    this.ctx.audit.record(actor, 'result.exclude', 'execution_result', resultId, { exclusionId: row.id, reason: row.reason, runId: runIdOf(r.executionId), status: r.status });
    if (r.automationTestId) refreshLatest(this.ctx.db, [r.automationTestId]);
    return { resultId, excluded: row, history: this.exclusionHistory(resultId) };
  }

  restore(resultId: number, reason: string, actor: string) {
    this.requireLead(actor, 'Restoring an excluded result');
    const r = this.result(resultId);
    const active = this.exclusionHistory(resultId).find((x) => !x.revokedAt);
    if (!active) throw conflict(`Result ${resultId} is not excluded.`);
    this.ctx.db.update(resultExclusions).set({ revokedBy: actor, revokedAt: nowIso(), revokeReason: reason.trim() }).where(and(eq(resultExclusions.id, active.id), isNull(resultExclusions.revokedAt))).run();
    this.ctx.audit.record(actor, 'result.restore', 'execution_result', resultId, { exclusionId: active.id, reason: reason.trim(), runId: runIdOf(r.executionId) });
    if (r.automationTestId) refreshLatest(this.ctx.db, [r.automationTestId]);
    return { resultId, excluded: null, history: this.exclusionHistory(resultId) };
  }

  /** Every exclusion ever made (active and restored), newest first. */
  listExclusions() {
    return this.ctx.db.select().from(resultExclusions).orderBy(desc(resultExclusions.id)).all();
  }

  // ---------------------------------------------------------------- identity merge (renamed tests)

  merge(testId: number, intoId: number, reason: string, actor: string) {
    this.requireLead(actor, 'Merging test identities');
    const canon = canonicalMap(this.ctx.db);
    if (!canon.has(testId)) throw notFound(`Test ${testId}`);
    if (!canon.has(intoId)) throw notFound(`Test ${intoId}`);
    const from = canon.get(testId)!;
    const into = canon.get(intoId)!;
    if (from === into) throw conflict('Both ids are already the same test.');
    const [a, b] = [from, into].map((id) => this.ctx.db.select().from(automationTests).where(eq(automationTests.id, id)).get()!);
    if (a!.testCaseId && b!.testCaseId && a!.testCaseId !== b!.testCaseId) throw conflict(`Test ${from} is AQA-${a!.testCaseId} and test ${into} is AQA-${b!.testCaseId}: different test cases cannot be merged.`);
    this.ctx.db.update(automationTests).set({ mergedInto: into, mergedBy: actor, mergedAt: nowIso(), mergeReason: reason.trim() }).where(eq(automationTests.id, from)).run();
    this.ctx.audit.record(actor, 'test.merge', 'automation_test', from, { into, reason: reason.trim(), fromTitle: a!.title, intoTitle: b!.title });
    refreshLatest(this.ctx.db, [from, into]);
    return this.testHistory(into);
  }

  /** Test identities (for the merge picker and search). */
  tests(search?: string) {
    const canon = canonicalMap(this.ctx.db);
    return this.ctx.db
      .select()
      .from(automationTests)
      .all()
      .filter((t) => canon.get(t.id) === t.id)
      .filter((t) => !search || ci(t.title, search) || ci(t.file, search) || ci(t.automationId, search) || (t.testCaseId !== null && `aqa-${t.testCaseId}` === search.trim().toLowerCase()))
      .map((t) => ({ id: t.id, title: t.title, file: t.file, testCaseId: t.testCaseId, automationId: t.automationId, lastSeenAt: t.lastSeenAt }));
  }

  // ---------------------------------------------------------------- recorded runs (Manual / CI/CD)

  record(input: RunRecordInput, actor: string) {
    const db = this.ctx.db;
    const caseIds = [...new Set(input.results.map((r) => r.testCaseId).filter((x): x is number => Boolean(x)))];
    if (caseIds.length) {
      const found = db.select({ id: testCases.id }).from(testCases).where(inArray(testCases.id, caseIds)).all().map((x) => x.id);
      const missing = caseIds.filter((id) => !found.includes(id));
      if (missing.length) throw badRequest(`Unknown test case(s): ${missing.map((id) => `AQA-${id}`).join(', ')}.`);
    }
    const started = input.startedAt ?? nowIso();
    const finished = input.finishedAt ?? started;
    const run = db.transaction((tx) => {
      const e = tx
        .insert(executionRequests)
        .values({
          storyId: input.storyId ?? null,
          environment: input.environment.toLowerCase(),
          scope: 'story',
          state: 'completed',
          testCaseIds: caseIds,
          specFiles: [],
          grep: null,
          requestedBy: actor,
          approvedBy: null,
          executedBy: input.executedBy,
          name: input.name,
          executionType: input.executionType,
          source: 'recorded',
          externalRef: input.externalRef ?? null,
          requestedAt: nowIso(),
          startedAt: started,
          finishedAt: finished,
        })
        .returning()
        .get();
      for (const r of input.results) {
        const automationTestId = resolveTest(tx as any, { automationId: r.automationId ?? null, testCaseId: r.testCaseId ?? null, playwrightTestId: null, file: r.file ?? null, title: r.title, seenAt: r.startedAt ?? started });
        tx.insert(executionResults)
          .values({ executionId: e.id, testCaseId: r.testCaseId ?? null, automationTestId, title: r.title, file: r.file ?? null, status: r.status, timedOut: r.status === 'Failed' && r.timedOut, durationMs: r.durationMs, startedAt: r.startedAt ?? started, errorMessage: r.errorMessage ?? null })
          .run();
      }
      return e;
    });
    const rows = db.select().from(executionResults).where(eq(executionResults.executionId, run.id)).all();
    const counts = runCounts(rows.map((r) => ({ status: r.status, timedOut: r.timedOut, excluded: false })));
    db.update(executionRequests)
      .set({ summary: { total: counts.total, passed: counts.passed, failed: counts.failed, timedOut: counts.timedOut, skipped: counts.skipped, blocked: counts.blocked, notRun: counts.notRun, durationMs: rows.reduce((n, r) => n + r.durationMs, 0) } })
      .where(eq(executionRequests.id, run.id))
      .run();
    refreshLatest(db, [...new Set(rows.map((r) => r.automationTestId!))]);
    this.ctx.audit.record(actor, 'run.record', 'execution', run.id, { runId: runIdOf(run.id), executionType: input.executionType, executedBy: input.executedBy, environment: run.environment, externalRef: input.externalRef ?? null, results: rows.length });
    return this.run(run.id);
  }

  // ---------------------------------------------------------------- dashboard statistics

  /** The two reporting perspectives, never combined, plus exclusion monitoring. */
  stats(f: HistoryFilters = {}) {
    const all = this.allRecords();
    const scoped = all.filter((x) => this.inScope(x, f));
    const hist = scoped.filter((x) => x.testId !== null).map((x) => ({ resultId: x.resultId, executionId: x.executionId, testId: x.testId!, status: x.status, timedOut: x.timedOut, executedAt: x.executedAt, excluded: Boolean(x.excluded) }));
    const pos = positions(hist);
    const runIds = new Set(scoped.map((x) => x.executionId));
    const current = currentStatus(pos.values());
    // Records without an identity cannot happen after maintenance, but are never silently dropped from history.
    const historical = historicalStats(
      scoped.map((x) => ({ resultId: x.resultId, executionId: x.executionId, testId: x.testId ?? -x.resultId, status: x.status, timedOut: x.timedOut, executedAt: x.executedAt, excluded: Boolean(x.excluded) })),
      runIds.size,
    );
    const failingNow = [...pos.values()]
      .filter((p) => p.latest && (p.latest.outcome === 'Failed' || p.latest.outcome === 'Timed Out'))
      .map((p) => scoped.find((x) => x.resultId === p.latest!.resultId)!)
      .sort((a, b) => (a.executedAt < b.executedAt ? 1 : -1));
    const classifications: Record<string, number> = {};
    for (const x of failingNow) classifications[x.broadClass ?? 'Not analysed'] = (classifications[x.broadClass ?? 'Not analysed'] ?? 0) + 1;
    const failureCounts = [...pos.values()].filter((p) => p.failures > 0).sort((a, b) => b.failures - a.failures || b.executions - a.executions).slice(0, 8);
    const latestOf = (testId: number) => pos.get(testId)?.latest?.outcome ?? null;
    return {
      perspective: {
        current: 'Latest execution per test in scope (excluded records ignored). Pass % = latest Passed / tests.',
        historical: 'Every execution record in scope (excluded records ignored). Failure rate = (Failed + Timed Out) / (Passed + Failed + Timed Out).',
      },
      current,
      historical,
      excluded: {
        /** Records in scope currently excluded from reporting. */
        inScope: historical.excluded,
        /** All records currently excluded (any scope). */
        active: activeExclusions(this.ctx.db).size,
        /** Exclusions ever made, including restored ones. */
        everMade: this.ctx.db.select({ id: resultExclusions.id }).from(resultExclusions).all().length,
        restored: this.ctx.db.select({ id: resultExclusions.id }).from(resultExclusions).where(isNotNull(resultExclusions.revokedAt)).all().length,
      },
      failingNow: failingNow.slice(0, 8).map((x) => ({ resultId: x.resultId, runId: x.runId, testId: x.testId, testCaseId: x.testCaseId, title: x.testCaseTitle ?? x.testName, outcome: x.outcome, category: x.category, at: x.executedAt })),
      classifications,
      awaitingInvestigation: failingNow.filter((x) => !x.analysisReview || x.analysisReview === 'pending').length,
      mostFailing: failureCounts.map((p) => {
        const x = scoped.filter((y) => y.testId === p.testId).sort((a, b) => b.resultId - a.resultId)[0]!;
        return { testId: p.testId, testCaseId: x.testCaseId, title: x.testCaseTitle ?? x.testName, failures: p.failures, executions: p.executions, latest: latestOf(p.testId) as ReportOutcome | null };
      }),
      recentRuns: this.runs({ ...f, status: undefined, limit: 8 }),
      flaky: scoped.filter((x) => x.flaky && !x.excluded).length,
    };
  }
}
