import { z } from 'zod';
import {
  AutomationFeasibility,
  AutomationStatus,
  CaseType,
  DuplicateStatus,
  ExecutionRequestState,
  ExecutionStatus,
  FailureCategory,
  ReviewStatus,
  ScriptStatus,
  BugStatus,
  Severity,
  TestStep,
  TestType,
} from './domain.js';

/**
 * Request/response contracts of the REST API (apps/server/src/routes). The UI uses these types; the server
 * validates every request body with the matching schema.
 */

export const StoryIdInput = z.object({
  storyId: z.string().trim().min(1).max(40),
});

export const TestCaseEditInput = z.object({
  title: z.string().trim().min(5).max(250).optional(),
  description: z.string().max(4000).optional(),
  preconditions: z.array(z.string().max(1000)).max(30).optional(),
  testData: z.array(z.string().max(1000)).max(30).optional(),
  steps: z.array(TestStep).min(1).max(60).optional(),
  priority: z.number().int().min(1).max(4).optional(),
  testType: TestType.optional(),
  module: z.string().max(120).optional(),
  caseType: CaseType.optional(),
  automationFeasibility: AutomationFeasibility.optional(),
});
export type TestCaseEditInput = z.infer<typeof TestCaseEditInput>;

export const ReviewActionInput = z.object({
  comment: z.string().max(2000).optional(),
});

export const BulkApproveInput = z.object({
  testCaseIds: z.array(z.number().int().positive()).min(1).max(500),
  comment: z.string().max(2000).optional(),
});

export const PublishTestCasesInput = z.object({
  testCaseIds: z.array(z.number().int().positive()).min(1).max(200),
  planId: z.number().int().positive().optional(),
  planName: z.string().max(200).optional(),
  confirm: z.literal(true),
});

export const GenerateScriptsInput = z.object({
  testCaseIds: z.array(z.number().int().positive()).min(1).max(50),
  /** Regenerate using the previous script and the evidence of its failed UAT runs. */
  useExecutionFeedback: z.boolean().default(false),
  /** Optional client-chosen key: progress can then be polled on GET /api/automation/generate/progress/:key. */
  progressKey: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional(),
});

export const ScriptDecisionInput = z.object({
  comment: z.string().max(2000).optional(),
  confirm: z.literal(true),
});

export const ExecutionCreateInput = z.object({
  storyId: z.number().int().positive().optional(),
  environment: z.string().trim().min(1).max(20),
  scope: z.enum(['story', 'regression']),
  testCaseIds: z.array(z.number().int().positive()).max(500).default([]),
  /** Broader regression: a Playwright --grep (e.g. "@smoke") over the existing pack. */
  grep: z.string().max(200).optional(),
  /** Show the browser while the tests run (the server machine needs a desktop session). */
  headed: z.boolean().default(false),
  /** Test run name; a descriptive default is used when omitted. */
  name: z.string().trim().max(200).optional(),
  /** Automated or Retest; when omitted, a run of test cases whose last valid result failed is typed Retest. */
  executionType: z.enum(['Automated', 'Retest']).optional(),
});
export type ExecutionCreateInput = z.infer<typeof ExecutionCreateInput>;

/**
 * Records a test run that the platform did not execute: manual testing or a CI/CD pipeline. Recording results is not
 * executing tests, so no environment allow-list applies; executedBy must name the tester or the pipeline/service
 * account.
 */
export const RunRecordInput = z.object({
  confirm: z.literal(true),
  name: z.string().trim().min(3).max(200),
  executionType: z.enum(['Manual', 'CI/CD']),
  executedBy: z.string().trim().min(2).max(120),
  environment: z.string().trim().min(1).max(20),
  storyId: z.number().int().positive().optional(),
  /** CI/CD: pipeline run id or URL. */
  externalRef: z.string().trim().max(500).optional(),
  startedAt: z.string().datetime().optional(),
  finishedAt: z.string().datetime().optional(),
  results: z
    .array(
      z.object({
        testCaseId: z.number().int().positive().optional(),
        /** Persistent automation test id (preferred identity for automated tests). */
        automationId: z.string().trim().max(200).optional(),
        title: z.string().trim().min(1).max(500),
        file: z.string().trim().max(500).optional(),
        status: ExecutionStatus,
        timedOut: z.boolean().default(false),
        durationMs: z.number().int().min(0).default(0),
        errorMessage: z.string().max(8000).optional(),
        startedAt: z.string().datetime().optional(),
      }),
    )
    .min(1)
    .max(2000),
});
export type RunRecordInput = z.infer<typeof RunRecordInput>;

/** Excluding a result from reporting, or restoring it: always with a reason, always audited. */
export const ExclusionInput = z.object({ confirm: z.literal(true), reason: z.string().trim().min(10, 'Give a reason of at least 10 characters.').max(2000) });

export const TestMergeInput = z.object({ confirm: z.literal(true), intoId: z.number().int().positive(), reason: z.string().trim().min(10).max(2000) });

export const ExecutionApproveInput = z.object({ confirm: z.literal(true), comment: z.string().max(2000).optional() });

/** Approving or cancelling several requested executions at once; each is still checked and audited on its own. */
export const ExecutionBulkInput = z.object({
  confirm: z.literal(true),
  action: z.enum(['approve', 'cancel']),
  ids: z.array(z.number().int().positive()).min(1).max(200),
  comment: z.string().max(2000).optional(),
});
export type ExecutionBulkInput = z.infer<typeof ExecutionBulkInput>;

/**
 * QA review of an AI failure analysis. approve / confirm_defect (approve + bug draft) / accept_fix (approve; the script
 * fix will be applied) set the status to Approved; dismiss sets Dismissed. Only Pending analyses can be reviewed.
 * expectedVersion (the reviewVersion the reviewer saw) refuses a decision made on stale data.
 */
export const FailureReviewInput = z.object({
  decision: z.enum(['approve', 'confirm_defect', 'dismiss', 'accept_fix']),
  comment: z.string().max(2000).optional(),
  expectedVersion: z.number().int().min(0).optional(),
});

export const ANALYSIS_REVIEW_STATUSES = ['pending', 'approved', 'dismissed'] as const;
export const ANALYSIS_PRIORITIES = ['Critical', 'High', 'Medium', 'Low'] as const;

/** Filters of the AI Analysis review queue (all optional, combinable). */
export const AnalysisFilters = z.object({
  status: z.enum(['pending', 'approved', 'dismissed', 'all']).default('pending'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  storyId: z.coerce.number().int().positive().optional(),
  testCaseId: z.coerce.number().int().positive().optional(),
  /** Test run: 55 or RUN-000055. */
  runId: z.string().max(20).optional(),
  /** Detailed category or broad QA classification. */
  category: z.string().max(60).optional(),
  priority: z.enum(ANALYSIS_PRIORITIES).optional(),
  reviewedBy: z.string().max(120).optional(),
  q: z.string().max(200).optional(),
  /** Reviewed views: most recently reviewed (default) or original analysis date. */
  sort: z.enum(['reviewedAt', 'createdAt']).optional(),
});
export type AnalysisFilters = z.infer<typeof AnalysisFilters>;

/**
 * Bulk review. ids: the selected records, each with the version the reviewer saw. Without ids: every Pending record in
 * the filtered scope (expectedCount = the number shown in the confirmation; a different current count is refused).
 * requestKey makes the request idempotent: a repeated submission returns the first outcome and changes nothing.
 */
export const BulkReviewInput = z.object({
  confirm: z.literal(true),
  requestKey: z.string().min(8).max(100),
  action: z.enum(['approve', 'dismiss']),
  comment: z.string().max(2000).optional(),
  ids: z.array(z.object({ id: z.number().int().positive(), version: z.number().int().min(0) })).min(1).max(1000).optional(),
  filters: AnalysisFilters.omit({ status: true, sort: true }).optional(),
  expectedCount: z.number().int().min(0).optional(),
});
export type BulkReviewInput = z.infer<typeof BulkReviewInput>;

/** Reopening a reviewed analysis (back to Pending): QA leads, reason required. */
export const ReopenInput = z.object({ confirm: z.literal(true), reason: z.string().trim().min(10).max(2000) });

/**
 * A bug severity as the Azure DevOps process names it ("2 - Major" in some processes, "2 - High" in others).
 * The allowed list comes from the project (GET /api/azure/bug-fields); publishing maps by the leading number.
 */
export const BugSeverityValue = z.string().trim().max(60).regex(/^\d\s*-\s*\S/, 'Severity looks like "2 - Major"');

export const BugEditInput = z.object({
  title: z.string().min(5).max(250).optional(),
  reproSteps: z.array(z.string().max(2000)).max(50).optional(),
  expectedResult: z.string().max(4000).optional(),
  actualResult: z.string().max(4000).optional(),
  severity: BugSeverityValue.optional(),
  priority: z.number().int().min(1).max(4).optional(),
});

/** A bug drafted from a failed result (Execution Centre › result › Confirm defect & draft bug), as QA edited it. */
export const BugFromResultInput = z.object({
  title: z.string().trim().min(5).max(250),
  reproSteps: z.array(z.string().trim().min(1).max(2000)).min(1).max(50),
  expectedResult: z.string().trim().min(1).max(4000),
  actualResult: z.string().trim().min(1).max(4000),
  severity: BugSeverityValue,
  priority: z.number().int().min(1).max(4),
  /** How QA verified the defect (stored on the analysis review and in the audit log). */
  comment: z.string().max(2000).optional(),
});

/** Publishing an approved bug: explicit confirmation, and optionally which evidence files to attach. */
export const BugPublishInput = z.object({
  confirm: z.literal(true),
  attachmentIds: z.array(z.number().int().positive()).max(20).optional(),
});

// ---------------- AI QA Assistant ----------------
export const ConversationInput = z.object({ title: z.string().trim().min(1).max(120).optional() });
export const AssistantMessageInput = z.object({ text: z.string().trim().min(1).max(8000) });
/** Confirms a proposed assistant action; input replaces the proposed input when QA edited it (validated again). */
export const ActionConfirmInput = z.object({ confirm: z.literal(true), input: z.unknown().optional() });
export const ActionRejectInput = z.object({ reason: z.string().max(2000).optional() });

// ---------------- Response DTOs ----------------

export interface TestCaseDto {
  id: number;
  storyId: number;
  adoTestCaseId: number | null;
  title: string;
  description: string;
  preconditions: string[];
  testData: string[];
  steps: { action: string; expected: string }[];
  priority: number;
  testType: z.infer<typeof TestType>;
  module: string;
  caseType: z.infer<typeof CaseType>;
  automationFeasibility: z.infer<typeof AutomationFeasibility>;
  feasibilityReason: string;
  automationStatus: z.infer<typeof AutomationStatus>;
  reviewStatus: z.infer<typeof ReviewStatus>;
  coversCriteria: string[];
  duplicateStatus: z.infer<typeof DuplicateStatus>;
  duplicateOf: string | null;
  duplicateReason: string | null;
  similarity: number | null;
  lastExecutionStatus: z.infer<typeof ExecutionStatus> | null;
  origin: 'generated' | 'manual' | 'assistant';
  createdAt: string;
  updatedAt: string;
}

export interface ScriptDto {
  id: number;
  storyId: number;
  fileName: string;
  stagedPath: string;
  targetPath: string;
  status: z.infer<typeof ScriptStatus>;
  testCaseIds: number[];
  code: string;
  validation: ScriptValidationReport | null;
  provider: string;
  isMock: boolean;
  createdAt: string;
  promotedAt: string | null;
  approvedBy: string | null;
  /** Set when a newer version replaced this one (it is then stored as 'rejected'); null if rejected by a reviewer. */
  supersededBy: number | null;
}

export interface ScriptValidationIssue {
  level: 'error' | 'warning';
  rule: string;
  message: string;
  line?: number;
}
export interface ScriptValidationReport {
  ok: boolean;
  checkedAt: string;
  issues: ScriptValidationIssue[];
  listedTests: string[] | null;
  listNote: string | null;
}

export interface ExecutionDto {
  id: number;
  storyId: number | null;
  environment: string;
  scope: 'story' | 'regression';
  state: z.infer<typeof ExecutionRequestState>;
  testCaseIds: number[];
  specFiles: string[];
  grep: string | null;
  headed: boolean;
  requestedBy: string;
  approvedBy: string | null;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  summary: { total: number; passed: number; failed: number; skipped: number; blocked: number; notRun: number; timedOut?: number; durationMs: number } | null;
  logTail: string;
  /** Test run fields. */
  runId: string;
  name: string | null;
  executionType: string;
  /** Who/what actually ran the tests: the platform runner identity, the tester, or the CI pipeline/service account. */
  executedBy: string | null;
  source: string;
  externalRef: string | null;
  adoPlanId: number | null;
  adoSuiteId: number | null;
}

export interface ExecutionResultDto {
  id: number;
  executionId: number;
  testCaseId: number | null;
  title: string;
  file: string | null;
  status: z.infer<typeof ExecutionStatus>;
  durationMs: number;
  errorMessage: string | null;
  attachments: { id: number; kind: string; name: string; size: number }[];
  analysis: FailureAnalysisDto | null;
}

export interface FailureAnalysisDto {
  id: number;
  executionResultId: number;
  category: z.infer<typeof FailureCategory>;
  confidence: number;
  rootCause: string;
  evidence: string[];
  recommendedAction: string;
  proposedScriptFix: { file: string; description: string; suggestedCode: string } | null;
  source: string;
  isMock: boolean;
  reviewStatus: 'pending' | 'approved' | 'dismissed';
  /** approved | confirmed_defect | fix_accepted | dismissed (null while pending). */
  reviewDecision: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewComment: string | null;
  reviewVersion: number;
  bugId: number | null;
  createdAt: string;
}

export interface BugDto {
  id: number;
  storyId: number | null;
  testCaseId: number | null;
  executionResultId: number | null;
  failureAnalysisId: number | null;
  title: string;
  reproSteps: string[];
  expectedResult: string;
  actualResult: string;
  severity: string;
  priority: number;
  status: z.infer<typeof BugStatus>;
  adoBugId: number | null;
  createdAt: string;
}

export interface IntegrationStatus {
  name: string;
  configured: boolean;
  ok: boolean | null;
  mode: string;
  detail: string;
  missing: string[];
}
