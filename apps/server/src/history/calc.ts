import { reportOutcome, VALID_OUTCOMES, type ReportOutcome } from '@aqa/shared';

/**
 * Execution-history calculations (pure functions: unit-tested without a database).
 *
 * Two reporting perspectives that are never mixed:
 * - CURRENT QA STATUS: one position per test (latest execution + last valid execution).
 * - HISTORICAL STATISTICS: every execution record.
 * Excluded records are ignored by both and counted separately; they are never removed from history.
 */

export interface HistRow {
  resultId: number;
  executionId: number;
  /** Canonical test identity (after merges). */
  testId: number;
  status: string;
  timedOut: boolean;
  /** When the test executed (result start, else run start, else record time). */
  executedAt: string;
  excluded: boolean;
}

export interface TestPosition {
  testId: number;
  /** Most recent non-excluded record of any outcome (Blocked / Not Run included). */
  latest: (HistRow & { outcome: ReportOutcome }) | null;
  /** Most recent non-excluded Passed / Failed / Timed Out record. */
  lastValid: (HistRow & { outcome: ReportOutcome }) | null;
  /** Non-excluded records that executed (everything except Not Run). */
  executions: number;
  /** Non-excluded Failed + Timed Out records. */
  failures: number;
  passes: number;
  excluded: number;
}

export const outcomeOfRow = (r: Pick<HistRow, 'status' | 'timedOut'>): ReportOutcome => reportOutcome(r.status, r.timedOut);
export const isValidOutcome = (o: ReportOutcome) => VALID_OUTCOMES.includes(o);
const isFailure = (o: ReportOutcome) => o === 'Failed' || o === 'Timed Out';

/** Chronological order: execution time, then record id (insertion order within a run). */
export function chronological<T extends Pick<HistRow, 'executedAt' | 'resultId'>>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (a.executedAt < b.executedAt ? -1 : a.executedAt > b.executedAt ? 1 : a.resultId - b.resultId));
}

export function positions(rows: HistRow[]): Map<number, TestPosition> {
  const out = new Map<number, TestPosition>();
  for (const r of chronological(rows)) {
    const p = out.get(r.testId) ?? { testId: r.testId, latest: null, lastValid: null, executions: 0, failures: 0, passes: 0, excluded: 0 };
    out.set(r.testId, p);
    if (r.excluded) {
      p.excluded++;
      continue;
    }
    const outcome = outcomeOfRow(r);
    p.latest = { ...r, outcome };
    if (outcome !== 'Not Run') p.executions++;
    if (isFailure(outcome)) p.failures++;
    if (outcome === 'Passed') p.passes++;
    if (isValidOutcome(outcome)) p.lastValid = { ...r, outcome };
  }
  return out;
}

export interface CurrentStatus {
  /** Tests in scope with at least one non-excluded record. */
  tests: number;
  passed: number;
  failed: number;
  timedOut: number;
  skipped: number;
  blocked: number;
  notRun: number;
  /** Tests whose every record in scope is excluded (shown, never silently dropped). */
  onlyExcluded: number;
  /** passed / tests, in percent (one decimal). */
  passPercent: number;
  /** Last valid execution of each test: what the latest Blocked / Not Run / Skipped tests last really did. */
  lastValid: { passed: number; failed: number; timedOut: number; none: number };
  /** Tests whose latest valid result is Passed after at least one earlier failure. */
  resolvedAfterFailure: number;
}

export function currentStatus(pos: Iterable<TestPosition>): CurrentStatus {
  const s: CurrentStatus = { tests: 0, passed: 0, failed: 0, timedOut: 0, skipped: 0, blocked: 0, notRun: 0, onlyExcluded: 0, passPercent: 0, lastValid: { passed: 0, failed: 0, timedOut: 0, none: 0 }, resolvedAfterFailure: 0 };
  for (const p of pos) {
    if (!p.latest) {
      s.onlyExcluded++;
      continue;
    }
    s.tests++;
    switch (p.latest.outcome) {
      case 'Passed': s.passed++; break;
      case 'Failed': s.failed++; break;
      case 'Timed Out': s.timedOut++; break;
      case 'Skipped': s.skipped++; break;
      case 'Blocked': s.blocked++; break;
      default: s.notRun++;
    }
    const lv = p.lastValid?.outcome;
    if (lv === 'Passed') s.lastValid.passed++;
    else if (lv === 'Failed') s.lastValid.failed++;
    else if (lv === 'Timed Out') s.lastValid.timedOut++;
    else s.lastValid.none++;
    if (lv === 'Passed' && p.failures > 0) s.resolvedAfterFailure++;
  }
  s.passPercent = s.tests ? Math.round((1000 * s.passed) / s.tests) / 10 : 0;
  return s;
}

export interface HistoricalStats {
  /** Non-excluded execution records that executed (everything except Not Run). */
  executionAttempts: number;
  passes: number;
  failures: number;
  timedOut: number;
  skips: number;
  blocked: number;
  notRun: number;
  /** Records excluded from reporting (still in history). */
  excluded: number;
  /** (failures + timed out) / (passes + failures + timed out), percent. */
  failureRate: number;
  testRuns: number;
}

export function historicalStats(rows: HistRow[], testRuns: number): HistoricalStats {
  const s: HistoricalStats = { executionAttempts: 0, passes: 0, failures: 0, timedOut: 0, skips: 0, blocked: 0, notRun: 0, excluded: 0, failureRate: 0, testRuns };
  for (const r of rows) {
    if (r.excluded) {
      s.excluded++;
      continue;
    }
    const o = outcomeOfRow(r);
    if (o === 'Not Run') {
      s.notRun++;
      continue;
    }
    s.executionAttempts++;
    if (o === 'Passed') s.passes++;
    else if (o === 'Failed') s.failures++;
    else if (o === 'Timed Out') s.timedOut++;
    else if (o === 'Skipped') s.skips++;
    else if (o === 'Blocked') s.blocked++;
  }
  const decided = s.passes + s.failures + s.timedOut;
  s.failureRate = decided ? Math.round((1000 * (s.failures + s.timedOut)) / decided) / 10 : 0;
  return s;
}

/**
 * For each failed / timed-out record: the first later non-excluded Passed record of the same test (the retest that
 * resolved it). The failure itself is untouched.
 */
export function resolutions(rows: HistRow[]): Map<number, HistRow> {
  const out = new Map<number, HistRow>();
  const byTest = new Map<number, HistRow[]>();
  for (const r of chronological(rows)) byTest.set(r.testId, [...(byTest.get(r.testId) ?? []), r]);
  for (const list of byTest.values()) {
    let nextPass: HistRow | null = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i]!;
      const o = outcomeOfRow(r);
      if (isFailure(o) && nextPass) out.set(r.resultId, nextPass);
      if (!r.excluded && o === 'Passed') nextPass = r;
    }
  }
  return out;
}

export interface RunCounts {
  total: number;
  passed: number;
  failed: number;
  timedOut: number;
  skipped: number;
  blocked: number;
  notRun: number;
  excluded: number;
}

/** Counts of one run's records (excluded records are counted only under `excluded`). */
export function runCounts(rows: Pick<HistRow, 'status' | 'timedOut' | 'excluded'>[]): RunCounts {
  const c: RunCounts = { total: rows.length, passed: 0, failed: 0, timedOut: 0, skipped: 0, blocked: 0, notRun: 0, excluded: 0 };
  for (const r of rows) {
    if (r.excluded) {
      c.excluded++;
      continue;
    }
    const o = outcomeOfRow(r);
    if (o === 'Passed') c.passed++;
    else if (o === 'Failed') c.failed++;
    else if (o === 'Timed Out') c.timedOut++;
    else if (o === 'Skipped') c.skipped++;
    else if (o === 'Blocked') c.blocked++;
    else c.notRun++;
  }
  return c;
}

export const RUN_STATUSES = ['Pending approval', 'Queued', 'Running', 'Passed', 'Failed', 'Blocked', 'Incomplete', 'Cancelled', 'Error'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** Overall status of a test run from its state and (non-excluded) counts. */
export function runStatus(state: string, c: RunCounts): RunStatus {
  switch (state) {
    case 'pending_approval': return 'Pending approval';
    case 'queued': return 'Queued';
    case 'running': return 'Running';
    case 'cancelled': return 'Cancelled';
    case 'blocked': return 'Blocked';
    case 'failed': return c.failed + c.timedOut > 0 ? 'Failed' : c.blocked > 0 ? 'Blocked' : 'Error';
  }
  if (c.failed + c.timedOut > 0) return 'Failed';
  if (c.blocked > 0) return 'Blocked';
  if (c.passed > 0 && c.notRun === 0 && c.skipped === 0) return 'Passed';
  return 'Incomplete';
}
