import { z } from 'zod';
import { AutomationFeasibility, CaseType, TestCaseEditInput, TestStep, TestType, runIdOf, type GeneratedTestCase } from '@aqa/shared';
import type { AppContext } from '../context.js';
import type { Services } from '../app.js';
import { BugSeverityValue } from '@aqa/shared';
import { badRequest, forbidden, notFound } from '../services/errors.js';

/**
 * The AI QA Assistant's tool registry: the ONLY things the chat can do. Each tool calls an existing service, so the
 * assistant has exactly the platform's own checks and approval gates. There is no shell, file, SQL or code-execution
 * tool, and none can be added from a conversation.
 *
 * - read tools run as soon as the assistant asks for them (they change nothing QA reviews);
 * - write tools never run from the model: the assistant can only PROPOSE them, QA reviews (and may edit) the input in
 *   the chat, and the server runs them on that explicit confirmation, as the confirming user.
 */

export interface Refs {
  storyIds?: number[];
  testCaseIds?: number[];
  executionIds?: number[];
  adoWorkItemIds?: number[];
}

export interface ToolResult {
  /** One line for the chat and the conversation context, e.g. "AQA-52 created as a draft". */
  summary: string;
  /** Structured result shown in the result card (and, clipped, given back to the model). */
  data: unknown;
  refs?: Refs;
}

export interface ToolContext {
  ctx: AppContext;
  services: Services;
  actor: string;
}

export interface AssistantTool<I = any> {
  name: string;
  kind: 'read' | 'write';
  /** What it does, for the model and for QA. */
  description: string;
  /** Example input (JSON), for the model. */
  example: Record<string, unknown>;
  input: z.ZodType<I>;
  /** Write tools: the sentence QA confirms, e.g. "Create test case 'X' on US26559 as a draft". */
  confirmText?: (input: I) => string;
  run(input: I, t: ToolContext): Promise<ToolResult>;
}

// ------------------------------------------------------------------ helpers

const id = z.coerce.number().int().positive();
/** "RUN-000073", "73" or 73. */
const runRef = z.union([z.number(), z.string()]).transform((v, c) => {
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/^run-?/i, ''));
  if (!Number.isInteger(n) || n <= 0) {
    c.addIssue({ code: 'custom', message: 'Use a test run id such as RUN-000073' });
    return z.NEVER;
  }
  return n;
});
/** "US26559", "AB#26559", "26559" or 26559. */
const storyRef = z.union([z.number(), z.string()]).transform((v, c) => {
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/^(us|ab#|#)/i, ''));
  if (!Number.isInteger(n) || n <= 0) {
    c.addIssue({ code: 'custom', message: 'Use a user story id such as US26559' });
    return z.NEVER;
  }
  return n;
});
/** "AQA-30", "30" or 30. */
const caseRef = z.union([z.number(), z.string()]).transform((v, c) => {
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/^aqa-?/i, ''));
  if (!Number.isInteger(n) || n <= 0) {
    c.addIssue({ code: 'custom', message: 'Use a test case id such as AQA-30' });
    return z.NEVER;
  }
  return n;
});

const first = (s: string | null | undefined, n: number) => (s ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join(' ').slice(0, n);
const adoUrl = (ctx: AppContext, wi: number) => (ctx.config.azure.orgUrl && ctx.config.azure.project ? `${ctx.config.azure.orgUrl}/${encodeURIComponent(ctx.config.azure.project)}/_workitems/edit/${wi}` : null);

function requireNamedActor(actor: string) {
  if (!actor || /^(anonymous|system)$/i.test(actor)) throw forbidden('Enter your name in the reviewer box (top right) before confirming actions: every change is recorded under it.');
}

function testCaseSummary(tc: { id: number; title: string; reviewStatus: string; automationStatus: string; testType: string; priority: number; adoTestCaseId: number | null; lastExecutionStatus?: string | null }) {
  return { id: `AQA-${tc.id}`, title: tc.title, reviewStatus: tc.reviewStatus, automationStatus: tc.automationStatus, testType: tc.testType, priority: tc.priority, azureTestCase: tc.adoTestCaseId, lastResult: tc.lastExecutionStatus ?? null };
}

/** A test case proposed in chat; defaults fill what the model leaves out. */
const ProposedTestCase = z.object({
  title: z.string().trim().min(5).max(250),
  description: z.string().max(4000).default(''),
  preconditions: z.array(z.string().max(1000)).max(30).default([]),
  testData: z.array(z.string().max(1000)).max(30).default([]),
  steps: z.array(TestStep).min(1).max(60),
  priority: z.coerce.number().int().min(1).max(4).default(2),
  testType: TestType.catch('Positive' as never),
  module: z.string().max(120).default(''),
  caseType: CaseType.catch('All' as never),
  automationFeasibility: AutomationFeasibility.catch('Medium' as never),
  feasibilityReason: z.string().max(1000).default(''),
  coversCriteria: z.array(z.string().max(40)).max(30).default([]),
});
type ProposedTestCase = z.infer<typeof ProposedTestCase>;
const asGenerated = (p: ProposedTestCase): GeneratedTestCase => ({ ...p, overlapsExisting: [] }) as GeneratedTestCase;

// ------------------------------------------------------------------ read tools

const readTools: AssistantTool[] = [
  {
    name: 'get_user_story',
    kind: 'read',
    description: 'A user story with its description, acceptance criteria, latest impact analysis summary and its test cases (ids, titles, review and automation status). Retrieves the story from Azure DevOps (read-only) if the platform does not have it yet.',
    example: { storyId: 'US26559' },
    input: z.object({ storyId: storyRef }),
    async run({ storyId }, t) {
      let story;
      try {
        story = t.services.stories.getStory(storyId);
      } catch {
        await t.services.stories.retrieve(String(storyId), t.actor);
        story = t.services.stories.getStory(storyId);
      }
      const s = story.story;
      const analysis = t.services.stories.latestAnalysis(storyId) as any;
      const cases = t.services.cases.list({ storyId, limit: 200 });
      return {
        summary: `US${storyId} "${s.title}": ${cases.length} test case(s)`,
        data: {
          id: `US${storyId}`,
          title: s.title,
          state: s.state,
          description: first(s.description, 3000),
          acceptanceCriteria: first(s.acceptanceCriteria, 4000),
          analysis: analysis ? { version: analysis.version, impactedModules: (analysis.analysis?.impactedModules ?? []).map((m: any) => m.module), risk: analysis.analysis?.riskLevel ?? null, coverageGaps: analysis.analysis?.coverageGaps ?? [] } : null,
          testCases: cases.map(testCaseSummary),
          azureTestCases: story.existing.map((e: any) => ({ id: e.id, title: e.title })),
        },
        refs: { storyIds: [storyId], testCaseIds: cases.map((c) => c.id) },
      };
    },
  },
  {
    name: 'search_test_cases',
    kind: 'read',
    description: 'Test cases filtered by user story, review status (draft/approved/rejected), automation status, or words in the title/module.',
    example: { storyId: 'US26559', search: 'delete', reviewStatus: 'approved' },
    input: z.object({ storyId: storyRef.optional(), search: z.string().max(200).optional(), reviewStatus: z.enum(['draft', 'approved', 'rejected']).optional(), automationStatus: z.string().max(40).optional() }),
    async run(i, t) {
      const rows = t.services.cases.list({ ...i, limit: 100 });
      return { summary: `${rows.length} test case(s) found`, data: rows.map(testCaseSummary), refs: { testCaseIds: rows.map((r) => r.id) } };
    },
  },
  {
    name: 'get_test_case',
    kind: 'read',
    description: 'One test case in full (preconditions, steps, expected results, statuses, duplicate assessment) and its latest execution results.',
    example: { testCaseId: 'AQA-30' },
    input: z.object({ testCaseId: caseRef }),
    async run({ testCaseId }, t) {
      const tc = t.services.cases.get(testCaseId);
      const runs = t.services.results.list({ testCaseId, limit: 10 } as any) as any[];
      return {
        summary: `AQA-${testCaseId} "${tc.title}" (${tc.reviewStatus}, ${tc.automationStatus})`,
        data: {
          ...testCaseSummary(tc),
          storyId: `US${tc.storyId}`,
          description: tc.description,
          preconditions: tc.preconditions,
          steps: tc.steps.map((s, n) => ({ step: n + 1, action: s.action, expected: s.expected })),
          module: tc.module,
          caseType: tc.caseType,
          duplicate: { status: tc.duplicateStatus, of: tc.duplicateOf, reason: tc.duplicateReason },
          recentResults: runs.map((r) => ({ resultId: r.id, run: runIdOf(r.executionId), status: r.status, at: r.startedAt, category: r.category ?? null })),
        },
        refs: { storyIds: [tc.storyId], testCaseIds: [testCaseId], executionIds: runs.map((r) => r.executionId) },
      };
    },
  },
  {
    name: 'check_test_case_coverage',
    kind: 'read',
    description: "Checks whether a scenario is already covered: compares a proposed test case (title and steps) with the story's existing test cases and the automated regression specs, and returns duplicate / similar / new with the closest match.",
    example: { storyId: 'US26559', title: 'Unauthorised user cannot delete a document', steps: [{ action: 'Sign in as a read-only user and open a case > Docs', expected: 'No delete action is shown' }] },
    input: z.object({ storyId: storyRef, title: z.string().min(3).max(250), steps: z.array(TestStep).max(40).default([]) }),
    async run({ storyId, title, steps }, t) {
      const g = asGenerated(ProposedTestCase.parse({ title, steps: steps.length ? steps : [{ action: title, expected: '' }] }));
      const d = t.services.stories.checkDuplicate(storyId, g);
      return { summary: `"${title}": ${d.status}${d.matchedRef ? ` (closest: ${d.matchedRef}, ${Math.round((d.score ?? 0) * 100)}%)` : ''}`, data: d, refs: { storyIds: [storyId] } };
    },
  },
  {
    name: 'coverage_report',
    kind: 'read',
    description: "A story's regression coverage: acceptance criteria versus test cases, coverage gaps from the impact analysis, automation coverage and the latest execution summary.",
    example: { storyId: 'US26559' },
    input: z.object({ storyId: storyRef }),
    async run({ storyId }, t) {
      const r = t.services.reports.storyReport(storyId) as any;
      return { summary: `Coverage report for US${storyId}`, data: r, refs: { storyIds: [storyId] } };
    },
  },
  {
    name: 'list_test_runs',
    kind: 'read',
    description: 'Recent test runs (RUN-…), optionally for one user story, with state, tests and who requested them.',
    example: { storyId: 'US26559', limit: 10 },
    input: z.object({ storyId: storyRef.optional(), limit: z.coerce.number().int().min(1).max(50).default(15) }),
    async run({ storyId, limit }, t) {
      const rows = t.services.executions.list(storyId).slice(0, limit);
      return {
        summary: `${rows.length} test run(s)`,
        data: rows.map((e) => ({ run: e.runId, state: e.state, storyId: e.storyId ? `US${e.storyId}` : null, tests: e.testCaseIds.map((x) => `AQA-${x}`), type: e.executionType, requestedBy: e.requestedBy, startedAt: e.startedAt, finishedAt: e.finishedAt })),
        refs: { executionIds: rows.map((e) => e.id) },
      };
    },
  },
  {
    name: 'get_test_run',
    kind: 'read',
    description: 'One test run with every result (test case, status, error) and its run-level diagnosis.',
    example: { run: 'RUN-000073' },
    input: z.object({ run: runRef }),
    async run({ run }, t) {
      const e = t.services.executions.get(run);
      const results = e.results.map((r: any) => ({ resultId: r.id, testCase: r.testCaseId ? `AQA-${r.testCaseId}` : null, title: r.title, status: r.status, error: first(r.errorMessage, 400) || null, category: r.category ?? null }));
      const counts = results.reduce<Record<string, number>>((m, r) => ({ ...m, [r.status]: (m[r.status] ?? 0) + 1 }), {});
      return {
        summary: `${e.runId}: ${e.state}, ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'no results'}`,
        data: { run: e.runId, state: e.state, environment: e.environment, storyId: e.storyId ? `US${e.storyId}` : null, type: e.executionType, startedAt: e.startedAt, finishedAt: e.finishedAt, error: first(e.error, 800) || null, counts, results },
        refs: { executionIds: [run], storyIds: e.storyId ? [e.storyId] : [], testCaseIds: results.map((r: any) => Number(String(r.testCase ?? '').replace('AQA-', ''))).filter(Boolean) },
      };
    },
  },
  {
    name: 'get_execution_result',
    kind: 'read',
    description: 'Investigates one test execution: the failure message and stack trace, each attempt, the evidence available (screenshots, recordings, Playwright trace, logs) and the AI failure analysis already made (classification, root cause, failed step, expected vs actual, recommended action). Give resultId, or run + testCaseId.',
    example: { run: 'RUN-000131', testCaseId: 'AQA-41' },
    input: z.object({ resultId: id.optional(), run: runRef.optional(), testCaseId: caseRef.optional() }).refine((v) => v.resultId || (v.run && v.testCaseId) || v.testCaseId, 'Give resultId, or run and testCaseId, or testCaseId for its latest result'),
    async run(i, t) {
      let resultId = i.resultId;
      if (!resultId) {
        const rows = t.services.results.list({ testCaseId: i.testCaseId, executionId: i.run, limit: 1 } as any) as any[];
        if (!rows.length) throw notFound(`No result for AQA-${i.testCaseId}${i.run ? ` in ${runIdOf(i.run)}` : ''}`);
        resultId = rows[0].id as number;
      }
      const d = t.services.results.detail(resultId) as any;
      const s = d.summary;
      const a = d.analysis;
      const evidence = (d.attempts ?? []).flatMap((at: any) => (at.attachments ?? []).filter((x: any) => x.available).map((x: any) => ({ attempt: at.attemptNo, kind: x.kind, name: x.name, file: x.file, url: `/api/attachments/${x.id}` })));
      return {
        summary: `${d.record?.runId ?? runIdOf(s.executionId)} AQA-${s.testCaseId}: ${s.status}${a ? `, AI: ${a.category} (${Math.round(a.confidence * 100)}%)` : ''}`,
        data: {
          resultId,
          run: d.record?.runId ?? runIdOf(s.executionId),
          testCase: s.testCaseId ? `AQA-${s.testCaseId}` : null,
          title: s.testCaseTitle ?? s.title,
          storyId: s.storyId ? `US${s.storyId}` : null,
          status: s.status,
          environment: s.environment,
          attempts: (d.attempts ?? []).map((at: any) => ({ attempt: at.attemptNo, status: at.status, error: first(at.errorMessage, 1500) || null, location: at.errorLocation, stack: first(at.errorStack, 1200) || null })),
          testCaseSteps: d.testCase?.steps?.map((st: any, n: number) => ({ step: n + 1, action: st.action, expected: st.expected })) ?? [],
          evidence,
          aiAnalysis: a
            ? { analysisId: a.id, classification: a.broadClass, category: a.category, confidence: a.confidence, inconclusive: Boolean(a.details?.inconclusive), rootCause: a.rootCause, failedStep: a.details?.failedStep ?? null, expected: a.details?.expectedBehaviour ?? null, actual: a.details?.actualBehaviour ?? null, recommendedAction: a.recommendedAction, reviewStatus: a.reviewStatus, reviewDecision: a.reviewDecision, hasProposedScriptFix: Boolean(a.proposedScriptFix) }
            : null,
          otherExecutions: (d.record?.timeline ?? []).slice(-8).map((h: any) => ({ run: h.runId, status: h.status, at: h.startedAt })),
        },
        refs: { executionIds: [s.executionId], testCaseIds: s.testCaseId ? [s.testCaseId] : [], storyIds: s.storyId ? [s.storyId] : [] },
      };
    },
  },
  {
    name: 'list_failure_analyses',
    kind: 'read',
    description: 'AI failure analyses, filtered by story, test case, run, review status (pending/approved/dismissed/all) or classification. Use it to find common causes across a run.',
    example: { runId: 'RUN-000073', status: 'all' },
    input: z.object({ storyId: storyRef.optional(), testCaseId: caseRef.optional(), runId: z.union([z.string(), z.number()]).transform(String).optional(), status: z.enum(['pending', 'approved', 'dismissed', 'all']).default('all'), category: z.string().max(60).optional() }),
    async run(i, t) {
      const rows = t.services.failures.list(i as any) as any[];
      return {
        summary: `${rows.length} analysis(es)`,
        data: rows.slice(0, 60).map((f) => ({ analysisId: f.id, run: f.runId, testCase: f.result?.testCaseId ? `AQA-${f.result.testCaseId}` : null, classification: f.broadClass, category: f.category, confidence: f.confidence, rootCause: first(f.rootCause, 300), reviewStatus: f.reviewStatus, reviewDecision: f.reviewDecision, hasProposedScriptFix: Boolean(f.proposedScriptFix) })),
        refs: { testCaseIds: rows.map((f) => f.result?.testCaseId).filter(Boolean) },
      };
    },
  },
  {
    name: 'list_automation_scripts',
    kind: 'read',
    description: 'Generated Playwright scripts (current versions and history) with validation and promotion status, plus accepted script fixes and where they stand.',
    example: { storyId: 'US26559' },
    input: z.object({ storyId: storyRef.optional() }),
    async run({ storyId }, t) {
      const scripts = t.services.automation.list(storyId).map((s) => ({ scriptId: s.id, storyId: `US${s.storyId}`, file: s.targetPath, status: s.status, replacedBy: s.supersededBy, testCases: s.testCaseIds.map((x) => `AQA-${x}`), validation: s.validation ? { ok: s.validation.ok, issues: s.validation.issues.map((x) => `${x.level}: ${x.message}`) } : null, createdAt: s.createdAt, promotedAt: s.promotedAt }));
      const fixes = t.services.automation.acceptedFixStatus(storyId).map((f) => ({ analysisId: f.analysisId, testCase: `AQA-${f.testCaseId}`, stage: f.stage, description: f.description, targetScriptId: f.targetScriptId }));
      return { summary: `${scripts.filter((s) => !s.replacedBy).length} current script(s), ${fixes.length} accepted fix(es)`, data: { scripts, acceptedFixes: fixes }, refs: storyId ? { storyIds: [storyId] } : undefined };
    },
  },
  {
    name: 'get_script_excerpt',
    kind: 'read',
    description: "The code of a generated script: the test for one test case if testCaseId is given, otherwise the script's shared helpers (start of the file).",
    example: { scriptId: 10, testCaseId: 'AQA-41' },
    input: z.object({ scriptId: id, testCaseId: caseRef.optional() }),
    async run({ scriptId, testCaseId }, t) {
      const s = t.services.automation.get(scriptId);
      let code = s.code;
      if (testCaseId) {
        const at = code.indexOf(`[AQA-${testCaseId}]`);
        if (at < 0) throw notFound(`Script #${scriptId} has no test for AQA-${testCaseId}`);
        const start = code.lastIndexOf('test(', at);
        const next = code.indexOf("\n    test('[AQA-", at + 10);
        code = code.slice(Math.max(0, start), next > 0 ? next : undefined);
      }
      return { summary: `Script #${scriptId}${testCaseId ? `, test AQA-${testCaseId}` : ''} (${s.status})`, data: { scriptId, file: s.targetPath, status: s.status, code: code.slice(0, 9000), truncated: code.length > 9000 } };
    },
  },
  {
    name: 'search_bugs',
    kind: 'read',
    description: 'Looks for existing bugs similar to a description: bug drafts and reported bugs in the platform, and bugs in Azure DevOps (read-only search on title words). Always run it before drafting a new bug.',
    example: { text: 'Move document to a different case succeeds for a deleted document' },
    input: z.object({ text: z.string().min(5).max(500) }),
    async run({ text }, t) {
      const r = await t.services.failures.similarBugs(text);
      return {
        summary: `${r.local.length} platform bug(s), ${r.azure.length} Azure DevOps bug(s) similar${r.azureError ? ' (Azure DevOps search failed)' : ''}`,
        data: { ...r, azure: r.azure.map((b) => ({ ...b, url: adoUrl(t.ctx, b.id) })) },
        refs: { adoWorkItemIds: r.azure.map((b) => b.id) },
      };
    },
  },
  {
    name: 'list_bugs',
    kind: 'read',
    description: 'Bug drafts and reported bugs in the platform (status draft/approved/published/rejected, Azure DevOps id), optionally for one story.',
    example: { storyId: 'US26559' },
    input: z.object({ storyId: storyRef.optional() }),
    async run({ storyId }, t) {
      const rows = t.services.failures.listBugs().filter((b) => !storyId || b.storyId === storyId);
      return { summary: `${rows.length} bug(s)`, data: rows.map((b) => ({ bugId: b.id, title: b.title, status: b.status, severity: b.severity, azureBug: b.adoBugId, url: b.adoBugId ? adoUrl(t.ctx, b.adoBugId) : null, testCase: b.testCaseId ? `AQA-${b.testCaseId}` : null, resultId: b.executionResultId })), refs: { adoWorkItemIds: rows.map((b) => b.adoBugId).filter((x): x is number => Boolean(x)) } };
    },
  },
];

// ------------------------------------------------------------------ write tools (proposed, then confirmed by QA)

const writeTools: AssistantTool[] = [
  {
    name: 'create_test_case',
    kind: 'write',
    description: 'Creates ONE test case on a user story as a DRAFT (it still needs approval in Test Case Management). Run check_test_case_coverage first. Steps: one action each, with its expected result.',
    example: { storyId: 'US26559', testCase: { title: 'User without document rights cannot move a document', description: '…', preconditions: ['User has read-only access'], steps: [{ action: 'Open a case > Docs', expected: 'Case Documents are listed' }, { action: 'Open the actions menu of a document', expected: 'Move to Different Case is not shown' }], priority: 2, testType: 'Negative', module: 'Documents', caseType: 'All', automationFeasibility: 'High', coversCriteria: ['AC3'] } },
    input: z.object({ storyId: storyRef, testCase: ProposedTestCase }),
    confirmText: (i) => `Create test case "${i.testCase.title}" on US${i.storyId} as a draft (${i.testCase.steps.length} steps).`,
    async run({ storyId, testCase }, t) {
      const r = t.services.stories.createTestCase(storyId, asGenerated(testCase), t.actor, 'assistant');
      const tc = t.services.cases.get(r.id);
      return {
        summary: `AQA-${r.id} "${tc.title}" created as a draft${r.duplicate.status !== 'new' ? ` (${r.duplicate.status} of ${r.duplicate.matchedRef})` : ''}`,
        data: { testCaseId: r.id, ref: `AQA-${r.id}`, title: tc.title, storyId: `US${storyId}`, created: true, reviewStatus: tc.reviewStatus, approvalRequired: true, azureDevOps: 'not published', duplicate: r.duplicate, link: `/test-cases?storyId=${storyId}` },
        refs: { storyIds: [storyId], testCaseIds: [r.id] },
      };
    },
  },
  {
    name: 'edit_test_case',
    kind: 'write',
    description: 'Edits a test case (title, description, preconditions, steps, priority, type, module, case type, feasibility). An approved case goes back to draft and needs approval again.',
    example: { testCaseId: 'AQA-52', changes: { title: 'New title', steps: [{ action: '…', expected: '…' }] } },
    input: z.object({ testCaseId: caseRef, changes: TestCaseEditInput }),
    confirmText: (i) => `Edit AQA-${i.testCaseId}: ${Object.keys(i.changes).join(', ')}.`,
    async run({ testCaseId, changes }, t) {
      const tc = t.services.cases.edit(testCaseId, changes, t.actor);
      return { summary: `AQA-${testCaseId} updated (${tc.reviewStatus})`, data: { ref: `AQA-${testCaseId}`, title: tc.title, reviewStatus: tc.reviewStatus, changed: Object.keys(changes) }, refs: { testCaseIds: [testCaseId], storyIds: [tc.storyId] } };
    },
  },
  {
    name: 'approve_test_case',
    kind: 'write',
    description: 'QA approval of a draft test case (records the confirming user as the approver). Only after QA has reviewed it.',
    example: { testCaseId: 'AQA-52', comment: 'Reviewed in chat' },
    input: z.object({ testCaseId: caseRef, comment: z.string().max(2000).optional() }),
    confirmText: (i) => `Approve test case AQA-${i.testCaseId} as yourself.`,
    async run({ testCaseId, comment }, t) {
      const tc = t.services.cases.approve(testCaseId, t.actor, comment);
      return { summary: `AQA-${testCaseId} approved by ${t.actor}`, data: { ref: `AQA-${testCaseId}`, title: tc.title, reviewStatus: tc.reviewStatus, approvedBy: t.actor }, refs: { testCaseIds: [testCaseId], storyIds: [tc.storyId] } };
    },
  },
  {
    name: 'publish_test_cases',
    kind: 'write',
    description: 'Publishes APPROVED test cases to Azure DevOps Test Plans (creates/updates the Azure test cases in a plan and the story suite).',
    example: { testCaseIds: ['AQA-52'], planName: 'US 26559 - Move document' },
    input: z.object({ testCaseIds: z.array(caseRef).min(1).max(50), planId: id.optional(), planName: z.string().max(200).optional() }),
    confirmText: (i) => `Publish ${i.testCaseIds.map((x: number) => `AQA-${x}`).join(', ')} to Azure DevOps${i.planName ? ` (plan "${i.planName}")` : i.planId ? ` (plan ${i.planId})` : ''}.`,
    async run(i, t) {
      const r = (await t.services.cases.publish(i, t.actor)) as any;
      const ids: number[] = (r.published ?? r.results ?? []).map((x: any) => x.adoTestCaseId).filter(Boolean);
      return { summary: `Published ${i.testCaseIds.length} test case(s) to Azure DevOps`, data: r, refs: { testCaseIds: i.testCaseIds, adoWorkItemIds: ids } };
    },
  },
  {
    name: 'generate_automation',
    kind: 'write',
    description: "Generates a Playwright script for APPROVED test cases of one story with the existing script generator, into the platform's staging area, and validates it. useExecutionFeedback=true regenerates from the last failed UAT runs and applies the accepted script fixes. Nothing reaches the regression pack until promote_script.",
    example: { testCaseIds: ['AQA-52'], useExecutionFeedback: false },
    input: z.object({ testCaseIds: z.array(caseRef).min(1).max(50), useExecutionFeedback: z.boolean().default(false) }),
    confirmText: (i) => `Generate a staged Playwright script for ${i.testCaseIds.map((x: number) => `AQA-${x}`).join(', ')}${i.useExecutionFeedback ? ' using UAT feedback and accepted fixes' : ''}. It is validated and staged only.`,
    async run(i, t) {
      const r = (await t.services.automation.generate(i.testCaseIds, t.actor, { useExecutionFeedback: i.useExecutionFeedback })) as any;
      return {
        summary: `Script #${r.id} (${r.status}) staged for ${r.testCaseIds.length} test case(s)`,
        data: { scriptId: r.id, version: `#${r.id}`, file: r.targetPath, stagedAt: r.stagedPath, testCases: r.testCaseIds.map((x: number) => `AQA-${x}`), status: r.status, validation: r.validation, appliedFixes: r.appliedFixes ?? [], provider: r.provider, isMock: r.isMock, approvalRequired: true, link: `/automation?script=${r.id}` },
        refs: { testCaseIds: r.testCaseIds, storyIds: [r.storyId] },
      };
    },
  },
  {
    name: 'promote_script',
    kind: 'write',
    description: 'Copies a VALIDATED staged script version into the regression pack (replaces the previous version of that file). Only after QA reviewed the code.',
    example: { scriptId: 11 },
    input: z.object({ scriptId: id, comment: z.string().max(2000).optional() }),
    confirmText: (i) => `Promote script #${i.scriptId} into the regression pack (this changes the regression repository).`,
    async run({ scriptId, comment }, t) {
      const r = (await t.services.automation.promote(scriptId, t.actor, comment)) as any;
      return { summary: `Script #${scriptId} promoted`, data: { scriptId, status: r.status, file: r.targetPath, listNote: r.validation?.listNote ?? null, promotedBy: t.actor }, refs: { testCaseIds: r.testCaseIds, storyIds: [r.storyId] } };
    },
  },
  {
    name: 'accept_script_fix',
    kind: 'write',
    description: "Accepts the script fix an AI failure analysis proposes (the analysis must be pending). It is applied at the story script's next generate_automation with useExecutionFeedback=true.",
    example: { analysisId: 94, comment: 'Agreed: wrong locator' },
    input: z.object({ analysisId: id, comment: z.string().max(2000).optional() }),
    confirmText: (i) => `Accept the proposed script fix of AI analysis #${i.analysisId}.`,
    async run({ analysisId, comment }, t) {
      const r = t.services.failures.review(analysisId, 'accept_fix', t.actor, comment);
      return { summary: `Script fix of analysis #${analysisId} accepted`, data: { ...r, next: 'Regenerate the script with UAT feedback (generate_automation with useExecutionFeedback=true), review and promote it, then rerun.' } };
    },
  },
  {
    name: 'draft_bug_from_result',
    kind: 'write',
    description: 'Drafts a bug from a FAILED execution result: steps from the test case up to the failed step, expected and actual results, evidence. Marks the pending AI analysis "defect confirmed". Not sent to Azure DevOps (report_bug does that).',
    example: { resultId: 236, severity: '2 - Major', priority: 2, comment: 'Reproduced by hand in UAT' },
    input: z.object({ resultId: id, title: z.string().min(5).max(250).optional(), severity: BugSeverityValue.optional(), priority: z.coerce.number().int().min(1).max(4).optional(), comment: z.string().max(2000).optional() }),
    confirmText: (i) => `Draft a bug from result #${i.resultId} and confirm it as a defect.`,
    async run(i, t) {
      const p = t.services.failures.bugProposal(i.resultId);
      const r = t.services.failures.saveBugFromResult(i.resultId, { ...p.draft, title: i.title ?? p.draft.title, severity: i.severity ?? p.draft.severity, priority: i.priority ?? p.draft.priority, comment: i.comment }, t.actor);
      return {
        summary: `Bug draft #${r.bug.id} ${r.created ? 'created' : 'updated'} (not reported)`,
        data: { bugId: r.bug.id, title: r.bug.title, status: r.bug.status, reproSteps: r.bug.reproSteps, expectedResult: r.bug.expectedResult, actualResult: r.bug.actualResult, severity: r.bug.severity, priority: r.bug.priority, analysisConfirmed: r.analysisConfirmed, azureDevOps: 'not reported', link: `/results/${i.resultId}` },
        refs: { storyIds: p.storyId ? [p.storyId] : [], testCaseIds: p.testCaseId ? [p.testCaseId] : [], executionIds: [] },
      };
    },
  },
  {
    name: 'draft_bug',
    kind: 'write',
    description: 'Drafts a bug QA describes in chat (not from a test result). Run search_bugs first to avoid duplicates. Steps: one simple action each. Not sent to Azure DevOps (report_bug does that).',
    example: { storyId: 'US26559', testCaseId: 'AQA-41', title: 'Moving a deleted document shows a success message', description: '…', preconditions: ['Two sessions with the same user'], reproSteps: ['Session A: Open the case', 'Session B: Delete the document', 'Session A: Click Confirm Move'], expectedResult: 'An error explains the move failed', actualResult: 'Success toast "Document moved to …"', severity: '2 - Major', priority: 2 },
    input: z.object({
      storyId: storyRef.optional(),
      testCaseId: caseRef.optional(),
      title: z.string().trim().min(5).max(250),
      description: z.string().max(4000).optional(),
      preconditions: z.array(z.string().max(1000)).max(20).default([]),
      reproSteps: z.array(z.string().trim().min(1).max(2000)).min(1).max(50),
      expectedResult: z.string().trim().min(1).max(4000),
      actualResult: z.string().trim().min(1).max(4000),
      severity: BugSeverityValue.default('3 - Moderate'),
      priority: z.coerce.number().int().min(1).max(4).default(2),
    }),
    confirmText: (i) => `Save bug draft "${i.title}"${i.storyId ? ` on US${i.storyId}` : ''} (not reported to Azure DevOps).`,
    async run(i, t) {
      const b = t.services.failures.createManualBug({ ...i, storyId: i.storyId ?? null, testCaseId: i.testCaseId ?? null }, t.actor);
      return { summary: `Bug draft #${b.id} saved (not reported)`, data: { bugId: b.id, title: b.title, status: b.status, severity: b.severity, priority: b.priority, azureDevOps: 'not reported' }, refs: { storyIds: i.storyId ? [i.storyId] : [], testCaseIds: i.testCaseId ? [i.testCaseId] : [] } };
    },
  },
  {
    name: 'report_bug',
    kind: 'write',
    description: "Approves a bug draft as the confirming user and creates the Bug in Azure DevOps (child of its user story, Tested By its Azure test case, with evidence of its failed result attached). Reuses an open Azure bug with the same title instead of duplicating.",
    example: { bugId: 3 },
    input: z.object({ bugId: id, attachmentIds: z.array(id).max(20).optional() }),
    confirmText: (i) => `Approve bug draft #${i.bugId} and create it in Azure DevOps.`,
    async run({ bugId, attachmentIds }, t) {
      const b = t.services.failures.getBug(bugId);
      if (b.status === 'draft') t.services.failures.approveBug(bugId, t.actor);
      const r = await t.services.failures.publishBug(bugId, t.actor, attachmentIds);
      return {
        summary: `Azure DevOps bug ${r.adoBugId} ${r.reused ? 'already existed (linked)' : 'created'}`,
        data: { bugId, azureBug: r.adoBugId, title: b.title, url: adoUrl(t.ctx, r.adoBugId), status: 'published', reused: r.reused, attachments: r.attachments, parentStory: b.storyId ? `US${b.storyId}` : null },
        refs: { adoWorkItemIds: [r.adoBugId], storyIds: b.storyId ? [b.storyId] : [], testCaseIds: b.testCaseId ? [b.testCaseId] : [] },
      };
    },
  },
  {
    name: 'run_tests',
    kind: 'write',
    description: 'Requests AND approves a UAT run of automated test cases of one story (one run; Retest when they failed last). Only the configured test environment is used; production is never allowed.',
    example: { storyId: 'US26559', testCaseIds: ['AQA-41'], headed: false },
    input: z.object({ storyId: storyRef, testCaseIds: z.array(caseRef).min(1).max(100), headed: z.boolean().default(false) }),
    confirmText: (i) => `Run ${i.testCaseIds.map((x: number) => `AQA-${x}`).join(', ')} (US${i.storyId}) on UAT${i.headed ? ' with the browser visible' : ''}, approved by you.`,
    async run(i, t) {
      const env = t.ctx.config.regression.allowedEnvs.find((e) => e.toLowerCase() === 'uat');
      if (!env) throw badRequest('UAT is not an allowed test environment in this installation (REGRESSION_ALLOWED_ENVS).');
      const e = t.services.executions.create({ storyId: i.storyId, environment: env, scope: 'story', testCaseIds: i.testCaseIds, headed: i.headed, name: `AI QA Assistant: ${i.testCaseIds.map((x: number) => `AQA-${x}`).join(', ')}` } as any, t.actor);
      const a = t.services.executions.approve(e.id, t.actor, 'Approved in the AI QA Assistant');
      return { summary: `${a.runId} approved and ${a.state}`, data: { run: a.runId, state: a.state, environment: env, testCases: i.testCaseIds.map((x: number) => `AQA-${x}`), link: `/executions/${a.id}` }, refs: { executionIds: [a.id], storyIds: [i.storyId], testCaseIds: i.testCaseIds } };
    },
  },
];

export const ASSISTANT_TOOLS: AssistantTool[] = [...readTools, ...writeTools];
const byName = new Map(ASSISTANT_TOOLS.map((t) => [t.name, t]));

export function getTool(name: string): AssistantTool {
  const t = byName.get(name);
  if (!t) throw badRequest(`Unknown assistant tool "${name}".`);
  return t;
}

/** Validates a tool input; errors are phrased for the model (and QA) to correct. */
export function parseToolInput(tool: AssistantTool, raw: unknown): any {
  const r = tool.input.safeParse(raw);
  if (!r.success) throw badRequest(`Invalid input for ${tool.name}: ${r.error.issues.map((x) => `${x.path.join('.') || 'input'}: ${x.message}`).join('; ')}`);
  return r.data;
}

export async function runTool(tool: AssistantTool, input: unknown, t: ToolContext): Promise<ToolResult> {
  if (tool.kind === 'write') requireNamedActor(t.actor);
  return tool.run(input, t);
}
