import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { TestCaseDto, TestCaseEditInput } from '@aqa/shared';
import type { AppContext } from '../context.js';
import { requireAdo } from '../context.js';
import { schema } from '../db/client.js';
import { AzureDevOpsError } from '../azure-devops/client.js';
import { badRequest, conflict, notFound, AppError } from './errors.js';
import { hashContent, nowIso, toTestCaseDto } from './mappers.js';

const { testCases, testSteps, testCaseApprovals, testCaseMappings, userStories } = schema;

/**
 * AGENT 3 backend — review and approval. Only approved cases can be published, automated or executed.
 * Every review action is recorded in test_case_approvals with a snapshot of the case at that moment.
 */
export class TestCaseService {
  constructor(private readonly ctx: AppContext) {}

  get(id: number): TestCaseDto {
    const row = this.ctx.db.select().from(testCases).where(and(eq(testCases.id, id), isNull(testCases.deletedAt))).get();
    if (!row) throw notFound(`Test case ${id}`);
    return toTestCaseDto(row, this.ctx.db.select().from(testSteps).where(eq(testSteps.testCaseId, id)).all());
  }

  getMany(ids: number[]): TestCaseDto[] {
    if (!ids.length) return [];
    const rows = this.ctx.db.select().from(testCases).where(and(inArray(testCases.id, ids), isNull(testCases.deletedAt))).all();
    const steps = this.ctx.db.select().from(testSteps).where(inArray(testSteps.testCaseId, ids)).all();
    return rows.map((r) => toTestCaseDto(r, steps.filter((s) => s.testCaseId === r.id)));
  }

  list(filter: { storyId?: number; reviewStatus?: string; automationStatus?: string; search?: string; limit?: number }) {
    const where = [isNull(testCases.deletedAt)];
    if (filter.storyId) where.push(eq(testCases.storyId, filter.storyId));
    if (filter.reviewStatus) where.push(eq(testCases.reviewStatus, filter.reviewStatus));
    if (filter.automationStatus) where.push(eq(testCases.automationStatus, filter.automationStatus));
    let rows = this.ctx.db.select().from(testCases).where(and(...where)).orderBy(desc(testCases.id)).limit(Math.min(filter.limit ?? 500, 2000)).all();
    if (filter.search) {
      const s = filter.search.toLowerCase();
      rows = rows.filter((r) => r.title.toLowerCase().includes(s) || r.module.toLowerCase().includes(s) || String(r.adoTestCaseId ?? '').includes(s));
    }
    const steps = rows.length ? this.ctx.db.select().from(testSteps).where(inArray(testSteps.testCaseId, rows.map((r) => r.id))).all() : [];
    return rows.map((r) => toTestCaseDto(r, steps.filter((s) => s.testCaseId === r.id)));
  }

  private snapshot(id: number) {
    return this.get(id);
  }

  private log(testCaseId: number, action: string, actor: string, comment?: string) {
    this.ctx.db.insert(testCaseApprovals).values({ testCaseId, action, actor, comment: comment ?? null, snapshot: this.snapshot(testCaseId) }).run();
    this.ctx.audit.record(actor, `testcase.${action}`, 'test_case', testCaseId, comment ? { comment } : undefined);
  }

  history(id: number) {
    return this.ctx.db.select().from(testCaseApprovals).where(eq(testCaseApprovals.testCaseId, id)).orderBy(desc(testCaseApprovals.id)).all();
  }

  /** Edits a case. Editing an approved case returns it to draft: it must be approved again. */
  edit(id: number, input: TestCaseEditInput, actor: string): TestCaseDto {
    const current = this.get(id);
    const set: Partial<typeof testCases.$inferInsert> = { updatedAt: nowIso() };
    for (const k of ['title', 'description', 'preconditions', 'testData', 'priority', 'testType', 'module', 'caseType', 'automationFeasibility'] as const) {
      if (input[k] !== undefined) (set as any)[k] = input[k];
    }
    const steps = input.steps ?? current.steps;
    set.contentHash = hashContent(input.title ?? current.title, steps);
    if (current.reviewStatus === 'approved') set.reviewStatus = 'draft';
    this.ctx.db.transaction((tx) => {
      tx.update(testCases).set(set).where(eq(testCases.id, id)).run();
      if (input.steps) {
        tx.delete(testSteps).where(eq(testSteps.testCaseId, id)).run();
        tx.insert(testSteps).values(input.steps.map((s, n) => ({ testCaseId: id, stepNo: n + 1, action: s.action, expected: s.expected }))).run();
      }
    });
    this.log(id, 'edit', actor, current.reviewStatus === 'approved' ? 'Edited after approval: returned to draft' : undefined);
    return this.get(id);
  }

  approve(id: number, actor: string, comment?: string): TestCaseDto {
    const tc = this.get(id);
    if (tc.reviewStatus === 'approved') return tc;
    if (tc.duplicateStatus === 'duplicate' && !comment?.trim()) {
      throw badRequest(`AQA-${id} is flagged as a duplicate of ${tc.duplicateOf}. Add a comment explaining why it is still needed, or delete it.`);
    }
    this.ctx.db.update(testCases).set({ reviewStatus: 'approved', updatedAt: nowIso() }).where(eq(testCases.id, id)).run();
    this.log(id, 'approve', actor, comment);
    return this.get(id);
  }

  approveMany(ids: number[], actor: string, comment?: string) {
    const results: { id: number; ok: boolean; error?: string }[] = [];
    for (const id of ids) {
      try {
        this.approve(id, actor, comment);
        results.push({ id, ok: true });
      } catch (err) {
        results.push({ id, ok: false, error: (err as Error).message });
      }
    }
    return results;
  }

  reject(id: number, actor: string, comment?: string): TestCaseDto {
    const tc = this.get(id);
    if (tc.adoTestCaseId) throw conflict(`AQA-${id} is already published to Azure DevOps as TC ${tc.adoTestCaseId}; manage it there.`);
    this.ctx.db.update(testCases).set({ reviewStatus: 'rejected', updatedAt: nowIso() }).where(eq(testCases.id, id)).run();
    this.log(id, 'reject', actor, comment);
    return this.get(id);
  }

  reopen(id: number, actor: string, comment?: string): TestCaseDto {
    this.get(id);
    this.ctx.db.update(testCases).set({ reviewStatus: 'draft', updatedAt: nowIso() }).where(eq(testCases.id, id)).run();
    this.log(id, 'reopen', actor, comment);
    return this.get(id);
  }

  /** Soft delete: the record and its history are kept, but it disappears from lists. */
  remove(id: number, actor: string, comment?: string) {
    const tc = this.get(id);
    if (tc.adoTestCaseId) throw conflict(`AQA-${id} is published to Azure DevOps as TC ${tc.adoTestCaseId} and cannot be deleted here.`);
    this.log(id, 'delete', actor, comment);
    this.ctx.db.update(testCases).set({ deletedAt: nowIso(), updatedAt: nowIso() }).where(eq(testCases.id, id)).run();
    return { id, deleted: true };
  }

  // ---------------------------------------------------------------- publishing (Phase 3)

  /**
   * Publishes approved test cases to Azure DevOps Test Plans:
   *   plan (given, default or created) -> requirement-based suite for the story -> test case work items
   *   (created once, with steps; "Tests" link to the story) -> explicitly added to the suite.
   * Duplicate prevention: a case that already has an Azure id is never created again, and an existing test case
   * with the same title linked to the story is reused instead of creating a new one.
   */
  async publish(input: { testCaseIds: number[]; planId?: number; planName?: string }, actor: string) {
    const ado = requireAdo(this.ctx);
    const cases = this.getMany(input.testCaseIds);
    if (cases.length !== input.testCaseIds.length) throw notFound('One or more test cases');
    const notApproved = cases.filter((c) => c.reviewStatus !== 'approved');
    if (notApproved.length) throw badRequest(`Only approved test cases can be published. Not approved: ${notApproved.map((c) => `AQA-${c.id}`).join(', ')}`);
    const storyIds = [...new Set(cases.map((c) => c.storyId))];
    if (storyIds.length !== 1) throw badRequest('Publish the test cases of one user story at a time.');
    const storyId = storyIds[0]!;
    const story = this.ctx.db.select().from(userStories).where(eq(userStories.id, storyId)).get();
    if (!story || story.source !== 'azure') throw badRequest(`User story ${storyId} was not retrieved from Azure DevOps (manual import); retrieve it from Azure DevOps before publishing.`);

    try {
      let planId = input.planId ?? this.ctx.config.azure.defaultTestPlanId ?? null;
      let plan;
      let planCreated = false;
      if (planId) plan = await ado.getTestPlan(planId);
      else {
        const name = (input.planName?.trim() || `US ${storyId} - ${story.title}`).slice(0, 250);
        plan = (await ado.listTestPlans()).find((p) => p.name === name);
        if (!plan) {
          plan = await ado.createTestPlan(name);
          planCreated = true;
        }
        planId = plan.id;
      }
      const { suite, created: suiteCreated } = await ado.getOrCreateRequirementSuite(plan, storyId);

      const outcome: { testCaseId: number; adoTestCaseId: number; action: 'created' | 'reused' | 'already-published' }[] = [];
      for (const tc of cases) {
        let adoId = tc.adoTestCaseId;
        let action: 'created' | 'reused' | 'already-published' = 'already-published';
        if (!adoId) {
          adoId = await ado.findTestCaseByTitle(storyId, tc.title);
          action = 'reused';
          if (!adoId) {
            adoId = await ado.createTestCase({
              storyId,
              title: tc.title,
              description: tc.description,
              preconditions: tc.preconditions,
              testData: tc.testData,
              steps: tc.steps,
              priority: tc.priority,
              tags: ['AQA', 'AI-Generated', `US${storyId}`, tc.testType, ...(tc.caseType !== 'All' ? [tc.caseType] : [])],
            });
            action = 'created';
          }
          this.ctx.db.update(testCases).set({ adoTestCaseId: adoId, updatedAt: nowIso() }).where(eq(testCases.id, tc.id)).run();
        }
        await ado.ensureTestsLink(adoId, storyId);
        this.upsertMapping(tc.id, storyId, { adoTestCaseId: adoId, adoPlanId: planId, adoSuiteId: suite.id });
        outcome.push({ testCaseId: tc.id, adoTestCaseId: adoId, action });
      }
      const added = await ado.addTestCasesToSuite(planId, suite.id, outcome.map((o) => o.adoTestCaseId));
      this.ctx.audit.record(actor, 'testcases.publish', 'user_story', storyId, { planId, planCreated, suiteId: suite.id, suiteCreated, outcome, addedToSuite: added });
      return { planId, planCreated, suiteId: suite.id, suiteCreated, testCases: outcome, addedToSuite: added };
    } catch (err) {
      if (err instanceof AzureDevOpsError) throw new AppError(err.message, err.code === 'WRITE_DISABLED' ? 403 : 502, `ADO_${err.code}`);
      throw err;
    }
  }

  upsertMapping(testCaseId: number, storyId: number, set: Partial<typeof testCaseMappings.$inferInsert>) {
    const existing = this.ctx.db.select().from(testCaseMappings).where(eq(testCaseMappings.testCaseId, testCaseId)).get();
    if (existing) this.ctx.db.update(testCaseMappings).set({ ...set, updatedAt: nowIso() }).where(eq(testCaseMappings.id, existing.id)).run();
    else this.ctx.db.insert(testCaseMappings).values({ testCaseId, storyId, ...set }).run();
  }

  mappings(storyId?: number) {
    const rows = storyId
      ? this.ctx.db.select().from(testCaseMappings).where(eq(testCaseMappings.storyId, storyId)).all()
      : this.ctx.db.select().from(testCaseMappings).all();
    return rows;
  }
}
