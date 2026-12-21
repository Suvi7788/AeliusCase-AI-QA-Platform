import fs from 'node:fs';
import path from 'node:path';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { SEVERITIES, broadFailureClass, runIdOf, type AnalysisFilters, type BugDraft, type BulkReviewInput, type FailureCategory } from '@aqa/shared';
import { traceForPrompt, domEvidence, domTermsFromError, type TraceSummary } from '../regression/trace.js';
import type { AppContext } from '../context.js';
import { requireAdo } from '../context.js';
import { schema } from '../db/client.js';
import { runFailureAnalyzer, type FailureInput } from '../agents/failure-analyzer.js';
import { AiProviderError, type AiImage } from '../ai/provider.js';
import { AzureDevOpsError } from '../azure-devops/client.js';
import { isInsideDir } from '../regression/results.js';
import { sanitizePageSnapshot, focusTermsFromError } from '../security/snapshot.js';
import { redact } from '../security/redact.js';
import { AppError, badRequest, conflict, forbidden, notFound } from './errors.js';
import { hashContent, nowIso, toBugDto, toFailureDto } from './mappers.js';
import { reproStepsFor } from './repro-steps.js';
import type { TestCaseService } from './test-cases.js';

const { executionResults, executionRequests, executionAttempts, failureAnalyses, attachments, bugs, automationScripts, testCaseMappings, testCases, failureAnalysisReviews, reviewBatches } = schema;

type Priority = 'Critical' | 'High' | 'Medium' | 'Low';
const PRIORITY_RANK: Record<Priority, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };

/**
 * Review priority of an analysis: the bug draft's severity when the AI prepared one, otherwise the test case priority
 * (1 = High, 2 = Medium, 3-4 = Low), otherwise Medium.
 */
export function analysisPriority(bugSeverity: string | null, testCasePriority: number | null): Priority {
  if (bugSeverity) {
    const n = Number(bugSeverity.trim()[0]);
    return n === 1 ? 'Critical' : n === 2 ? 'High' : n === 3 ? 'Medium' : n === 4 ? 'Low' : 'Medium';
  }
  if (testCasePriority !== null) return testCasePriority <= 1 ? 'High' : testCasePriority === 2 ? 'Medium' : 'Low';
  return 'Medium';
}

export class FailureService {
  constructor(
    private readonly ctx: AppContext,
    private readonly cases: TestCaseService,
  ) {}

  /** Runs AGENT 6 on every failed result of an execution that has no analysis yet. */
  async analyzeExecution(executionId: number, actor = 'system') {
    const failed = this.ctx.db.select().from(executionResults).where(eq(executionResults.executionId, executionId)).all().filter((r) => r.status === 'Failed');
    const done = failed.length ? this.ctx.db.select().from(failureAnalyses).where(inArray(failureAnalyses.executionResultId, failed.map((f) => f.id))).all() : [];
    const out = [];
    for (const r of failed) {
      if (done.some((d) => d.executionResultId === r.id)) continue;
      try {
        out.push(await this.analyzeResult(r.id, actor));
      } catch (err) {
        this.ctx.audit.record(actor, 'failure.analyze_error', 'execution_result', r.id, { error: (err as Error).message });
      }
    }
    return out;
  }

  async analyzeResult(resultId: number, actor: string) {
    const r = this.ctx.db.select().from(executionResults).where(eq(executionResults.id, resultId)).get();
    if (!r) throw notFound(`Execution result ${resultId}`);
    if (r.status !== 'Failed') throw badRequest('Only failed results are analysed.');
    const exec = this.ctx.db.select().from(executionRequests).where(eq(executionRequests.id, r.executionId)).get()!;
    const tc = r.testCaseId ? this.cases.getMany([r.testCaseId])[0] ?? null : null;
    const atts = this.ctx.db.select().from(attachments).where(eq(attachments.executionResultId, resultId)).all().filter((x) => !x.deletedAt);
    const attempts = this.ctx.db.select().from(executionAttempts).where(eq(executionAttempts.executionResultId, resultId)).orderBy(executionAttempts.attemptNo).all();
    // Analyse the last FAILED attempt (with retries, an earlier attempt may be the only failure).
    const failedAttempt = [...attempts].reverse().find((x) => x.status === 'Failed') ?? null;
    const attemptAtts = failedAttempt ? atts.filter((x) => x.attemptId === failedAttempt.id) : [];
    const evidenceAtts = attemptAtts.length ? attemptAtts : atts;

    let traceSummary: string | null = null;
    let traceFailedStep: string | null = null;
    if (failedAttempt?.timeline) {
      const summary: TraceSummary = {
        timeline: failedAttempt.timeline as TraceSummary['timeline'],
        console: (failedAttempt.console as TraceSummary['console']) ?? [],
        pageErrors: (failedAttempt.pageErrors as string[]) ?? [],
        network: (failedAttempt.network as TraceSummary['network']) ?? { total: 0, failed: [] },
        frames: [],
        failedAtMs: null,
      };
      traceSummary = traceForPrompt(summary);
      const failing = summary.timeline.filter((t) => t.error && t.category !== 'hook' && t.category !== 'fixture');
      traceFailedStep = failing.length ? failing.sort((x, y) => x.depth - y.depth)[0]!.title : null;
    }
    // Real screenshots only: the full-page failure screenshot and the viewport frame from the trace.
    const images: AiImage[] = [];
    if (this.ctx.config.ai.sendScreenshots && this.ctx.provider.supportsImages) {
      for (const shot of evidenceAtts.filter((x) => x.kind === 'screenshot').slice(0, 2)) {
        if (!this.ctx.evidence.exists(shot.relPath) || shot.size > 4_500_000) continue;
        images.push({ mediaType: shot.contentType === 'image/jpeg' || shot.relPath.endsWith('.jpeg') ? 'image/jpeg' : 'image/png', base64: this.ctx.evidence.readBuffer(shot.relPath).toString('base64'), label: `${shot.name} of "${r.title}"` });
      }
    }
    let pageSnapshot: string | null = null;
    if (this.ctx.config.ai.sendPageSnapshots) {
      const ec = evidenceAtts.find((x) => x.kind === 'page-snapshot' || x.name === 'error-context');
      if (ec && this.ctx.evidence.exists(ec.relPath)) {
        pageSnapshot = sanitizePageSnapshot(this.ctx.evidence.readBuffer(ec.relPath).toString('utf8'), { focus: focusTermsFromError(failedAttempt?.errorMessage ?? r.errorMessage) });
      }
    }
    // DOM elements matching the failure from the trace's DOM snapshots (tag, class, inline style): page content,
    // so only with AI_SEND_PAGE_SNAPSHOTS=true.
    let domElements: string[] = [];
    if (this.ctx.config.ai.sendPageSnapshots) {
      const tr = evidenceAtts.find((x) => x.kind === 'trace');
      const local = tr && this.ctx.evidence.exists(tr.relPath) ? this.ctx.evidence.localPath(tr.relPath) : null;
      if (local) {
        try {
          domElements = domEvidence(local, domTermsFromError(failedAttempt?.errorMessage ?? r.errorMessage));
        } catch {
          domElements = [];
        }
      }
      if (domElements.length) traceSummary = `${traceSummary ?? ''}
DOM elements matching the failure (from the trace DOM snapshot, with inline styles):
${domElements.map((d) => `  ${d}`).join('\n')}`;
    }
    const retryHistory = attempts.map((x) => ({ attempt: x.attemptNo, status: x.status, error: x.errorMessage?.split('\n').find((l) => l.trim()) ?? null }));
    let scriptExcerpt: string | null = null;
    if (r.testCaseId) {
      const m = this.ctx.db.select().from(testCaseMappings).where(eq(testCaseMappings.testCaseId, r.testCaseId)).get();
      const s = m?.scriptId ? this.ctx.db.select().from(automationScripts).where(eq(automationScripts.id, m.scriptId)).get() : null;
      if (s) {
        const idx = s.code.indexOf(`[AQA-${r.testCaseId}]`);
        scriptExcerpt = idx >= 0 ? s.code.slice(Math.max(0, idx - 200), idx + 4000) : s.code.slice(0, 4000);
      }
    }
    const ae = r.analyzerEntry as FailureInput['analyzer'] | null;
    const input: FailureInput = {
      title: r.title,
      file: r.file,
      errorMessage: failedAttempt?.errorMessage ?? r.errorMessage,
      errorStack: failedAttempt?.errorStack ?? r.errorStack,
      errorLocation: failedAttempt?.errorLocation ?? null,
      stdout: failedAttempt?.stdout ?? r.stdout,
      analyzer: ae ? { category: ae.category ?? null, confidence: ae.confidence ?? null, rootCause: ae.rootCause ?? null, recommendation: ae.recommendation ?? null, isMock: Boolean(ae.isMock) } : null,
      testCase: tc ? { id: tc.id, title: tc.title, steps: tc.steps } : null,
      scriptExcerpt,
      traceSummary,
      traceFailedStep,
      pageSnapshot,
      retryHistory,
      environment: exec.environment,
      storyId: exec.storyId,
    };
    let res;
    try {
      res = await runFailureAnalyzer(this.ctx.runner, input, { actor, images });
    } catch (err) {
      if (err instanceof AiProviderError) throw new AppError(`AI failure analysis failed: ${err.message}`, 502, `AI_${err.code}`);
      throw err;
    }
    const o = res.output;
    const row = this.ctx.db
      .insert(failureAnalyses)
      .values({
        executionResultId: resultId,
        category: o.category,
        confidence: o.confidence,
        rootCause: o.rootCause,
        evidence: o.evidence,
        recommendedAction: o.recommendedAction,
        proposedScriptFix: o.proposedScriptFix,
        bugDraft: o.bugDraft,
        details: {
          whatHappened: o.whatHappened,
          failedStep: o.failedStep,
          expectedBehaviour: o.expectedBehaviour,
          actualBehaviour: o.actualBehaviour,
          inconclusive: o.inconclusive,
          investigationSteps: o.investigationSteps,
          broadClass: broadFailureClass(o.category, o.inconclusive),
          attemptNo: failedAttempt?.attemptNo ?? null,
          evidenceSent: { trace: Boolean(traceSummary), domElements: domElements.length, pageSnapshot: Boolean(pageSnapshot), images: res.imagesSent, attempts: attempts.length },
          model: res.model,
        },
        source: res.source,
        provider: res.provider,
        isMock: res.isMock,
      })
      .returning()
      .get();
    if (r.storageDir) {
      try {
        this.ctx.evidence.putBuffer(`${r.storageDir}/analysis.json`, JSON.stringify({ analysisId: row.id, createdAt: row.createdAt, provider: res.provider, model: res.model, isMock: res.isMock, ...o, details: row.details }, null, 2));
      } catch {
        /* evidence folder removed by retention: the database copy remains */
      }
    }
    this.ctx.audit.record(actor, 'failure.analyze', 'execution_result', resultId, { category: o.category, confidence: o.confidence, inconclusive: o.inconclusive, provider: res.provider, isMock: res.isMock, imagesSent: res.imagesSent });
    return toFailureDto(row, null);
  }

  // ---------------------------------------------------------------- review queue

  /** Every analysis with what the queue shows and filters on (test, run, story, priority, newer analysis). */
  private queueRows() {
    const db = this.ctx.db;
    const rows = db
      .select({ fa: failureAnalyses, r: executionResults, e: executionRequests, tc: testCases })
      .from(failureAnalyses)
      .innerJoin(executionResults, eq(executionResults.id, failureAnalyses.executionResultId))
      .innerJoin(executionRequests, eq(executionRequests.id, executionResults.executionId))
      .leftJoin(testCases, eq(testCases.id, executionResults.testCaseId))
      .all();
    const bugRows = db.select({ id: bugs.id, analysisId: bugs.failureAnalysisId, status: bugs.status }).from(bugs).all();
    const latestByResult = new Map<number, number>();
    for (const { fa } of rows) latestByResult.set(fa.executionResultId, Math.max(latestByResult.get(fa.executionResultId) ?? 0, fa.id));
    return rows.map(({ fa, r, e, tc }) => {
      const bug = bugRows.find((b) => b.analysisId === fa.id && b.status !== 'rejected') ?? null;
      const draft = (fa.bugDraft as BugDraft | null) ?? null;
      const priority = analysisPriority(draft?.severity ?? null, tc?.priority ?? null);
      return {
        ...toFailureDto(fa, bug?.id ?? null),
        bugDraft: draft,
        broadClass: broadFailureClass(fa.category as FailureCategory, Boolean((fa.details as any)?.inconclusive)),
        inconclusive: Boolean((fa.details as any)?.inconclusive),
        priority,
        priorityRank: PRIORITY_RANK[priority],
        priorityReason: draft?.severity ? `bug draft severity ${draft.severity}` : tc ? `test case priority ${tc.priority}` : 'default (no test case)',
        storyId: e.storyId,
        runId: runIdOf(e.id),
        environment: e.environment,
        supersededBy: latestByResult.get(fa.executionResultId) !== fa.id ? latestByResult.get(fa.executionResultId)! : null,
        result: { id: r.id, executionId: r.executionId, title: r.title, testCaseId: r.testCaseId, testCaseTitle: tc?.title ?? null, status: r.status, timedOut: r.timedOut, errorMessage: r.errorMessage },
      };
    });
  }

  private matches(x: ReturnType<FailureService['queueRows']>[number], f: Omit<AnalysisFilters, 'status' | 'sort'>) {
    const run = f.runId?.trim().match(/^(?:RUN-)?0*(\d+)$/i);
    if (f.runId && (!run || x.result.executionId !== Number(run[1]))) return false;
    if (f.from && x.createdAt < f.from) return false;
    if (f.to && x.createdAt > `${f.to}T23:59:59.999Z`) return false;
    if (f.storyId && x.storyId !== f.storyId) return false;
    if (f.testCaseId && x.result.testCaseId !== f.testCaseId) return false;
    if (f.category && x.category !== f.category && x.broadClass !== f.category) return false;
    if (f.priority && x.priority !== f.priority) return false;
    if (f.reviewedBy && !(x.reviewedBy ?? '').toLowerCase().includes(f.reviewedBy.trim().toLowerCase())) return false;
    if (f.q) {
      const hay = [x.rootCause, x.recommendedAction, x.category, x.broadClass, x.result.title, x.result.testCaseTitle, x.result.errorMessage, x.reviewComment, x.reviewedBy, x.result.testCaseId ? `AQA-${x.result.testCaseId}` : '', x.runId, ...x.evidence].join(' ').toLowerCase();
      if (!f.q.trim().toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  }

  /**
   * The review queue. Default: Pending only, highest priority first, oldest first within a priority. Approved and
   * Dismissed views: most recently reviewed first (or by analysis date). All: Pending first, then the reviewed ones.
   */
  list(input: Partial<AnalysisFilters> = {}) {
    const f = { status: 'pending' as const, ...input };
    const rows = this.queueRows().filter((x) => this.matches(x, f) && (f.status === 'all' || x.reviewStatus === f.status));
    const pendingOrder = (a: typeof rows[number], b: typeof rows[number]) => a.priorityRank - b.priorityRank || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id - b.id);
    const reviewedOrder = (a: typeof rows[number], b: typeof rows[number]) => {
      const k = f.sort === 'createdAt' ? 'createdAt' : 'reviewedAt';
      const [x, y] = [a[k] ?? a.createdAt, b[k] ?? b.createdAt];
      return x < y ? 1 : x > y ? -1 : b.id - a.id;
    };
    return rows.sort((a, b) => {
      const pa = a.reviewStatus === 'pending' ? 0 : 1;
      const pb = b.reviewStatus === 'pending' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return pa === 0 ? pendingOrder(a, b) : reviewedOrder(a, b);
    });
  }

  /** Counts per review status in the filtered scope (the status filter itself is ignored). */
  counts(input: Partial<AnalysisFilters> = {}) {
    const rows = this.queueRows().filter((x) => this.matches(x, input));
    const n = (s: string) => rows.filter((x) => x.reviewStatus === s).length;
    return { pending: n('pending'), approved: n('approved'), dismissed: n('dismissed'), total: rows.length };
  }

  /** Review history of one analysis, oldest first. */
  reviewHistory(analysisId: number) {
    if (!this.ctx.db.select({ id: failureAnalyses.id }).from(failureAnalyses).where(eq(failureAnalyses.id, analysisId)).get()) throw notFound(`Failure analysis ${analysisId}`);
    return this.ctx.db.select().from(failureAnalysisReviews).where(eq(failureAnalysisReviews.analysisId, analysisId)).orderBy(failureAnalysisReviews.id).all();
  }

  /**
   * One review status change, applied only if the analysis is still in the expected state and version. The AI outcome
   * (category, confidence, root cause, details) is never written here.
   */
  private transition(
    analysisId: number,
    t: { action: 'approve' | 'dismiss' | 'reopen'; decision: string | null; actor: string; comment?: string | null; expectedVersion?: number; actionType: 'individual' | 'bulk'; batchId?: number | null },
  ) {
    return this.ctx.db.transaction((tx) => {
      const fa = tx.select().from(failureAnalyses).where(eq(failureAnalyses.id, analysisId)).get();
      if (!fa) throw notFound(`Failure analysis ${analysisId}`);
      const from = t.action === 'reopen' ? fa.reviewStatus : 'pending';
      if (t.action !== 'reopen' && fa.reviewStatus !== 'pending') {
        throw conflict(`Analysis ${analysisId} is already ${fa.reviewStatus}${fa.reviewedBy ? ` by ${fa.reviewedBy}` : ''}${fa.reviewedAt ? ` on ${fa.reviewedAt}` : ''}.`, { reviewStatus: fa.reviewStatus, reviewedBy: fa.reviewedBy, reviewedAt: fa.reviewedAt });
      }
      if (t.expectedVersion !== undefined && t.expectedVersion !== fa.reviewVersion) {
        throw conflict(`Analysis ${analysisId} changed since you loaded it (now ${fa.reviewStatus}${fa.reviewedBy ? ` by ${fa.reviewedBy}` : ''}). Reload and try again.`, { reviewStatus: fa.reviewStatus, reviewVersion: fa.reviewVersion });
      }
      const to = t.action === 'approve' ? 'approved' : t.action === 'dismiss' ? 'dismissed' : 'pending';
      const at = nowIso();
      const res = tx
        .update(failureAnalyses)
        .set(
          t.action === 'reopen'
            ? { reviewStatus: 'pending', reviewDecision: null, reviewedBy: null, reviewedAt: null, reviewComment: null, reviewVersion: fa.reviewVersion + 1 }
            : { reviewStatus: to, reviewDecision: t.decision, reviewedBy: t.actor, reviewedAt: at, reviewComment: t.comment ?? null, reviewVersion: fa.reviewVersion + 1 },
        )
        .where(and(eq(failureAnalyses.id, analysisId), eq(failureAnalyses.reviewStatus, from), eq(failureAnalyses.reviewVersion, fa.reviewVersion)))
        .run();
      if (res.changes !== 1) throw conflict(`Analysis ${analysisId} was changed by someone else at the same time. Reload and try again.`);
      tx.insert(failureAnalysisReviews)
        .values({ analysisId, action: t.action, decision: t.decision, previousStatus: from, newStatus: to, comment: t.comment ?? null, actor: t.actor, actionType: t.actionType, batchId: t.batchId ?? null, createdAt: at })
        .run();
      return { fa, previousStatus: from, newStatus: to };
    });
  }

  /**
   * QA decision on one analysis. "confirm_defect" also creates a bug DRAFT (never published automatically);
   * "accept_fix" records that the proposed script correction will be applied. All three approve the analysis.
   */
  review(analysisId: number, decision: 'approve' | 'confirm_defect' | 'dismiss' | 'accept_fix', actor: string, comment?: string, expectedVersion?: number) {
    const action = decision === 'dismiss' ? 'dismiss' : 'approve';
    const stored = decision === 'approve' ? 'approved' : decision === 'dismiss' ? 'dismissed' : decision === 'confirm_defect' ? 'confirmed_defect' : 'fix_accepted';
    const { fa, previousStatus, newStatus } = this.transition(analysisId, { action, decision: stored, actor, comment, expectedVersion, actionType: 'individual' });
    let bugId: number | null = null;
    if (decision === 'confirm_defect') bugId = this.createBugDraft(fa, actor);
    this.ctx.audit.record(actor, `failure.${decision}`, 'failure_analysis', analysisId, { comment, bugId, previousStatus, newStatus, actionType: 'individual' });
    return { analysisId, reviewStatus: newStatus, reviewDecision: stored, bugId };
  }

  /** Back to Pending (QA leads; reason required). An approved analysis with a bug draft cannot be reopened. */
  reopen(analysisId: number, reason: string, actor: string) {
    const leads = this.ctx.config.history.qaLeads;
    if (!leads.some((u) => u.toLowerCase() === actor.toLowerCase())) throw forbidden(leads.length ? `Reopening a reviewed analysis requires a QA lead (QA_LEADS). "${actor}" is not one.` : 'Reopening is disabled: no QA leads are configured (QA_LEADS).');
    const fa = this.ctx.db.select().from(failureAnalyses).where(eq(failureAnalyses.id, analysisId)).get();
    if (!fa) throw notFound(`Failure analysis ${analysisId}`);
    if (fa.reviewStatus === 'pending') throw conflict(`Analysis ${analysisId} is already pending.`);
    const bug = this.ctx.db.select().from(bugs).where(eq(bugs.failureAnalysisId, analysisId)).all().find((b) => b.status !== 'rejected');
    if (bug) throw conflict(`Analysis ${analysisId} has bug ${bug.adoBugId ? `${bug.adoBugId} in Azure DevOps` : `draft #${bug.id}`}; reject the bug draft first.`);
    const r = this.transition(analysisId, { action: 'reopen', decision: null, actor, comment: reason, expectedVersion: fa.reviewVersion, actionType: 'individual' });
    this.ctx.audit.record(actor, 'failure.reopen', 'failure_analysis', analysisId, { reason, previousStatus: r.previousStatus, previousDecision: fa.reviewDecision, previousReviewer: fa.reviewedBy });
    return { analysisId, reviewStatus: 'pending', previousStatus: r.previousStatus };
  }

  /**
   * Bulk approve / dismiss. Only records that are Pending (and unchanged since the reviewer saw them) are updated; every
   * other record is reported as failed with the reason. A repeated request key returns the first outcome.
   */
  bulkReview(input: BulkReviewInput, actor: string) {
    const db = this.ctx.db;
    const prior = db.select().from(reviewBatches).where(eq(reviewBatches.requestKey, input.requestKey)).get();
    if (prior) return { batchId: prior.id, action: prior.action, requested: prior.requested, updated: prior.updated, failed: prior.failed, replayed: true };
    if (!input.ids && !input.filters) throw badRequest('Give the selected ids, or filters for "all in the filtered scope".');
    if (input.ids && input.filters) throw badRequest('Give either ids or filters, not both.');
    let targets: { id: number; version?: number }[];
    if (input.ids) {
      targets = [...new Map(input.ids.map((x) => [x.id, x])).values()];
    } else {
      targets = this.list({ ...input.filters, status: 'pending' }).map((x) => ({ id: x.id, version: x.reviewVersion }));
      if (input.expectedCount !== undefined && input.expectedCount !== targets.length) {
        throw conflict(`The filtered scope now has ${targets.length} pending analyses, not ${input.expectedCount}. Nothing was changed; confirm again.`, { pending: targets.length });
      }
    }
    if (!targets.length) throw badRequest('No pending analyses in the selection.');
    if (targets.length > 1000) throw badRequest('At most 1000 analyses per bulk action.');
    let batch;
    try {
      batch = db
        .insert(reviewBatches)
        .values({ requestKey: input.requestKey, action: input.action, scope: input.ids ? { ids: targets.map((t) => t.id) } : { filters: input.filters ?? {} }, actor, comment: input.comment ?? null, requested: targets.length, updated: [], failed: [] })
        .returning()
        .get();
    } catch {
      // The same request key arrived concurrently: answer with that batch.
      const p = db.select().from(reviewBatches).where(eq(reviewBatches.requestKey, input.requestKey)).get()!;
      return { batchId: p.id, action: p.action, requested: p.requested, updated: p.updated, failed: p.failed, replayed: true };
    }
    const updated: number[] = [];
    const failed: { id: number; reason: string }[] = [];
    for (const t of targets) {
      try {
        this.transition(t.id, { action: input.action, decision: input.action === 'approve' ? 'approved' : 'dismissed', actor, comment: input.comment, expectedVersion: t.version, actionType: 'bulk', batchId: batch.id });
        updated.push(t.id);
      } catch (err) {
        failed.push({ id: t.id, reason: err instanceof AppError ? err.message : String((err as Error).message ?? err) });
      }
    }
    db.update(reviewBatches).set({ updated, failed }).where(eq(reviewBatches.id, batch.id)).run();
    this.ctx.audit.record(actor, `failure.bulk_${input.action}`, 'review_batch', batch.id, { requested: targets.length, updated, failed, comment: input.comment, scope: input.ids ? 'selected' : 'filtered', filters: input.filters ?? null });
    return { batchId: batch.id, action: input.action, requested: targets.length, updated, failed, replayed: false };
  }

  private createBugDraft(fa: typeof failureAnalyses.$inferSelect, actor: string): number {
    const r = this.ctx.db.select().from(executionResults).where(eq(executionResults.id, fa.executionResultId)).get()!;
    const exec = this.ctx.db.select().from(executionRequests).where(eq(executionRequests.id, r.executionId)).get()!;
    const draft: BugDraft = (fa.bugDraft as BugDraft | null) ?? {
      title: `[US${exec.storyId ?? '?'}] ${r.title}`.slice(0, 250),
      reproSteps: ['Run the failing regression test; see the attached evidence'],
      expectedResult: 'As specified in the linked test case',
      actualResult: (r.errorMessage ?? fa.rootCause).slice(0, 2000),
      severity: '3 - Medium',
      priority: 2,
    };
    const dedupeKey = hashContent(exec.storyId, r.testCaseId, (r.errorMessage ?? '').replace(/\d+/g, '#').slice(0, 300));
    const dup = this.ctx.db.select().from(bugs).where(eq(bugs.dedupeKey, dedupeKey)).get();
    if (dup && dup.status !== 'rejected') return dup.id;
    return this.ctx.db
      .insert(bugs)
      .values({
        storyId: exec.storyId,
        testCaseId: r.testCaseId,
        executionResultId: r.id,
        failureAnalysisId: fa.id,
        title: draft.title,
        reproSteps: draft.reproSteps,
        expectedResult: draft.expectedResult,
        actualResult: draft.actualResult,
        severity: draft.severity,
        priority: draft.priority,
        dedupeKey,
        createdBy: actor,
      })
      .returning({ id: bugs.id })
      .get().id;
  }

  // ---------------------------------------------------------------- bugs from a result

  /**
   * A prefilled bug for a FAILED result (not saved): repro steps from the test case up to the failed step, expected
   * result of that step, actual result from the AI analysis and the test error, and the evidence files that can be
   * attached as proof. failedStep is the step the page identified (step markers, else the AI analysis); without it the
   * AI analysis's step number is used, and without that all steps are listed. If a bug already exists for this
   * failure (same result, or the same story/test/error), it is returned instead so it is edited, not duplicated.
   */
  bugProposal(resultId: number, failedStep?: number) {
    const r = this.ctx.db.select().from(executionResults).where(eq(executionResults.id, resultId)).get();
    if (!r) throw notFound(`Result ${resultId}`);
    if (r.status !== 'Failed') throw badRequest('Only a failed result can be reported as a defect.');
    const exec = this.ctx.db.select().from(executionRequests).where(eq(executionRequests.id, r.executionId)).get()!;
    const tc = r.testCaseId ? this.ctx.db.select().from(testCases).where(eq(testCases.id, r.testCaseId)).get() ?? null : null;
    const steps = tc ? this.ctx.db.select().from(schema.testSteps).where(eq(schema.testSteps.testCaseId, tc.id)).all().sort((a, b) => a.stepNo - b.stepNo) : [];
    const fa = this.ctx.db.select().from(failureAnalyses).where(eq(failureAnalyses.executionResultId, resultId)).orderBy(desc(failureAnalyses.id)).get() ?? null;
    const det = (fa?.details ?? {}) as { failedStep?: string; expectedBehaviour?: string; actualBehaviour?: string };
    const aiStep = Number(/^\s*(\d+)\s*[.):-]/.exec(det.failedStep ?? '')?.[1] ?? /\bstep\s*(\d+)\b/i.exec(det.failedStep ?? '')?.[1]);
    const n = failedStep && failedStep <= steps.length ? failedStep : aiStep >= 1 && aiStep <= steps.length ? aiStep : null;
    const firstLines = redact((r.errorMessage ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' ')).slice(0, 1200);
    // One simple action per line; preconditions first (prefixed), the failed step's last action marked.
    const reproSteps = steps.length ? reproStepsFor((tc?.preconditions as string[] | undefined) ?? [], steps, n) : ['Run the failing regression test; see the attached evidence'];
    const expectedResult = n ? steps[n - 1]!.expected : det.expectedBehaviour ?? (tc ? `As specified in test case AQA-${tc.id}` : 'As specified in the linked test case');
    const actualResult = [det.actualBehaviour ? redact(det.actualBehaviour) : null, firstLines ? `Test error: ${firstLines}` : null].filter(Boolean).join('\n\n').slice(0, 4000) || (fa?.rootCause ?? 'See the attached evidence');
    const appDefect = fa ? broadFailureClass(fa.category as FailureCategory) === 'Application defect' : false;
    const attemptNos = new Map(this.ctx.db.select({ id: executionAttempts.id, attemptNo: executionAttempts.attemptNo }).from(executionAttempts).where(eq(executionAttempts.executionResultId, resultId)).all().map((a) => [a.id, a.attemptNo]));
    const finalAttempt = Math.max(0, ...attemptNos.values());
    const evidence = this.ctx.db
      .select()
      .from(attachments)
      .where(eq(attachments.executionResultId, resultId))
      .all()
      .filter((a) => ['screenshot', 'video', 'trace'].includes(a.kind) && !a.deletedAt && this.ctx.evidence.exists(a.relPath))
      .map((a) => {
        const attemptNo = a.attemptId ? attemptNos.get(a.attemptId) ?? null : null;
        // Proof selected by default: the final attempt's screenshots and recordings (traces are large; opt in).
        return { id: a.id, kind: a.kind, name: a.name, file: path.posix.basename(a.relPath), size: a.size, attemptNo, selected: a.kind !== 'trace' && (attemptNo === null || attemptNo === finalAttempt) };
      })
      .sort((x, y) => (y.attemptNo ?? 0) - (x.attemptNo ?? 0) || x.kind.localeCompare(y.kind));
    const dedupeKey = hashContent(exec.storyId, r.testCaseId, (r.errorMessage ?? '').replace(/\d+/g, '#').slice(0, 300));
    const live = (b: typeof bugs.$inferSelect | undefined) => (b && b.status !== 'rejected' ? b : undefined);
    const existing = live(this.ctx.db.select().from(bugs).where(eq(bugs.executionResultId, resultId)).orderBy(desc(bugs.id)).all().find((b) => b.status !== 'rejected')) ?? live(this.ctx.db.select().from(bugs).where(eq(bugs.dedupeKey, dedupeKey)).get());
    const { orgUrl, project, writeEnabled } = this.ctx.config.azure;
    return {
      resultId,
      runId: runIdOf(exec.id),
      environment: exec.environment,
      storyId: exec.storyId,
      testCaseId: r.testCaseId,
      testCaseTitle: tc?.title ?? r.title,
      analysisId: fa?.id ?? null,
      analysisReviewStatus: fa?.reviewStatus ?? null,
      analysisDecision: fa?.reviewDecision ?? null,
      failedStep: n,
      failedStepSource: n === null ? null : failedStep && n === failedStep ? 'page' : 'ai',
      draft: { title: `[US${exec.storyId ?? '?'}] ${tc?.title ?? r.title}`.slice(0, 250), reproSteps, expectedResult, actualResult, severity: appDefect ? '2 - High' : '3 - Medium', priority: 2 },
      evidence,
      dedupeKey,
      existingBug: existing ? { ...toBugDto(existing), adoUrl: existing.adoBugId && orgUrl && project ? `${orgUrl}/${encodeURIComponent(project)}/_workitems/edit/${existing.adoBugId}` : null } : null,
      ado: { writeEnabled, orgUrl, project },
    };
  }

  /**
   * Saves the bug QA edited from a failed result as a DRAFT (or updates the existing draft for this failure).
   * Confirming the defect here also records "defect confirmed" on the result's AI analysis when it is still pending.
   * Nothing is sent to Azure DevOps: that needs approveBug and publishBug.
   */
  saveBugFromResult(resultId: number, input: { title: string; reproSteps: string[]; expectedResult: string; actualResult: string; severity: string; priority: number; comment?: string }, actor: string) {
    const p = this.bugProposal(resultId);
    const fields = { title: input.title, reproSteps: input.reproSteps, expectedResult: input.expectedResult, actualResult: redact(input.actualResult), severity: input.severity, priority: input.priority };
    let bugId: number;
    let created = false;
    if (p.existingBug) {
      if (p.existingBug.status === 'published') throw conflict(`This failure is already Azure DevOps bug ${p.existingBug.adoBugId}.`);
      bugId = p.existingBug.id;
      this.ctx.db.update(bugs).set({ ...fields, status: 'draft', approvedBy: null }).where(eq(bugs.id, bugId)).run();
      this.ctx.audit.record(actor, 'bug.edit', 'bug', bugId, { fromResult: resultId });
    } else {
      bugId = this.ctx.db
        .insert(bugs)
        .values({ storyId: p.storyId, testCaseId: p.testCaseId, executionResultId: resultId, failureAnalysisId: p.analysisId, ...fields, dedupeKey: p.dedupeKey, createdBy: actor })
        .returning({ id: bugs.id })
        .get().id;
      created = true;
      this.ctx.audit.record(actor, 'bug.create', 'bug', bugId, { fromResult: resultId, analysisId: p.analysisId, comment: input.comment });
    }
    let analysisConfirmed = false;
    if (p.analysisId && p.analysisReviewStatus === 'pending') {
      const fa = this.ctx.db.select().from(failureAnalyses).where(eq(failureAnalyses.id, p.analysisId)).get()!;
      const t = this.transition(p.analysisId, { action: 'approve', decision: 'confirmed_defect', actor, comment: input.comment ?? `Defect confirmed from the result page; bug draft #${bugId}.`, expectedVersion: fa.reviewVersion, actionType: 'individual' });
      this.ctx.audit.record(actor, 'failure.confirm_defect', 'failure_analysis', p.analysisId, { comment: input.comment, bugId, previousStatus: t.previousStatus, newStatus: t.newStatus, actionType: 'individual', source: 'result-page' });
      analysisConfirmed = true;
    }
    return { bug: toBugDto(this.getBug(bugId)), created, analysisConfirmed };
  }

  /**
   * A bug DRAFT described in words (e.g. through the AI QA Assistant) rather than from a failed result. Duplicates of an
   * existing platform draft with the same title are refused. Publishing still needs approveBug + publishBug.
   */
  createManualBug(input: { storyId: number | null; testCaseId: number | null; title: string; description?: string; preconditions?: string[]; reproSteps: string[]; expectedResult: string; actualResult: string; severity: string; priority: number }, actor: string) {
    const dedupeKey = hashContent('manual', input.storyId, input.title.trim().toLowerCase());
    const dup = this.ctx.db.select().from(bugs).where(eq(bugs.dedupeKey, dedupeKey)).all().find((b) => b.status !== 'rejected');
    if (dup) throw conflict(`Bug draft #${dup.id} with this title already exists (${dup.status}${dup.adoBugId ? `, Azure DevOps ${dup.adoBugId}` : ''}).`);
    const steps = [
      ...(input.description?.trim() ? [`Description: ${input.description.trim()}`] : []),
      ...(input.preconditions ?? []).map((p) => p.trim()).filter(Boolean).map((p) => `Precondition: ${p}`),
      ...input.reproSteps.map((s) => s.trim()).filter(Boolean),
    ];
    const id = this.ctx.db
      .insert(bugs)
      .values({ storyId: input.storyId, testCaseId: input.testCaseId, executionResultId: null, failureAnalysisId: null, title: input.title.trim(), reproSteps: steps, expectedResult: input.expectedResult, actualResult: redact(input.actualResult), severity: input.severity, priority: input.priority, dedupeKey, createdBy: actor })
      .returning({ id: bugs.id })
      .get().id;
    this.ctx.audit.record(actor, 'bug.create', 'bug', id, { manual: true, storyId: input.storyId, testCaseId: input.testCaseId });
    return toBugDto(this.getBug(id));
  }

  /** Similar bugs: platform drafts/reports and Azure DevOps bugs whose titles share the given words. */
  async similarBugs(text: string) {
    const words = [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter((w) => w.length >= 4))].slice(0, 12);
    const local = this.ctx.db.select().from(bugs).orderBy(desc(bugs.id)).all()
      .map((b) => ({ b, hits: words.filter((w) => b.title.toLowerCase().includes(w)).length }))
      .filter((x) => x.hits >= Math.min(2, words.length))
      .sort((x, y) => y.hits - x.hits)
      .slice(0, 10)
      .map(({ b }) => ({ id: b.id, title: b.title, status: b.status, adoBugId: b.adoBugId }));
    let azure: { id: number; title: string; state: string; createdDate: string | null }[] = [];
    let azureError: string | null = null;
    try {
      const ado = requireAdo(this.ctx);
      // the most distinctive words first: longer words carry more meaning
      const key = [...words].sort((x, y) => y.length - x.length).slice(0, 3);
      azure = await ado.searchBugs(key);
      if (!azure.length && key.length > 1) azure = await ado.searchBugs(key.slice(0, 2));
    } catch (err) {
      azureError = (err as Error).message;
    }
    return { words, local, azure, azureError };
  }

  // ---------------------------------------------------------------- bugs

  listBugs() {
    return this.ctx.db.select().from(bugs).orderBy(desc(bugs.id)).all().map(toBugDto);
  }

  getBug(id: number) {
    const b = this.ctx.db.select().from(bugs).where(eq(bugs.id, id)).get();
    if (!b) throw notFound(`Bug ${id}`);
    return b;
  }

  editBug(id: number, input: Partial<Omit<BugDraft, "severity"> & { severity: string }>, actor: string) {
    const b = this.getBug(id);
    if (b.status === 'published') throw conflict('This bug is published; edit it in Azure DevOps.');
    this.ctx.db.update(bugs).set({ ...input, status: 'draft' }).where(eq(bugs.id, id)).run();
    this.ctx.audit.record(actor, 'bug.edit', 'bug', id);
    return toBugDto(this.getBug(id));
  }

  rejectBug(id: number, actor: string, comment?: string) {
    const b = this.getBug(id);
    if (b.status === 'published') throw conflict('This bug is published; it cannot be rejected here (no automatic closure).');
    this.ctx.db.update(bugs).set({ status: 'rejected' }).where(eq(bugs.id, id)).run();
    this.ctx.audit.record(actor, 'bug.reject', 'bug', id, { comment });
    return toBugDto(this.getBug(id));
  }

  approveBug(id: number, actor: string) {
    const b = this.getBug(id);
    if (b.status !== 'draft') throw conflict(`Bug ${id} is ${b.status}.`);
    this.ctx.db.update(bugs).set({ status: 'approved', approvedBy: actor }).where(eq(bugs.id, id)).run();
    this.ctx.audit.record(actor, 'bug.approve', 'bug', id);
    return toBugDto(this.getBug(id));
  }

  /** The Severity / Priority values the Azure DevOps project accepts for bugs (falls back to the platform's list). */
  async bugFieldOptions() {
    try {
      const o = await requireAdo(this.ctx).bugFieldOptions();
      return { severity: o.severity.length ? o.severity : [...SEVERITIES], priority: o.priority.length ? o.priority : ['1', '2', '3', '4'], source: 'azure-devops' as const };
    } catch {
      return { severity: [...SEVERITIES], priority: ['1', '2', '3', '4'], source: 'platform-default' as const };
    }
  }

  /** Publishes an APPROVED bug to Azure DevOps with links to the story and test case and the evidence attached. */
  async publishBug(id: number, actor: string, attachmentIds?: number[]) {
    const ado = requireAdo(this.ctx);
    const b = this.getBug(id);
    if (b.status === 'published') throw conflict(`Bug ${id} is already Azure DevOps bug ${b.adoBugId}.`);
    if (b.status !== 'approved') throw badRequest('Approve the bug before publishing it.');
    const exec = b.executionResultId
      ? this.ctx.db.select({ env: executionRequests.environment }).from(executionResults).innerJoin(executionRequests, eq(executionRequests.id, executionResults.executionId)).where(eq(executionResults.id, b.executionResultId)).get()
      : null;
    const mapping = b.testCaseId ? this.ctx.db.select().from(testCaseMappings).where(eq(testCaseMappings.testCaseId, b.testCaseId)).get() : null;
    try {
      // Severity/priority must be values of this project's process ("3 - Medium" vs "3 - Moderate"): checked before
      // anything is uploaded, so a refused value leaves nothing behind in Azure DevOps.
      const allowed = await ado.bugFieldOptions();
      const severity = matchAllowed(b.severity, allowed.severity, 'Severity');
      if (allowed.priority.length && !allowed.priority.includes(String(b.priority))) throw badRequest(`Priority ${b.priority} is not used in this Azure DevOps project. Choose one of: ${allowed.priority.join(', ')}.`);
      const existing = await ado.findOpenBugByTitle(b.title);
      if (existing) {
        this.ctx.db.update(bugs).set({ status: 'published', adoBugId: existing, publishedAt: nowIso() }).where(eq(bugs.id, id)).run();
        this.ctx.audit.record(actor, 'bug.publish_reused', 'bug', id, { adoBugId: existing });
        return { adoBugId: existing, reused: true, attachments: 0 };
      }
      const attachmentUrls: { url: string; name: string }[] = [];
      if (this.ctx.config.azure.attachEvidence && b.executionResultId) {
        // Proof: the files QA picked (only this failure's screenshots, videos and traces), else its screenshots and videos.
        const own = this.ctx.db.select().from(attachments).where(eq(attachments.executionResultId, b.executionResultId)).all().filter((a) => ['screenshot', 'video', 'trace'].includes(a.kind));
        if (attachmentIds?.some((x) => !own.some((a) => a.id === x))) throw badRequest('Only evidence files of this failed result can be attached.');
        const atts = attachmentIds ? own.filter((a) => attachmentIds.includes(a.id)) : own.filter((a) => a.kind !== 'trace');
        for (const a of atts.slice(0, 10)) {
          if (a.deletedAt || !this.ctx.evidence.exists(a.relPath) || a.size > 60_000_000) continue;
          const url = await ado.uploadAttachment(path.basename(a.relPath), this.ctx.evidence.readBuffer(a.relPath));
          this.ctx.db.update(attachments).set({ adoAttachmentUrl: url }).where(eq(attachments.id, a.id)).run();
          attachmentUrls.push({ url, name: a.name });
        }
      }
      const adoBugId = await ado.createBug({
        title: b.title,
        reproSteps: b.reproSteps,
        expectedResult: b.expectedResult,
        actualResult: redact(b.actualResult),
        severity,
        priority: b.priority,
        environment: exec?.env ?? 'uat',
        storyId: b.storyId,
        testCaseAdoId: mapping?.adoTestCaseId ?? null,
        attachmentUrls,
      });
      this.ctx.db.update(bugs).set({ status: 'published', adoBugId, publishedAt: nowIso() }).where(eq(bugs.id, id)).run();
      if (severity !== b.severity) this.ctx.db.update(bugs).set({ severity }).where(eq(bugs.id, id)).run();
      this.ctx.audit.record(actor, 'bug.publish', 'bug', id, { adoBugId, severity, attachments: attachmentUrls.length, attachmentNames: attachmentUrls.map((a) => a.name), parentStoryId: b.storyId });
      return { adoBugId, reused: false, attachments: attachmentUrls.length };
    } catch (err) {
      if (err instanceof AzureDevOpsError) throw new AppError(err.message, err.code === 'WRITE_DISABLED' ? 403 : 502, `ADO_${err.code}`);
      throw err;
    }
  }
}

/** The project's value for a severity: exact match, else the value with the same leading number ("3 - Medium" -> "3 - Moderate"). */
export function matchAllowed(value: string, allowed: string[], field: string): string {
  if (!allowed.length) return value;
  const exact = allowed.find((a) => a.toLowerCase() === value.trim().toLowerCase());
  if (exact) return exact;
  const n = /^\s*(\d+)/.exec(value)?.[1];
  const byNumber = n ? allowed.find((a) => /^\s*(\d+)/.exec(a)?.[1] === n) : undefined;
  if (byNumber) return byNumber;
  throw badRequest(`${field} "${value}" is not used in this Azure DevOps project. Choose one of: ${allowed.join(', ')}.`);
}
