import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { schema } from '../db/client.js';
import { normalizeTitle } from '../regression/results.js';

const { automationTests, automationTestAliases, executionResults, executionRequests } = schema;

/**
 * Stable test identity.
 *
 * A result is matched to an identity by the strongest identifier it carries, in this order:
 *   1. automation-id — a persistent id written in the test (annotation `test-id` / `automation-id`, or tag `@TID:<id>`)
 *   2. test-case     — the platform's AQA test case id
 *   3. pw-id         — Playwright's test id (stable while file and title are unchanged)
 *   4. file-title    — normalised file path + title (fallback only)
 * A weaker identifier never matches a test whose stronger identifier differs. Strong aliases (1, 2) never move to
 * another test; weak aliases (3, 4) follow the most recent test seen with them. A renamed test that could not be
 * matched can be merged into its earlier identity (merged_into); result rows are never re-keyed.
 */

export interface TestObservation {
  automationId: string | null;
  testCaseId: number | null;
  playwrightTestId: string | null;
  file: string | null;
  title: string;
  seenAt?: string | null;
}

const STRONG = new Set(['automation-id', 'test-case']);
const ANNOTATION_TYPES = new Set(['test-id', 'testid', 'automation-id', 'automationid', 'tid']);

/** Persistent automation id from Playwright annotations or tags (`@TID:abc-123`, `@TID-abc-123`). */
export function automationIdOf(r: { annotations?: { type: string; description?: string }[]; tags?: string[]; title?: string }): string | null {
  const ann = (r.annotations ?? []).find((a) => ANNOTATION_TYPES.has(a.type.toLowerCase()) && a.description?.trim());
  if (ann) return ann.description!.trim().slice(0, 200);
  const m = `${(r.tags ?? []).join(' ')} ${r.title ?? ''}`.match(/@TID[:-]([A-Za-z0-9_.:-]+)/i);
  return m ? m[1]!.slice(0, 200) : null;
}

export const fileTitleKey = (file: string | null, title: string) => `${(file ?? '').replace(/\\/g, '/').toLowerCase()}|${normalizeTitle(title)}`;

function aliasesOf(o: TestObservation): [kind: string, value: string][] {
  const list: [string, string][] = [];
  if (o.automationId) list.push(['automation-id', o.automationId]);
  if (o.testCaseId) list.push(['test-case', String(o.testCaseId)]);
  if (o.playwrightTestId) list.push(['pw-id', o.playwrightTestId]);
  list.push(['file-title', fileTitleKey(o.file, o.title)]);
  return list;
}

/** Whether a candidate found through a weaker alias contradicts a stronger identifier of the observation. */
function conflicts(t: typeof automationTests.$inferSelect, o: TestObservation) {
  return Boolean((t.testCaseId && o.testCaseId && t.testCaseId !== o.testCaseId) || (t.automationId && o.automationId && t.automationId !== o.automationId));
}

/** Resolves (or creates) the identity of an observed test and records its aliases. Returns the identity id. */
export function resolveTest(db: Db, o: TestObservation): number {
  const at = o.seenAt ?? new Date().toISOString();
  const aliases = aliasesOf(o);
  let id: number | null = null;
  for (const [kind, value] of aliases) {
    const a = db.select().from(automationTestAliases).where(and(eq(automationTestAliases.kind, kind), eq(automationTestAliases.value, value))).get();
    if (!a) continue;
    const t = db.select().from(automationTests).where(eq(automationTests.id, a.automationTestId)).get();
    if (t && (STRONG.has(kind) || !conflicts(t, o))) {
      id = t.id;
      break;
    }
  }
  if (id === null) {
    id = db
      .insert(automationTests)
      .values({ automationId: o.automationId, testCaseId: o.testCaseId, title: o.title, file: o.file, playwrightTestId: o.playwrightTestId, firstSeenAt: at, lastSeenAt: at })
      .returning({ id: automationTests.id })
      .get().id;
  } else {
    const t = db.select().from(automationTests).where(eq(automationTests.id, id)).get()!;
    const newer = at >= t.lastSeenAt;
    db.update(automationTests)
      .set({
        automationId: t.automationId ?? o.automationId,
        testCaseId: t.testCaseId ?? o.testCaseId,
        // Placeholder rows ("AQA-12", no file) never replace a real title.
        ...(newer && (o.file || !t.file) ? { title: o.title, file: o.file ?? t.file, playwrightTestId: o.playwrightTestId ?? t.playwrightTestId, lastSeenAt: at } : {}),
        ...(at < t.firstSeenAt ? { firstSeenAt: at } : {}),
      })
      .where(eq(automationTests.id, id))
      .run();
  }
  for (const [kind, value] of aliases) {
    const a = db.select().from(automationTestAliases).where(and(eq(automationTestAliases.kind, kind), eq(automationTestAliases.value, value))).get();
    if (!a) db.insert(automationTestAliases).values({ automationTestId: id, kind, value }).run();
    else if (a.automationTestId !== id && !STRONG.has(kind)) db.update(automationTestAliases).set({ automationTestId: id }).where(eq(automationTestAliases.id, a.id)).run();
  }
  return id;
}

/** id -> canonical id (following merges), for every identity. */
export function canonicalMap(db: Db): Map<number, number> {
  const rows = db.select({ id: automationTests.id, mergedInto: automationTests.mergedInto }).from(automationTests).all();
  const parent = new Map(rows.map((r) => [r.id, r.mergedInto]));
  const out = new Map<number, number>();
  for (const r of rows) {
    let cur = r.id;
    for (let i = 0; i < 50; i++) {
      const p = parent.get(cur);
      if (!p) break;
      cur = p;
    }
    out.set(r.id, cur);
  }
  return out;
}

/**
 * Maps existing results (recorded before identities existed) to identities. Fills only the empty
 * automation_test_id column, oldest first, so titles and aliases follow the history.
 */
export function backfillIdentities(db: Db): number {
  const rows = db
    .select({ r: executionResults, startedAt: executionRequests.startedAt })
    .from(executionResults)
    .innerJoin(executionRequests, eq(executionRequests.id, executionResults.executionId))
    .where(isNull(executionResults.automationTestId))
    .orderBy(executionResults.id)
    .all();
  for (const { r, startedAt } of rows) {
    const id = resolveTest(db, {
      automationId: null,
      testCaseId: r.testCaseId,
      playwrightTestId: r.playwrightTestId,
      file: r.file,
      title: r.title,
      seenAt: r.startedAt ?? startedAt ?? r.createdAt,
    });
    db.update(executionResults).set({ automationTestId: id }).where(and(eq(executionResults.id, r.id), isNull(executionResults.automationTestId))).run();
  }
  return rows.length;
}
