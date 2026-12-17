import { eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { schema } from '../db/client.js';
import { canonicalMap } from './identity.js';
import { positions, type HistRow } from './calc.js';

const { executionResults, executionRequests, resultExclusions, testLatestResults, automationTests, testCases } = schema;

/** Result ids with an active (not revoked) exclusion. */
export function activeExclusions(db: Db): Set<number> {
  return new Set(db.select({ id: resultExclusions.executionResultId }).from(resultExclusions).where(isNull(resultExclusions.revokedAt)).all().map((x) => x.id));
}

/** Every execution record as a HistRow (canonical test ids, exclusion flags). Records without an identity are skipped. */
export function historyRows(db: Db, canon = canonicalMap(db), excluded = activeExclusions(db)): HistRow[] {
  return db
    .select({
      id: executionResults.id,
      executionId: executionResults.executionId,
      testId: executionResults.automationTestId,
      status: executionResults.status,
      timedOut: executionResults.timedOut,
      startedAt: executionResults.startedAt,
      createdAt: executionResults.createdAt,
      runStartedAt: executionRequests.startedAt,
    })
    .from(executionResults)
    .innerJoin(executionRequests, eq(executionRequests.id, executionResults.executionId))
    .all()
    .filter((r) => r.testId !== null)
    .map((r) => ({
      resultId: r.id,
      executionId: r.executionId,
      testId: canon.get(r.testId!) ?? r.testId!,
      status: r.status,
      timedOut: r.timedOut,
      executedAt: r.startedAt ?? r.runStartedAt ?? r.createdAt,
      excluded: excluded.has(r.id),
    }));
}

/**
 * Recomputes the materialised current position of the given tests (canonical ids), or of every test. Reads history,
 * writes only test_latest_results and test_cases.last_execution_status; history records are never changed.
 */
export function refreshLatest(db: Db, testIds: number[] | null = null): number {
  const canon = canonicalMap(db);
  const wanted = testIds ? new Set(testIds.map((t) => canon.get(t) ?? t)) : null;
  const rows = historyRows(db, canon).filter((r) => !wanted || wanted.has(r.testId));
  const pos = positions(rows);
  const tests = db.select({ id: automationTests.id, testCaseId: automationTests.testCaseId }).from(automationTests).all();
  const caseOf = new Map(tests.map((t) => [t.id, t.testCaseId]));
  const now = new Date().toISOString();
  db.transaction((tx) => {
    // Merged identities have no position of their own.
    const merged = [...canon].filter(([id, c]) => id !== c && (!wanted || wanted.has(c))).map(([id]) => id);
    if (merged.length) tx.delete(testLatestResults).where(inArray(testLatestResults.automationTestId, merged)).run();
    const ids = wanted ? [...wanted] : [...new Set(canon.values())];
    for (const id of ids) {
      const p = pos.get(id);
      const values = {
        testCaseId: caseOf.get(id) ?? null,
        latestResultId: p?.latest?.resultId ?? null,
        latestExecutionId: p?.latest?.executionId ?? null,
        latestOutcome: p?.latest?.outcome ?? null,
        latestAt: p?.latest?.executedAt ?? null,
        lastValidResultId: p?.lastValid?.resultId ?? null,
        lastValidExecutionId: p?.lastValid?.executionId ?? null,
        lastValidOutcome: p?.lastValid?.outcome ?? null,
        lastValidAt: p?.lastValid?.executedAt ?? null,
        executions: p?.executions ?? 0,
        failures: p?.failures ?? 0,
        excluded: p?.excluded ?? 0,
        updatedAt: now,
      };
      tx.insert(testLatestResults).values({ automationTestId: id, ...values }).onConflictDoUpdate({ target: testLatestResults.automationTestId, set: values }).run();
      const tc = caseOf.get(id);
      if (tc) tx.update(testCases).set({ lastExecutionStatus: p?.latest ? p.latest.status : null }).where(eq(testCases.id, tc)).run();
    }
  });
  return pos.size;
}
