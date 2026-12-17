import { z } from 'zod';

// ---------------------------------------------------------------------------------------------
// Enumerations shared by the server, the AI agents and the UI.
// ---------------------------------------------------------------------------------------------

export const TEST_TYPES = [
  'Positive',
  'Negative',
  'Boundary',
  'Validation',
  'Permission',
  'Integration',
  'UI',
  'Data Integrity',
  'Cross-Module Regression',
  'Cross-Case-Type',
] as const;
export const TestType = z.enum(TEST_TYPES);
export type TestType = z.infer<typeof TestType>;

/** Case types known to the AeliusCase regression pack (config/caseTypeProfiles.js) plus "All". */
export const CASE_TYPES = ['WCAB', 'Personal Injury', 'Civil', 'Employment Law', 'All', 'Not Applicable'] as const;
export const CaseType = z.enum(CASE_TYPES);
export type CaseType = z.infer<typeof CaseType>;

export const AUTOMATION_FEASIBILITY = ['High', 'Medium', 'Low', 'Not Feasible'] as const;
export const AutomationFeasibility = z.enum(AUTOMATION_FEASIBILITY);
export type AutomationFeasibility = z.infer<typeof AutomationFeasibility>;

export const AUTOMATION_STATUSES = ['Not Automated', 'Planned', 'Script Generated', 'Script Validated', 'Automated'] as const;
export const AutomationStatus = z.enum(AUTOMATION_STATUSES);
export type AutomationStatus = z.infer<typeof AutomationStatus>;

export const REVIEW_STATUSES = ['draft', 'approved', 'rejected'] as const;
export const ReviewStatus = z.enum(REVIEW_STATUSES);
export type ReviewStatus = z.infer<typeof ReviewStatus>;

export const DUPLICATE_STATUSES = ['new', 'similar', 'duplicate'] as const;
export const DuplicateStatus = z.enum(DUPLICATE_STATUSES);
export type DuplicateStatus = z.infer<typeof DuplicateStatus>;

export const EXECUTION_STATUSES = ['Passed', 'Failed', 'Skipped', 'Blocked', 'Not Run'] as const;
export const ExecutionStatus = z.enum(EXECUTION_STATUSES);
export type ExecutionStatus = z.infer<typeof ExecutionStatus>;

/**
 * Reporting outcome of one execution: the stored status plus the time-out flag. 'Timed Out' is stored as status
 * 'Failed' with timed_out = 1 (so failure analysis, bugs and Azure DevOps outcomes keep working) and is reported
 * separately.
 */
export const REPORT_OUTCOMES = ['Passed', 'Failed', 'Timed Out', 'Skipped', 'Blocked', 'Not Run'] as const;
export type ReportOutcome = (typeof REPORT_OUTCOMES)[number];
/** Outcomes that count as a valid Pass/Fail result (the "last valid execution"). Skipped, Blocked and Not Run do not. */
export const VALID_OUTCOMES: readonly ReportOutcome[] = ['Passed', 'Failed', 'Timed Out'];

export function reportOutcome(status: string, timedOut: boolean | null | undefined): ReportOutcome {
  if (status === 'Failed') return timedOut ? 'Timed Out' : 'Failed';
  return (REPORT_OUTCOMES as readonly string[]).includes(status) ? (status as ReportOutcome) : 'Not Run';
}

/** How a test run was produced. Platform runs are Automated or Retest; Manual and CI/CD runs are recorded via the API. */
export const EXECUTION_TYPES = ['Manual', 'Automated', 'CI/CD', 'Retest'] as const;
export const ExecutionType = z.enum(EXECUTION_TYPES);
export type ExecutionType = z.infer<typeof ExecutionType>;

/** Displayed Run ID of a test run (the execution_requests row). */
export const runIdOf = (id: number) => `RUN-${String(id).padStart(6, '0')}`;

export const EXECUTION_REQUEST_STATES = ['pending_approval', 'queued', 'running', 'completed', 'failed', 'cancelled', 'blocked'] as const;
export const ExecutionRequestState = z.enum(EXECUTION_REQUEST_STATES);
export type ExecutionRequestState = z.infer<typeof ExecutionRequestState>;

export const FAILURE_CATEGORIES = [
  'Application Defect',
  'Automation Script Failure',
  'Locator Failure',
  'Environment Failure',
  'Authentication Failure',
  'Test Data Failure',
  'Timeout',
  'Unknown Failure',
] as const;
export const FailureCategory = z.enum(FAILURE_CATEGORIES);
export type FailureCategory = z.infer<typeof FailureCategory>;

export const SCRIPT_STATUSES = ['staged', 'validated', 'validation_failed', 'promoted', 'rejected'] as const;
export const ScriptStatus = z.enum(SCRIPT_STATUSES);
export type ScriptStatus = z.infer<typeof ScriptStatus>;

export const BUG_STATUSES = ['draft', 'approved', 'published', 'rejected'] as const;
export const BugStatus = z.enum(BUG_STATUSES);
export type BugStatus = z.infer<typeof BugStatus>;

export const SEVERITIES = ['1 - Critical', '2 - High', '3 - Medium', '4 - Low'] as const;
export const Severity = z.enum(SEVERITIES);
export type Severity = z.infer<typeof Severity>;

// ---------------------------------------------------------------------------------------------
// Azure DevOps data as the platform sees it (normalised from the REST payloads).
// ---------------------------------------------------------------------------------------------

export const WorkItemRef = z.object({
  id: z.number().int(),
  title: z.string().optional(),
  type: z.string().optional(),
  state: z.string().optional(),
  url: z.string().optional(),
  relation: z.string(),
});
export type WorkItemRef = z.infer<typeof WorkItemRef>;

export const UserStory = z.object({
  id: z.number().int(),
  type: z.string(),
  title: z.string(),
  description: z.string(),
  acceptanceCriteria: z.string(),
  assignedTo: z.string().nullable(),
  state: z.string().nullable(),
  priority: z.number().nullable(),
  tags: z.array(z.string()),
  areaPath: z.string().nullable(),
  iterationPath: z.string().nullable(),
  url: z.string().nullable(),
  parent: WorkItemRef.nullable(),
  children: z.array(WorkItemRef),
  related: z.array(WorkItemRef),
  bugs: z.array(WorkItemRef),
  testCases: z.array(WorkItemRef),
});
export type UserStory = z.infer<typeof UserStory>;

export const TestStep = z.object({
  action: z.string().min(1),
  expected: z.string(),
});
export type TestStep = z.infer<typeof TestStep>;

export const ExistingTestCase = z.object({
  id: z.number().int(),
  title: z.string(),
  state: z.string().nullable(),
  steps: z.array(TestStep),
  automationStatus: z.string().nullable(),
  automatedTestName: z.string().nullable(),
  areaPath: z.string().nullable(),
  /** How the case was found: linked to the story, or found by search. */
  source: z.enum(['linked', 'search', 'suite']),
});
export type ExistingTestCase = z.infer<typeof ExistingTestCase>;

// ---------------------------------------------------------------------------------------------
// AGENT 1: User Story Analyzer output.
// ---------------------------------------------------------------------------------------------

export const ImpactAnalysis = z.object({
  summary: z.string().describe('Plain-language summary of what the story changes. No invented requirements.'),
  functionalRequirements: z.array(
    z.object({
      key: z.string().describe('FR1, FR2, ...'),
      text: z.string(),
      source: z.enum(['description', 'acceptance_criteria', 'related_item', 'inferred']),
    }),
  ),
  acceptanceCriteria: z.array(
    z.object({
      key: z.string().describe('AC1, AC2, ... in the order they appear in the story'),
      text: z.string(),
      testable: z.boolean(),
    }),
  ),
  impactedModules: z.array(
    z.object({
      module: z.string(),
      reason: z.string(),
      impact: z.enum(['direct', 'indirect']),
    }),
  ),
  impactedCaseTypes: z.array(z.object({ caseType: CaseType, reason: z.string() })),
  impactedExistingFunctionality: z.array(z.string()),
  regressionScope: z.array(z.object({ area: z.string(), rationale: z.string(), priority: z.number().int().min(1).max(4) })),
  existingCoverage: z.array(
    z.object({
      reference: z.string().describe('Azure DevOps test case id (e.g. "TC 1234") or automated spec (file › title)'),
      kind: z.enum(['azure_test_case', 'automated_spec']),
      coversCriteria: z.array(z.string()),
      note: z.string(),
    }),
  ),
  coverageGaps: z.array(z.object({ criteria: z.array(z.string()), gap: z.string() })),
  risks: z.array(z.object({ risk: z.string(), severity: z.enum(['High', 'Medium', 'Low']) })),
  ambiguities: z.array(z.object({ question: z.string(), relatesTo: z.string() })),
  assumptions: z.array(z.string()),
});
export type ImpactAnalysis = z.infer<typeof ImpactAnalysis>;

// ---------------------------------------------------------------------------------------------
// AGENT 2: Regression test case generator output.
// ---------------------------------------------------------------------------------------------

export const GeneratedTestCase = z.object({
  title: z.string().min(5),
  description: z.string(),
  preconditions: z.array(z.string()),
  testData: z.array(z.string()),
  steps: z.array(TestStep).min(1),
  priority: z.number().int().min(1).max(4),
  testType: TestType,
  module: z.string(),
  caseType: CaseType,
  automationFeasibility: AutomationFeasibility,
  feasibilityReason: z.string(),
  coversCriteria: z.array(z.string()).describe('Acceptance criteria keys (AC1, ...) this case verifies'),
  overlapsExisting: z
    .array(z.string())
    .describe('Existing references (Azure test case ids or automated specs) that partially cover the same intent'),
});
export type GeneratedTestCase = z.infer<typeof GeneratedTestCase>;

export const TestCaseGenerationResult = z.object({
  testCases: z.array(GeneratedTestCase),
  reusedExisting: z.array(
    z.object({ reference: z.string(), coversCriteria: z.array(z.string()), reason: z.string() }),
  ),
  notGenerated: z.array(z.object({ criteria: z.string(), reason: z.string() })),
});
export type TestCaseGenerationResult = z.infer<typeof TestCaseGenerationResult>;

// ---------------------------------------------------------------------------------------------
// AGENT 4: Playwright script generator output.
// ---------------------------------------------------------------------------------------------

export const GeneratedScript = z.object({
  fileName: z.string().describe('kebab or camelCase file name ending in .spec.js'),
  code: z.string(),
  reusedModules: z.array(z.string()).describe('Repository modules required by the script (relative to repo root)'),
  assumptions: z.array(z.string()),
  manualSteps: z.array(z.string()).describe('Steps that could not be automated with existing page objects'),
});
export type GeneratedScript = z.infer<typeof GeneratedScript>;

// ---------------------------------------------------------------------------------------------
// AGENT 6: Failure analyzer output.
// ---------------------------------------------------------------------------------------------

export const BugDraft = z.object({
  title: z.string(),
  reproSteps: z.array(z.string()),
  expectedResult: z.string(),
  actualResult: z.string(),
  severity: Severity,
  priority: z.number().int().min(1).max(4),
});
export type BugDraft = z.infer<typeof BugDraft>;

export const FailureAnalysisResult = z.object({
  whatHappened: z.string().describe('Plain account of what the test did and where it stopped, from the evidence'),
  failedStep: z.string().nullable().describe('The test step (from the test case or the timeline) at which it failed; null if not determinable'),
  expectedBehaviour: z.string().describe('What the test case expected at that point'),
  actualBehaviour: z.string().describe('What actually happened, as shown by the evidence'),
  inconclusive: z.boolean().describe('true when the evidence is not sufficient to determine the root cause'),
  investigationSteps: z.array(z.string()).describe('What QA should investigate next, most useful first'),
  category: FailureCategory,
  confidence: z.number().min(0).max(1),
  rootCause: z.string(),
  evidence: z.array(z.string()).describe('Facts taken from the error, log, trace or screenshot. Never invented.'),
  recommendedAction: z.string(),
  proposedScriptFix: z
    .object({ file: z.string(), description: z.string(), suggestedCode: z.string() })
    .nullable(),
  bugDraft: BugDraft.nullable(),
});
export type FailureAnalysisResult = z.infer<typeof FailureAnalysisResult>;

/** The four-way classification QA reports use, derived from the detailed category. */
export const BROAD_FAILURE_CLASSES = ['Application defect', 'Automation defect', 'Environment issue', 'Test data issue', 'Inconclusive'] as const;
export type BroadFailureClass = (typeof BROAD_FAILURE_CLASSES)[number];
export function broadFailureClass(category: FailureCategory, inconclusive = false): BroadFailureClass {
  if (inconclusive || category === 'Unknown Failure' || category === 'Timeout') return 'Inconclusive';
  if (category === 'Application Defect') return 'Application defect';
  if (category === 'Automation Script Failure' || category === 'Locator Failure') return 'Automation defect';
  if (category === 'Environment Failure' || category === 'Authentication Failure') return 'Environment issue';
  return 'Test data issue';
}
