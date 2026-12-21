import { runIdOf } from '@aqa/shared';
import type { BugDto, ExecutionDto, FailureAnalysisDto, ScriptDto, TestCaseDto } from '@aqa/shared';
import type { schema } from '../db/client.js';
import crypto from 'node:crypto';

type TestCaseRow = typeof schema.testCases.$inferSelect;
type StepRow = typeof schema.testSteps.$inferSelect;

export function toTestCaseDto(row: TestCaseRow, steps: StepRow[]): TestCaseDto {
  return {
    id: row.id,
    storyId: row.storyId,
    adoTestCaseId: row.adoTestCaseId,
    title: row.title,
    description: row.description,
    preconditions: row.preconditions,
    testData: row.testData,
    steps: steps.sort((a, b) => a.stepNo - b.stepNo).map((s) => ({ action: s.action, expected: s.expected })),
    priority: row.priority,
    testType: row.testType as TestCaseDto['testType'],
    module: row.module,
    caseType: row.caseType as TestCaseDto['caseType'],
    automationFeasibility: row.automationFeasibility as TestCaseDto['automationFeasibility'],
    feasibilityReason: row.feasibilityReason,
    automationStatus: row.automationStatus as TestCaseDto['automationStatus'],
    reviewStatus: row.reviewStatus as TestCaseDto['reviewStatus'],
    coversCriteria: row.coversCriteria,
    duplicateStatus: row.duplicateStatus as TestCaseDto['duplicateStatus'],
    duplicateOf: row.duplicateOf,
    duplicateReason: row.duplicateReason,
    similarity: row.similarity,
    lastExecutionStatus: (row.lastExecutionStatus as TestCaseDto['lastExecutionStatus']) ?? null,
    origin: row.origin as TestCaseDto['origin'],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function toScriptDto(row: typeof schema.automationScripts.$inferSelect): ScriptDto {
  return {
    id: row.id,
    storyId: row.storyId,
    fileName: row.fileName,
    stagedPath: row.stagedPath,
    targetPath: row.targetPath,
    status: row.status as ScriptDto['status'],
    testCaseIds: row.testCaseIds,
    code: row.code,
    validation: (row.validation as ScriptDto['validation']) ?? null,
    provider: row.provider,
    isMock: row.isMock,
    createdAt: row.createdAt,
    promotedAt: row.promotedAt,
    approvedBy: row.approvedBy,
    supersededBy: row.supersededBy ?? null,
  };
}

export function toExecutionDto(row: typeof schema.executionRequests.$inferSelect): ExecutionDto {
  return {
    id: row.id,
    storyId: row.storyId,
    environment: row.environment,
    scope: row.scope as ExecutionDto['scope'],
    state: row.state as ExecutionDto['state'],
    testCaseIds: row.testCaseIds,
    specFiles: row.specFiles,
    grep: row.grep,
    headed: row.headed,
    requestedBy: row.requestedBy,
    approvedBy: row.approvedBy,
    requestedAt: row.requestedAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    exitCode: row.exitCode,
    error: row.error,
    summary: (row.summary as ExecutionDto['summary']) ?? null,
    logTail: row.logTail,
    runId: runIdOf(row.id),
    name: row.name,
    executionType: row.executionType,
    executedBy: row.executedBy,
    source: row.source,
    externalRef: row.externalRef,
    adoPlanId: row.adoPlanId,
    adoSuiteId: row.adoSuiteId,
  };
}

export function toFailureDto(row: typeof schema.failureAnalyses.$inferSelect, bugId: number | null): FailureAnalysisDto {
  return {
    id: row.id,
    executionResultId: row.executionResultId,
    category: row.category as FailureAnalysisDto['category'],
    confidence: row.confidence,
    rootCause: row.rootCause,
    evidence: row.evidence,
    recommendedAction: row.recommendedAction,
    proposedScriptFix: (row.proposedScriptFix as FailureAnalysisDto['proposedScriptFix']) ?? null,
    source: row.source,
    isMock: row.isMock,
    reviewStatus: row.reviewStatus as FailureAnalysisDto['reviewStatus'],
    reviewDecision: row.reviewDecision,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    reviewComment: row.reviewComment,
    reviewVersion: row.reviewVersion,
    bugId,
    createdAt: row.createdAt,
  };
}

export function toBugDto(row: typeof schema.bugs.$inferSelect): BugDto {
  return {
    id: row.id,
    storyId: row.storyId,
    testCaseId: row.testCaseId,
    executionResultId: row.executionResultId,
    failureAnalysisId: row.failureAnalysisId,
    title: row.title,
    reproSteps: row.reproSteps,
    expectedResult: row.expectedResult,
    actualResult: row.actualResult,
    severity: row.severity as BugDto['severity'],
    priority: row.priority,
    status: row.status as BugDto['status'],
    adoBugId: row.adoBugId,
    createdAt: row.createdAt,
  };
}

export function hashContent(...parts: unknown[]): string {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

export const nowIso = () => new Date().toISOString();
