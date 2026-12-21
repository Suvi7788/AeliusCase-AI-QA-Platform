import { and, desc, eq, isNull, inArray } from 'drizzle-orm';
import type { ExistingTestCase, GeneratedTestCase, ImpactAnalysis, UserStory } from '@aqa/shared';
import type { AppContext } from '../context.js';
import { requireAdo } from '../context.js';
import { schema } from '../db/client.js';
import { parseWorkItemId } from '../azure-devops/format.js';
import { AzureDevOpsError } from '../azure-devops/client.js';
import { runStoryAnalyzer } from '../agents/story-analyzer.js';
import { buildCoverageMatrix, detectDuplicates, runTestGenerator, type PriorCase } from '../agents/test-generator.js';
import { keywordsOf } from '../agents/similarity.js';
import { badRequest, notFound, AppError, conflict } from './errors.js';
import { hashContent, nowIso, toTestCaseDto } from './mappers.js';
import type { FrameworkCatalog } from '../regression/catalog.js';

const { userStories, impactAnalyses, requirements, testCases, testSteps } = schema;

/** User Story workflow: retrieval (Azure DevOps, read-only), analysis (Agent 1), generation (Agent 2). */
export class StoryService {
  constructor(private readonly ctx: AppContext) {}

  parseId(input: string): number {
    const id = parseWorkItemId(input, this.ctx.config.azure.workItemPrefixes);
    if (!id) throw badRequest(`"${input}" is not a work item ID. Use a number or a configured prefix (${this.ctx.config.azure.workItemPrefixes.join(', ')}), e.g. US12345.`);
    return id;
  }

  /** Retrieves the story and its existing coverage from Azure DevOps and stores a snapshot. */
  async retrieve(input: string, actor: string) {
    const id = this.parseId(input);
    const ado = requireAdo(this.ctx);
    let story: UserStory;
    let existing: ExistingTestCase[];
    try {
      story = await ado.getUserStory(id);
      existing = await ado.getExistingTestCases(story, { searchKeywords: keywordsOf(story.title) });
    } catch (err) {
      if (err instanceof AzureDevOpsError) {
        const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN' ? 502 : 502;
        throw new AppError(err.message, status, `ADO_${err.code}`);
      }
      throw err;
    }
    if (!/user story|product backlog item|requirement|feature|bug/i.test(story.type)) {
      throw badRequest(`Work item ${id} is a "${story.type}", not a User Story.`);
    }
    this.save(story, existing, 'azure');
    this.ctx.audit.record(actor, 'story.retrieve', 'user_story', id, { source: 'azure', existingTestCases: existing.length });
    return this.detail(id);
  }

  /**
   * Imports a story entered by hand (for use while Azure DevOps is not reachable). Marked source "manual" and
   * never published to Azure DevOps under that id unless the id is real and retrieved later.
   */
  importManual(input: { id: number; title: string; description: string; acceptanceCriteria: string }, actor: string) {
    const story: UserStory = {
      id: input.id,
      type: 'User Story',
      title: input.title,
      description: input.description,
      acceptanceCriteria: input.acceptanceCriteria,
      assignedTo: null,
      state: null,
      priority: null,
      tags: [],
      areaPath: null,
      iterationPath: null,
      url: null,
      parent: null,
      children: [],
      related: [],
      bugs: [],
      testCases: [],
    };
    const current = this.ctx.db.select().from(userStories).where(eq(userStories.id, input.id)).get();
    if (current && current.source === 'azure') throw conflict(`Story ${input.id} was retrieved from Azure DevOps; it cannot be overwritten by a manual import.`);
    this.save(story, [], 'manual');
    this.ctx.audit.record(actor, 'story.import_manual', 'user_story', input.id, { title: input.title });
    return this.detail(input.id);
  }

  private save(story: UserStory, existing: ExistingTestCase[], source: 'azure' | 'manual') {
    const values = {
      id: story.id,
      type: story.type,
      title: story.title,
      description: story.description,
      acceptanceCriteria: story.acceptanceCriteria,
      assignedTo: story.assignedTo,
      state: story.state,
      priority: story.priority,
      tags: story.tags,
      areaPath: story.areaPath,
      iterationPath: story.iterationPath,
      url: story.url,
      relations: { parent: story.parent, children: story.children, related: story.related, bugs: story.bugs, testCases: story.testCases },
      existingTestCases: existing,
      source,
      fetchedAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.ctx.db.insert(userStories).values(values).onConflictDoUpdate({ target: userStories.id, set: values }).run();
  }

  getStory(id: number): { story: UserStory; existing: ExistingTestCase[]; source: string; fetchedAt: string } {
    const row = this.ctx.db.select().from(userStories).where(eq(userStories.id, id)).get();
    if (!row) throw notFound(`User story ${id} (retrieve it first)`);
    const rel = row.relations as any;
    return {
      story: {
        id: row.id,
        type: row.type,
        title: row.title,
        description: row.description,
        acceptanceCriteria: row.acceptanceCriteria,
        assignedTo: row.assignedTo,
        state: row.state,
        priority: row.priority,
        tags: row.tags,
        areaPath: row.areaPath,
        iterationPath: row.iterationPath,
        url: row.url,
        parent: rel.parent ?? null,
        children: rel.children ?? [],
        related: rel.related ?? [],
        bugs: rel.bugs ?? [],
        testCases: rel.testCases ?? [],
      },
      existing: row.existingTestCases as ExistingTestCase[],
      source: row.source,
      fetchedAt: row.fetchedAt,
    };
  }

  latestAnalysis(storyId: number) {
    return this.ctx.db.select().from(impactAnalyses).where(eq(impactAnalyses.storyId, storyId)).orderBy(desc(impactAnalyses.version)).limit(1).get() ?? null;
  }

  private catalogOrNull(): FrameworkCatalog | null {
    try {
      return this.ctx.framework.catalog();
    } catch {
      return null;
    }
  }

  /** AGENT 1: impact analysis. Every run is kept as a new version. */
  async analyze(storyId: number, actor: string) {
    const { story, existing } = this.getStory(storyId);
    const res = await runStoryAnalyzer(this.ctx.runner, { story, existing, catalog: this.catalogOrNull(), actor });
    const prev = this.latestAnalysis(storyId);
    const version = (prev?.version ?? 0) + 1;
    const analysis = res.output;
    this.ctx.db.transaction((tx) => {
      const row = tx
        .insert(impactAnalyses)
        .values({ storyId, version, analysis, provider: res.provider, model: res.model, isMock: res.isMock, createdBy: actor })
        .returning({ id: impactAnalyses.id })
        .get();
      const reqs = [
        ...analysis.acceptanceCriteria.map((a) => ({ key: a.key, kind: 'acceptance_criterion', text: a.text, source: 'acceptance_criteria' })),
        ...analysis.functionalRequirements.map((f) => ({ key: f.key, kind: 'functional_requirement', text: f.text, source: f.source })),
      ];
      if (reqs.length) tx.insert(requirements).values(reqs.map((r) => ({ ...r, storyId, analysisId: row.id }))).run();
    });
    this.ctx.audit.record(actor, 'story.analyze', 'user_story', storyId, { version, provider: res.provider, isMock: res.isMock });
    return this.detail(storyId);
  }

  /** AGENT 2: generate regression test cases for gaps, then mark duplicates. Saved as drafts for review. */
  async generate(storyId: number, actor: string, maxCases = 25) {
    const { story, existing } = this.getStory(storyId);
    const latest = this.latestAnalysis(storyId);
    if (!latest) throw badRequest('Analyse the user story before generating test cases.');
    const analysis = latest.analysis as ImpactAnalysis;
    const catalog = this.catalogOrNull();
    const automatedDocs = (catalog?.specs ?? []).flatMap((s) => s.tests.map((t) => ({ ref: `${s.file} › ${t.title}`, title: t.title, body: s.describes.join(' ') })));
    const priorRows = this.ctx.db
      .select()
      .from(testCases)
      .where(and(eq(testCases.storyId, storyId), isNull(testCases.deletedAt)))
      .all()
      .filter((r) => r.reviewStatus !== 'rejected');
    const priorSteps = priorRows.length ? this.ctx.db.select().from(testSteps).where(inArray(testSteps.testCaseId, priorRows.map((r) => r.id))).all() : [];
    const prior: PriorCase[] = priorRows.map((r) => ({
      ref: `AQA-${r.id}`,
      title: r.title,
      steps: priorSteps.filter((s) => s.testCaseId === r.id).sort((a, b) => a.stepNo - b.stepNo).map((s) => ({ action: s.action, expected: s.expected })),
    }));

    // Keep the prompt focused: the automated specs most related to the story.
    const relevantAutomated = automatedDocs
      .filter((d) => keywordsOf(`${story.title} ${analysis.impactedModules.map((m) => m.module).join(' ')}`, 8).some((k) => d.ref.toLowerCase().includes(k.slice(0, 5))))
      .slice(0, 120)
      .map((d) => d.ref);

    const res = await runTestGenerator(this.ctx.runner, { story, analysis, existing, automated: relevantAutomated, prior, actor, maxCases });
    const generated = res.output.testCases;
    const dupes = detectDuplicates(generated, existing, automatedDocs, prior);
    const batch = `gen-${Date.now()}`;
    const created: number[] = [];
    this.ctx.db.transaction((tx) => {
      generated.forEach((g, i) => {
        const d = dupes[i]!;
        const row = tx
          .insert(testCases)
          .values({
            storyId,
            analysisId: latest.id,
            generationBatch: batch,
            origin: 'generated',
            title: g.title,
            description: g.description,
            preconditions: g.preconditions,
            testData: g.testData,
            priority: g.priority,
            testType: g.testType,
            module: g.module,
            caseType: g.caseType,
            automationFeasibility: g.automationFeasibility,
            feasibilityReason: g.feasibilityReason,
            automationStatus: g.automationFeasibility === 'Not Feasible' ? 'Not Automated' : 'Planned',
            reviewStatus: 'draft',
            coversCriteria: g.coversCriteria,
            duplicateStatus: d.status,
            duplicateOf: d.matchedRef,
            duplicateReason: d.reason,
            similarity: d.score,
            contentHash: hashContent(g.title, g.steps),
          })
          .returning({ id: testCases.id })
          .get();
        tx.insert(testSteps).values(g.steps.map((s, n) => ({ testCaseId: row.id, stepNo: n + 1, action: s.action, expected: s.expected }))).run();
        created.push(row.id);
      });
    });
    this.ctx.audit.record(actor, 'testcases.generate', 'user_story', storyId, {
      batch,
      created: created.length,
      duplicates: dupes.filter((d) => d.status === 'duplicate').length,
      similar: dupes.filter((d) => d.status === 'similar').length,
      reusedExisting: res.output.reusedExisting.length,
      provider: res.provider,
      isMock: res.isMock,
    });
    return {
      ...this.detail(storyId),
      generation: { batch, createdIds: created, reusedExisting: res.output.reusedExisting, notGenerated: res.output.notGenerated, provider: res.provider, isMock: res.isMock },
    };
  }

  /**
   * Existing coverage of a story for duplicate checks: its non-rejected test cases (with steps), the automated specs of
   * the regression pack, and the Azure DevOps test cases already linked to it.
   */
  coverageContext(storyId: number) {
    const { existing } = this.getStory(storyId);
    const catalog = this.catalogOrNull();
    const automatedDocs = (catalog?.specs ?? []).flatMap((s) => s.tests.map((t) => ({ ref: `${s.file} › ${t.title}`, title: t.title, body: s.describes.join(' ') })));
    const priorRows = this.ctx.db.select().from(testCases).where(and(eq(testCases.storyId, storyId), isNull(testCases.deletedAt))).all().filter((r) => r.reviewStatus !== 'rejected');
    const priorSteps = priorRows.length ? this.ctx.db.select().from(testSteps).where(inArray(testSteps.testCaseId, priorRows.map((r) => r.id))).all() : [];
    const prior: PriorCase[] = priorRows.map((r) => ({
      ref: `AQA-${r.id}`,
      title: r.title,
      steps: priorSteps.filter((s) => s.testCaseId === r.id).sort((a, b) => a.stepNo - b.stepNo).map((s) => ({ action: s.action, expected: s.expected })),
    }));
    return { existing, automatedDocs, prior };
  }

  /** How a proposed test case compares with the story's existing coverage (duplicate / similar / new), without saving it. */
  checkDuplicate(storyId: number, g: GeneratedTestCase) {
    const { existing, automatedDocs, prior } = this.coverageContext(storyId);
    return detectDuplicates([g], existing, automatedDocs, prior)[0]!;
  }

  /**
   * Saves ONE test case (e.g. proposed by the AI QA Assistant and confirmed by QA) as a DRAFT: it still needs approval
   * in Test Case Management like every generated case. Duplicates of existing coverage are flagged, not blocked.
   */
  createTestCase(storyId: number, g: GeneratedTestCase, actor: string, origin: 'assistant' | 'manual' = 'assistant') {
    this.getStory(storyId); // must exist
    const d = this.checkDuplicate(storyId, g);
    const latest = this.latestAnalysis(storyId);
    const id = this.ctx.db.transaction((tx) => {
      const row = tx
        .insert(testCases)
        .values({
          storyId,
          analysisId: latest?.id ?? null,
          generationBatch: `${origin}-${Date.now()}`,
          origin,
          title: g.title,
          description: g.description,
          preconditions: g.preconditions,
          testData: g.testData,
          priority: g.priority,
          testType: g.testType,
          module: g.module,
          caseType: g.caseType,
          automationFeasibility: g.automationFeasibility,
          feasibilityReason: g.feasibilityReason,
          automationStatus: g.automationFeasibility === 'Not Feasible' ? 'Not Automated' : 'Planned',
          reviewStatus: 'draft',
          coversCriteria: g.coversCriteria,
          duplicateStatus: d.status,
          duplicateOf: d.matchedRef,
          duplicateReason: d.reason,
          similarity: d.score,
          contentHash: hashContent(g.title, g.steps),
        })
        .returning({ id: testCases.id })
        .get();
      tx.insert(testSteps).values(g.steps.map((s, n) => ({ testCaseId: row.id, stepNo: n + 1, action: s.action, expected: s.expected }))).run();
      return row.id;
    });
    this.ctx.audit.record(actor, 'testcase.create', 'test_case', id, { storyId, origin, duplicateStatus: d.status, duplicateOf: d.matchedRef });
    return { id, duplicate: d };
  }

  listStories() {
    const stories = this.ctx.db.select().from(userStories).orderBy(desc(userStories.updatedAt)).all();
    const counts = this.ctx.db.select({ storyId: testCases.storyId, reviewStatus: testCases.reviewStatus }).from(testCases).where(isNull(testCases.deletedAt)).all();
    return stories.map((s) => ({
      id: s.id,
      title: s.title,
      state: s.state,
      source: s.source,
      fetchedAt: s.fetchedAt,
      testCases: counts.filter((c) => c.storyId === s.id).length,
      approved: counts.filter((c) => c.storyId === s.id && c.reviewStatus === 'approved').length,
      analysed: Boolean(this.latestAnalysis(s.id)),
    }));
  }

  /** Everything the User Story Testing page shows. */
  detail(storyId: number) {
    const { story, existing, source, fetchedAt } = this.getStory(storyId);
    const latest = this.latestAnalysis(storyId);
    const versions = this.ctx.db
      .select({ id: impactAnalyses.id, version: impactAnalyses.version, provider: impactAnalyses.provider, isMock: impactAnalyses.isMock, createdAt: impactAnalyses.createdAt, createdBy: impactAnalyses.createdBy })
      .from(impactAnalyses)
      .where(eq(impactAnalyses.storyId, storyId))
      .orderBy(desc(impactAnalyses.version))
      .all();
    const rows = this.ctx.db.select().from(testCases).where(and(eq(testCases.storyId, storyId), isNull(testCases.deletedAt))).orderBy(testCases.id).all();
    const steps = rows.length ? this.ctx.db.select().from(testSteps).where(inArray(testSteps.testCaseId, rows.map((r) => r.id))).all() : [];
    const cases = rows.map((r) => toTestCaseDto(r, steps.filter((s) => s.testCaseId === r.id)));
    return {
      story,
      source,
      fetchedAt,
      existingTestCases: existing,
      analysis: latest
        ? { id: latest.id, version: latest.version, provider: latest.provider, model: latest.model, isMock: latest.isMock, createdAt: latest.createdAt, data: latest.analysis as ImpactAnalysis }
        : null,
      analysisVersions: versions,
      testCases: cases,
      coverage: latest ? buildCoverageMatrix(latest.analysis as ImpactAnalysis, cases) : null,
    };
  }
}
