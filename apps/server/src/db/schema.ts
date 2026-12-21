import { sqliteTable, text, integer, real, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

/**
 * Database schema (SQLite via better-sqlite3). Portability notes for PostgreSQL:
 * - JSON columns are TEXT holding JSON (mode: 'json'); in PostgreSQL use jsonb with the same names.
 * - Timestamps are ISO-8601 TEXT in UTC; in PostgreSQL use timestamptz.
 * - Every query goes through drizzle-orm, so only this file and db/client.ts change (drizzle-orm/pg-core).
 * Records are never hard-deleted where history matters: test cases are soft-deleted (deleted_at) and every
 * analysis, generation, approval and execution is kept.
 */

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;
const createdAt = () => text('created_at').notNull().default(now);
const updatedAt = () => text('updated_at').notNull().default(now);

export const userStories = sqliteTable('user_stories', {
  id: integer('id').primaryKey(), // Azure DevOps work item id
  type: text('type').notNull().default('User Story'),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  acceptanceCriteria: text('acceptance_criteria').notNull().default(''),
  assignedTo: text('assigned_to'),
  state: text('state'),
  priority: integer('priority'),
  tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
  areaPath: text('area_path'),
  iterationPath: text('iteration_path'),
  url: text('url'),
  relations: text('relations', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default(sql`'{}'`),
  existingTestCases: text('existing_test_cases', { mode: 'json' }).$type<unknown[]>().notNull().default(sql`'[]'`),
  source: text('source').notNull().default('azure'),
  fetchedAt: text('fetched_at').notNull().default(now),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const requirements = sqliteTable(
  'requirements',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    storyId: integer('story_id').notNull().references(() => userStories.id),
    analysisId: integer('analysis_id').notNull(),
    key: text('key').notNull(), // AC1 / FR1
    kind: text('kind').notNull(), // acceptance_criterion | functional_requirement
    text: text('text').notNull(),
    source: text('source'),
    createdAt: createdAt(),
  },
  (t) => [index('requirements_story_idx').on(t.storyId, t.analysisId)],
);

export const impactAnalyses = sqliteTable(
  'impact_analyses',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    storyId: integer('story_id').notNull().references(() => userStories.id),
    version: integer('version').notNull(),
    analysis: text('analysis', { mode: 'json' }).$type<unknown>().notNull(),
    provider: text('provider').notNull(),
    model: text('model'),
    isMock: integer('is_mock', { mode: 'boolean' }).notNull().default(false),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('impact_story_version_idx').on(t.storyId, t.version)],
);

export const testCases = sqliteTable(
  'test_cases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    storyId: integer('story_id').notNull().references(() => userStories.id),
    analysisId: integer('analysis_id'),
    generationBatch: text('generation_batch'),
    origin: text('origin').notNull().default('generated'),
    adoTestCaseId: integer('ado_test_case_id'),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    preconditions: text('preconditions', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    testData: text('test_data', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    priority: integer('priority').notNull().default(2),
    testType: text('test_type').notNull(),
    module: text('module').notNull().default(''),
    caseType: text('case_type').notNull().default('All'),
    automationFeasibility: text('automation_feasibility').notNull().default('Medium'),
    feasibilityReason: text('feasibility_reason').notNull().default(''),
    automationStatus: text('automation_status').notNull().default('Not Automated'),
    reviewStatus: text('review_status').notNull().default('draft'),
    coversCriteria: text('covers_criteria', { mode: 'json' }).$type<string[]>().notNull().default(sql`'[]'`),
    duplicateStatus: text('duplicate_status').notNull().default('new'),
    duplicateOf: text('duplicate_of'),
    duplicateReason: text('duplicate_reason'),
    similarity: real('similarity'),
    lastExecutionStatus: text('last_execution_status'),
    contentHash: text('content_hash').notNull(),
    deletedAt: text('deleted_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('test_cases_story_idx').on(t.storyId), index('test_cases_ado_idx').on(t.adoTestCaseId)],
);

export const testSteps = sqliteTable(
  'test_steps',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    testCaseId: integer('test_case_id').notNull().references(() => testCases.id),
    stepNo: integer('step_no').notNull(),
    action: text('action').notNull(),
    expected: text('expected').notNull().default(''),
  },
  (t) => [index('test_steps_case_idx').on(t.testCaseId)],
);

export const testCaseApprovals = sqliteTable(
  'test_case_approvals',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    testCaseId: integer('test_case_id').notNull().references(() => testCases.id),
    action: text('action').notNull(), // approve | reject | edit | delete | reopen
    actor: text('actor').notNull(),
    comment: text('comment'),
    snapshot: text('snapshot', { mode: 'json' }).$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [index('approvals_case_idx').on(t.testCaseId)],
);

/** Traceability registry: User Story -> Plan -> Suite -> Test Case -> Script / Playwright test. */
export const testCaseMappings = sqliteTable(
  'test_case_mappings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    testCaseId: integer('test_case_id').notNull().references(() => testCases.id),
    storyId: integer('story_id').notNull(),
    adoTestCaseId: integer('ado_test_case_id'),
    adoPlanId: integer('ado_plan_id'),
    adoSuiteId: integer('ado_suite_id'),
    scriptId: integer('script_id'),
    scriptPath: text('script_path'),
    playwrightTestId: text('playwright_test_id'),
    automatedTestGuid: text('automated_test_guid'),
    automationAssociatedAt: text('automation_associated_at'),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('mappings_case_idx').on(t.testCaseId)],
);

export const automationScripts = sqliteTable(
  'automation_scripts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    storyId: integer('story_id').notNull(),
    fileName: text('file_name').notNull(),
    stagedPath: text('staged_path').notNull(),
    targetPath: text('target_path').notNull(),
    code: text('code').notNull(),
    codeHash: text('code_hash').notNull(),
    status: text('status').notNull().default('staged'),
    testCaseIds: text('test_case_ids', { mode: 'json' }).$type<number[]>().notNull(),
    validation: text('validation', { mode: 'json' }).$type<unknown>(),
    generationNotes: text('generation_notes', { mode: 'json' }).$type<unknown>(),
    provider: text('provider').notNull(),
    isMock: integer('is_mock', { mode: 'boolean' }).notNull().default(false),
    supersededBy: integer('superseded_by'),
    approvedBy: text('approved_by'),
    promotedAt: text('promoted_at'),
    createdBy: text('created_by').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('scripts_story_idx').on(t.storyId)],
);

/**
 * A TEST RUN (Run ID RUN-000123 = id 123): one approved Playwright invocation by the platform, or a Manual / CI/CD run
 * recorded through the API. Every execution result belongs to exactly one test run.
 */
export const executionRequests = sqliteTable('execution_requests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name'),
  /** Manual | Automated | CI/CD | Retest */
  executionType: text('execution_type').notNull().default('Automated'),
  /** platform (executed here) | recorded (Manual / CI/CD results recorded through the API) */
  source: text('source').notNull().default('platform'),
  /** CI/CD pipeline run id or URL, external manual test run reference. */
  externalRef: text('external_ref'),
  adoPlanId: integer('ado_plan_id'),
  adoSuiteId: integer('ado_suite_id'),
  storyId: integer('story_id'),
  environment: text('environment').notNull(),
  scope: text('scope').notNull(),
  state: text('state').notNull().default('pending_approval'),
  testCaseIds: text('test_case_ids', { mode: 'json' }).$type<number[]>().notNull(),
  specFiles: text('spec_files', { mode: 'json' }).$type<string[]>().notNull(),
  grep: text('grep'),
  headed: integer('headed', { mode: 'boolean' }).notNull().default(false),
  requestedBy: text('requested_by').notNull(),
  approvedBy: text('approved_by'),
  /**
   * Who or what actually ran the tests (never inferred from the approver): the platform runner identity (EXECUTOR_ID)
   * for platform runs, the tester for Manual runs, the pipeline / service account for CI/CD runs.
   */
  executedBy: text('executed_by'),
  requestedAt: text('requested_at').notNull().default(now),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
  exitCode: integer('exit_code'),
  runDir: text('run_dir'),
  logTail: text('log_tail').notNull().default(''),
  summary: text('summary', { mode: 'json' }).$type<unknown>(),
  analyzerSummary: text('analyzer_summary', { mode: 'json' }).$type<unknown>(),
  adoRunId: integer('ado_run_id'),
  error: text('error'),
});

export const executionResults = sqliteTable(
  'execution_results',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    executionId: integer('execution_id').notNull().references(() => executionRequests.id),
    testCaseId: integer('test_case_id'),
    title: text('title').notNull(),
    file: text('file'),
    playwrightTestId: text('playwright_test_id'),
    status: text('status').notNull(),
    durationMs: integer('duration_ms').notNull().default(0),
    retries: integer('retries').notNull().default(0),
    /** Final attempt ended in a Playwright time-out (status stays 'Failed'; reported as 'Timed Out'). */
    timedOut: integer('timed_out', { mode: 'boolean' }).notNull().default(false),
    /** Stable test identity (automation_tests.id), set once at ingest; never re-keyed (merges are followed instead). */
    automationTestId: integer('automation_test_id'),
    /** Failed at least once and then passed on retry (Playwright 'flaky'). */
    flaky: integer('flaky', { mode: 'boolean' }).notNull().default(false),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    /** Evidence folder of this result in the evidence store (data/executions/...). */
    storageDir: text('storage_dir'),
    errorMessage: text('error_message'),
    errorStack: text('error_stack'),
    stdout: text('stdout'),
    analyzerEntry: text('analyzer_entry', { mode: 'json' }).$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [index('results_exec_idx').on(t.executionId), index('results_case_idx').on(t.testCaseId), index('results_test_idx').on(t.automationTestId)],
);

/**
 * Stable identity of an executed test across renames and moves. Resolved, in order, from a persistent automation id
 * (annotation / tag), the AQA test case id, the Playwright test id, and finally file + title. A renamed test that
 * could not be matched can be merged into its earlier identity (merged_into); results are never re-keyed.
 */
export const automationTests = sqliteTable(
  'automation_tests',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    automationId: text('automation_id'),
    testCaseId: integer('test_case_id'),
    title: text('title').notNull(),
    file: text('file'),
    playwrightTestId: text('playwright_test_id'),
    mergedInto: integer('merged_into'),
    mergedBy: text('merged_by'),
    mergedAt: text('merged_at'),
    mergeReason: text('merge_reason'),
    firstSeenAt: text('first_seen_at').notNull().default(now),
    lastSeenAt: text('last_seen_at').notNull().default(now),
  },
  (t) => [index('automation_tests_case_idx').on(t.testCaseId)],
);

/** Every identifier a test has been seen with (automation-id | test-case | pw-id | file-title) -> its identity. */
export const automationTestAliases = sqliteTable(
  'automation_test_aliases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    automationTestId: integer('automation_test_id').notNull().references(() => automationTests.id),
    kind: text('kind').notNull(),
    value: text('value').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('aliases_kind_value_idx').on(t.kind, t.value), index('aliases_test_idx').on(t.automationTestId)],
);

/**
 * Exclusion of a result from reporting. Never deleted: restoring sets revoked_*; a later exclusion is a new row.
 * Excluded results stay in every history view (flagged). Every change is also in audit_logs.
 */
export const resultExclusions = sqliteTable(
  'result_exclusions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    executionResultId: integer('execution_result_id').notNull().references(() => executionResults.id),
    reason: text('reason').notNull(),
    excludedBy: text('excluded_by').notNull(),
    excludedAt: text('excluded_at').notNull().default(now),
    revokedBy: text('revoked_by'),
    revokedAt: text('revoked_at'),
    revokeReason: text('revoke_reason'),
  },
  (t) => [index('exclusions_result_idx').on(t.executionResultId)],
);

/**
 * Current position per test (materialised; recomputed from history after every run, exclusion and merge, never the
 * other way round). Latest execution = most recent non-excluded result of any outcome; last valid execution = most
 * recent non-excluded Passed / Failed / Timed Out result.
 */
export const testLatestResults = sqliteTable('test_latest_results', {
  automationTestId: integer('automation_test_id').primaryKey(),
  testCaseId: integer('test_case_id'),
  latestResultId: integer('latest_result_id'),
  latestExecutionId: integer('latest_execution_id'),
  latestOutcome: text('latest_outcome'),
  latestAt: text('latest_at'),
  lastValidResultId: integer('last_valid_result_id'),
  lastValidExecutionId: integer('last_valid_execution_id'),
  lastValidOutcome: text('last_valid_outcome'),
  lastValidAt: text('last_valid_at'),
  executions: integer('executions').notNull().default(0),
  failures: integer('failures').notNull().default(0),
  excluded: integer('excluded').notNull().default(0),
  updatedAt: updatedAt(),
});

/** One Playwright attempt (first run or retry) of a test result, with its own evidence and diagnostics. */
export const executionAttempts = sqliteTable(
  'execution_attempts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    executionResultId: integer('execution_result_id').notNull().references(() => executionResults.id),
    attemptNo: integer('attempt_no').notNull(), // 1 = first run, 2 = first retry, ...
    status: text('status').notNull(),
    rawStatus: text('raw_status'),
    startedAt: text('started_at'),
    durationMs: integer('duration_ms').notNull().default(0),
    errorMessage: text('error_message'),
    errorStack: text('error_stack'),
    errorLocation: text('error_location'),
    stdout: text('stdout'),
    stderr: text('stderr'),
    timeline: text('timeline', { mode: 'json' }).$type<unknown>(),
    console: text('console', { mode: 'json' }).$type<unknown>(),
    network: text('network', { mode: 'json' }).$type<unknown>(),
    pageErrors: text('page_errors', { mode: 'json' }).$type<unknown>(),
    storageDir: text('storage_dir'),
    createdAt: createdAt(),
  },
  (t) => [index('attempts_result_idx').on(t.executionResultId)],
);

export const attachments = sqliteTable(
  'attachments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    executionResultId: integer('execution_result_id').notNull().references(() => executionResults.id),
    kind: text('kind').notNull(), // screenshot | trace | video | log | page-snapshot | other
    attemptId: integer('attempt_id'),
    name: text('name').notNull(),
    relPath: text('rel_path').notNull(), // key in the evidence store, relative to the data directory
    sha256: text('sha256'),
    /** Set when the file was removed by the retention policy (metadata is kept). */
    deletedAt: text('deleted_at'),
    contentType: text('content_type'),
    size: integer('size').notNull().default(0),
    adoAttachmentUrl: text('ado_attachment_url'),
    createdAt: createdAt(),
  },
  (t) => [index('attachments_result_idx').on(t.executionResultId)],
);

export const failureAnalyses = sqliteTable(
  'failure_analyses',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    executionResultId: integer('execution_result_id').notNull().references(() => executionResults.id),
    category: text('category').notNull(),
    confidence: real('confidence').notNull(),
    rootCause: text('root_cause').notNull(),
    evidence: text('evidence', { mode: 'json' }).$type<string[]>().notNull(),
    recommendedAction: text('recommended_action').notNull(),
    proposedScriptFix: text('proposed_script_fix', { mode: 'json' }).$type<unknown>(),
    bugDraft: text('bug_draft', { mode: 'json' }).$type<unknown>(),
    /** What happened, failed step, expected vs actual, next steps, inconclusive flag, evidence used. */
    details: text('details', { mode: 'json' }).$type<unknown>(),
    source: text('source').notNull(), // rules | ai | rules+ai | regression-analyzer
    provider: text('provider'),
    isMock: integer('is_mock', { mode: 'boolean' }).notNull().default(false),
    /** QA review state: pending | approved | dismissed. Separate from the AI outcome above, which a review never changes. */
    reviewStatus: text('review_status').notNull().default('pending'),
    /** The QA decision behind the status: approved | confirmed_defect (bug draft created) | fix_accepted | dismissed. */
    reviewDecision: text('review_decision'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: text('reviewed_at'),
    reviewComment: text('review_comment'),
    /** Incremented on every review change; a write with a stale version is refused (no silent overwrite). */
    reviewVersion: integer('review_version').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('fa_result_idx').on(t.executionResultId), index('fa_review_idx').on(t.reviewStatus)],
);

/** Every review status change of an analysis (never deleted). Also mirrored in audit_logs. */
export const failureAnalysisReviews = sqliteTable(
  'failure_analysis_reviews',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    analysisId: integer('analysis_id').notNull().references(() => failureAnalyses.id),
    /** approve | dismiss | reopen */
    action: text('action').notNull(),
    decision: text('decision'),
    previousStatus: text('previous_status').notNull(),
    newStatus: text('new_status').notNull(),
    comment: text('comment'),
    actor: text('actor').notNull(),
    /** individual | bulk | migrated */
    actionType: text('action_type').notNull(),
    batchId: integer('batch_id'),
    createdAt: createdAt(),
  },
  (t) => [index('fa_reviews_analysis_idx').on(t.analysisId)],
);

/** One bulk review request. request_key is unique, so a repeated submission is answered from here, not re-applied. */
export const reviewBatches = sqliteTable('review_batches', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  requestKey: text('request_key').notNull().unique(),
  action: text('action').notNull(),
  /** { ids } for selected records or { filters } for "all in the filtered scope". */
  scope: text('scope', { mode: 'json' }).$type<unknown>().notNull(),
  actor: text('actor').notNull(),
  comment: text('comment'),
  requested: integer('requested').notNull(),
  updated: text('updated', { mode: 'json' }).$type<number[]>().notNull(),
  failed: text('failed', { mode: 'json' }).$type<{ id: number; reason: string }[]>().notNull(),
  createdAt: createdAt(),
});

export const bugs = sqliteTable('bugs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  storyId: integer('story_id'),
  testCaseId: integer('test_case_id'),
  executionResultId: integer('execution_result_id'),
  failureAnalysisId: integer('failure_analysis_id'),
  title: text('title').notNull(),
  reproSteps: text('repro_steps', { mode: 'json' }).$type<string[]>().notNull(),
  expectedResult: text('expected_result').notNull(),
  actualResult: text('actual_result').notNull(),
  severity: text('severity').notNull(),
  priority: integer('priority').notNull(),
  status: text('status').notNull().default('draft'),
  adoBugId: integer('ado_bug_id'),
  dedupeKey: text('dedupe_key').notNull(),
  createdBy: text('created_by').notNull(),
  approvedBy: text('approved_by'),
  createdAt: createdAt(),
  publishedAt: text('published_at'),
});

export const aiActivityLogs = sqliteTable(
  'ai_activity_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    agent: text('agent').notNull(),
    provider: text('provider').notNull(),
    model: text('model'),
    isMock: integer('is_mock', { mode: 'boolean' }).notNull().default(false),
    storyId: integer('story_id'),
    status: text('status').notNull(), // success | error
    inputSummary: text('input_summary'),
    outputSummary: text('output_summary'),
    error: text('error'),
    durationMs: integer('duration_ms'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    actor: text('actor'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_logs_story_idx').on(t.storyId)],
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    details: text('details', { mode: 'json' }).$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [index('audit_entity_idx').on(t.entityType, t.entityId)],
);

// ------------------------------------------------------------------ AI QA Assistant (chat)

/**
 * A chat with the AI QA Assistant. Related ids are collected from the tools it used, so a conversation can be found
 * from a story, test case, run or Azure DevOps item. Deleting hides it (deleted_at); its audit trail is kept.
 */
export const chatConversations = sqliteTable(
  'chat_conversations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    createdBy: text('created_by').notNull(),
    storyIds: text('story_ids', { mode: 'json' }).$type<number[]>().notNull().default(sql`'[]'`),
    testCaseIds: text('test_case_ids', { mode: 'json' }).$type<number[]>().notNull().default(sql`'[]'`),
    executionIds: text('execution_ids', { mode: 'json' }).$type<number[]>().notNull().default(sql`'[]'`),
    adoWorkItemIds: text('ado_work_item_ids', { mode: 'json' }).$type<number[]>().notNull().default(sql`'[]'`),
    createdAt: createdAt(),
    updatedAt: text('updated_at').notNull().default(now),
    deletedAt: text('deleted_at'),
    deletedBy: text('deleted_by'),
  },
  (t) => [index('chat_conv_updated_idx').on(t.updatedAt)],
);

/** One message: role user | assistant | tool (a confirmed action's result, kept in the conversation's context). */
export const chatMessages = sqliteTable(
  'chat_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    conversationId: integer('conversation_id').notNull().references(() => chatConversations.id),
    role: text('role').notNull(),
    content: text('content').notNull(),
    /** complete | pending (Claude is working) | error */
    status: text('status').notNull().default('complete'),
    /** What Claude is doing while pending, e.g. "Reading RUN-000073". */
    progress: text('progress'),
    error: text('error'),
    provider: text('provider'),
    model: text('model'),
    isMock: integer('is_mock', { mode: 'boolean' }).notNull().default(false),
    createdBy: text('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('chat_msg_conv_idx').on(t.conversationId)],
);

/**
 * A tool the assistant used (read: run at once) or proposed (write: waits for QA confirmation). Every write is
 * executed only from an explicit confirmation, through the same service and approval gates as the rest of the app.
 */
export const chatActions = sqliteTable(
  'chat_actions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    conversationId: integer('conversation_id').notNull().references(() => chatConversations.id),
    messageId: integer('message_id').notNull().references(() => chatMessages.id),
    tool: text('tool').notNull(),
    kind: text('kind').notNull(), // read | write
    input: text('input', { mode: 'json' }).$type<unknown>(),
    reason: text('reason'),
    /** read: completed | failed. write: proposed -> running -> completed | failed, or rejected. */
    status: text('status').notNull(),
    summary: text('summary'),
    output: text('output', { mode: 'json' }).$type<unknown>(),
    error: text('error'),
    decidedBy: text('decided_by'),
    decidedAt: text('decided_at'),
    executedAt: text('executed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('chat_act_conv_idx').on(t.conversationId), index('chat_act_status_idx').on(t.status)],
);
