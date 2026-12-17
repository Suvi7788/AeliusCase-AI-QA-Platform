import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { desc, eq, inArray } from 'drizzle-orm';
import type { ScriptValidationReport } from '@aqa/shared';
import type { AppContext } from '../context.js';
import { requireAdo } from '../context.js';
import { schema } from '../db/client.js';
import { finalizeScript, scriptBody, runScriptGenerator, safeSpecFileName, selectSourcesForPrompt, type ExecutionFeedback, type ScriptTestCase } from '../agents/script-generator.js';
import { isInsideDir } from '../regression/results.js';
import { sanitizePageSnapshot, focusTermsFromError } from '../security/snapshot.js';
import { domEvidence, domTermsFromError } from '../regression/trace.js';
import { redact } from '../security/redact.js';
import { validateScript } from '../agents/script-validator.js';
import { RegressionError, sha256 } from '../regression/framework.js';
import { AzureDevOpsError } from '../azure-devops/client.js';
import { resolveInside } from '../security/paths.js';
import { AppError, badRequest, conflict, notFound } from './errors.js';
import { nowIso, toScriptDto } from './mappers.js';
import type { TestCaseService } from './test-cases.js';
import type { StoryService } from './stories.js';

const { automationScripts, testCases, testCaseMappings, executionResults, attachments } = schema;

export class AutomationService {
  constructor(
    private readonly ctx: AppContext,
    private readonly cases: TestCaseService,
    private readonly stories: StoryService,
  ) {}

  list(storyId?: number) {
    const q = this.ctx.db.select().from(automationScripts);
    const rows = (storyId ? q.where(eq(automationScripts.storyId, storyId)) : q).orderBy(desc(automationScripts.id)).all();
    return rows.map(toScriptDto);
  }

  get(id: number) {
    const row = this.ctx.db.select().from(automationScripts).where(eq(automationScripts.id, id)).get();
    if (!row) throw notFound(`Script ${id}`);
    return row;
  }

  private wrapRegression<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      if (err instanceof RegressionError) {
        const status = err.code === 'NOT_CONFIGURED' || err.code === 'NOT_FOUND' ? 503 : err.code === 'PROMOTION_DISABLED' || err.code === 'OVERWRITE_REFUSED' || err.code === 'ENV_BLOCKED' ? 403 : 400;
        throw new AppError(err.message, status, `REGRESSION_${err.code}`);
      }
      throw err;
    }
  }

  /** AGENT 4: generate one spec for the given approved test cases of one story; stage and validate it. */
  /**
   * Feedback from UAT for regeneration: the latest script covering these cases, the errors of their most recent
   * failed results, and (only with AI_SEND_PAGE_SNAPSHOTS=true) a sanitised page snapshot of one failure.
   */
  private executionFeedback(testCaseIds: number[]): ExecutionFeedback {
    const failed = this.ctx.db
      .select()
      .from(executionResults)
      .where(inArray(executionResults.testCaseId, testCaseIds))
      .orderBy(desc(executionResults.id))
      .all()
      .filter((r) => r.status === 'Failed');
    const latestPerCase = new Map<number, (typeof failed)[number]>();
    for (const r of failed) if (r.testCaseId !== null && !latestPerCase.has(r.testCaseId)) latestPerCase.set(r.testCaseId, r);
    if (!latestPerCase.size) throw badRequest('There are no failed UAT results for these test cases to learn from. Run them first, or generate without feedback.');
    const failures = [...latestPerCase.values()].map((r) => ({ testCaseId: r.testCaseId, title: r.title, error: redact(r.errorMessage ?? '(no error message)').slice(0, 1500) }));
    let pageSnapshot: string | null = null;
    if (this.ctx.config.ai.sendPageSnapshots) {
      for (const r of latestPerCase.values()) {
        const ec = this.ctx.db.select().from(attachments).where(eq(attachments.executionResultId, r.id)).all().find((a) => !a.deletedAt && (a.kind === 'page-snapshot' || a.name === 'error-context'));
        if (ec && this.ctx.evidence.exists(ec.relPath)) {
          pageSnapshot = sanitizePageSnapshot(this.ctx.evidence.readBuffer(ec.relPath).toString('utf8'), { focus: focusTermsFromError(r.errorMessage), maxChars: 16_000 });
          break;
        }
      }
    }
    // DOM elements matching each failure (tag, class, inline style) from the failed attempts' traces: shows the real
    // structure and styling the previous version got wrong. Page content, so only with AI_SEND_PAGE_SNAPSHOTS=true.
    if (this.ctx.config.ai.sendPageSnapshots) {
      const dom: string[] = [];
      for (const r of latestPerCase.values()) {
        const tr = this.ctx.db.select().from(attachments).where(eq(attachments.executionResultId, r.id)).all().find((a) => !a.deletedAt && a.kind === 'trace');
        const local = tr && this.ctx.evidence.exists(tr.relPath) ? this.ctx.evidence.localPath(tr.relPath) : null;
        if (!local) continue;
        try {
          const found = domEvidence(local, domTermsFromError(r.errorMessage), 2);
          if (found.length) dom.push(`AQA-${r.testCaseId}:\n${found.map((x) => `  ${x}`).join('\n')}`);
        } catch {
          /* unreadable trace */
        }
      }
      if (dom.length) pageSnapshot = `${pageSnapshot ?? ''}\n\nDOM elements matching the failures (from the traces, with inline styles):\n${dom.join('\n')}`.trim();
    }
    const scripts = this.ctx.db.select().from(automationScripts).orderBy(desc(automationScripts.id)).all();
    const previous = scripts.find((s) => s.testCaseIds.some((id) => testCaseIds.includes(id)) && (s.status === 'promoted' || s.status === 'validated')) ?? null;
    return { previousCode: previous ? previous.code.slice(0, 60_000) : null, failures, pageSnapshot };
  }

  async generate(testCaseIds: number[], actor: string, opts: { useExecutionFeedback?: boolean } = {}) {
    const cases = this.cases.getMany(testCaseIds);
    if (cases.length !== testCaseIds.length) throw notFound('One or more test cases');
    const unapproved = cases.filter((c) => c.reviewStatus !== 'approved');
    if (unapproved.length) throw badRequest(`Scripts are generated only for approved test cases. Not approved: ${unapproved.map((c) => `AQA-${c.id}`).join(', ')}`);
    const notFeasible = cases.filter((c) => c.automationFeasibility === 'Not Feasible');
    if (notFeasible.length) throw badRequest(`Not feasible for automation: ${notFeasible.map((c) => `AQA-${c.id}`).join(', ')}`);
    const storyIds = [...new Set(cases.map((c) => c.storyId))];
    if (storyIds.length !== 1) throw badRequest('Generate scripts for one user story at a time.');
    const storyId = storyIds[0]!;
    const { story } = this.stories.getStory(storyId);
    const catalog = this.wrapRegression(() => this.ctx.framework.catalog());

    const provisionalName = `us${storyId}-regression.spec.js`;
    const provisionalTarget = this.wrapRegression(() => this.ctx.framework.targetRelPath(storyId, provisionalName));
    const scriptCases: ScriptTestCase[] = cases.map((c) => ({
      id: c.id,
      adoTestCaseId: c.adoTestCaseId,
      title: c.title,
      description: c.description,
      preconditions: c.preconditions,
      testData: c.testData,
      steps: c.steps,
      caseType: c.caseType,
      module: c.module,
    }));
    const sources = selectSourcesForPrompt(catalog, scriptCases, (rel) => this.ctx.framework.readSource(rel));
    const feedback = opts.useExecutionFeedback ? this.executionFeedback(testCaseIds) : null;
    const res = await runScriptGenerator(this.ctx.runner, { story, testCases: scriptCases, catalog, sources, targetRelPath: provisionalTarget, actor, feedback });

    const fileName = safeSpecFileName(res.output.fileName, storyId);
    const targetPath = this.wrapRegression(() => this.ctx.framework.targetRelPath(storyId, fileName));
    const code = finalizeScript(res.output.code, { storyId, testCases: scriptCases, provider: res.provider, isMock: res.isMock });
    const stagedRel = `US${storyId}/${fileName.replace(/\.spec\.js$/, '')}.v${Date.now()}.spec.js`;
    const stagedAbs = resolveInside(this.ctx.config.stagingDir, stagedRel);
    fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
    fs.writeFileSync(stagedAbs, code, 'utf8');

    const validation = validateScript({ code, targetRelPath: targetPath, repoRoot: this.ctx.config.regression.projectPath, catalog, expectedTestCaseIds: testCaseIds });
    const row = this.ctx.db
      .insert(automationScripts)
      .values({
        storyId,
        fileName,
        stagedPath: stagedRel,
        targetPath,
        code,
        codeHash: sha256(code),
        status: validation.ok ? 'validated' : 'validation_failed',
        testCaseIds,
        validation,
        generationNotes: { reusedModules: res.output.reusedModules, assumptions: res.output.assumptions, manualSteps: res.output.manualSteps, sources: sources.map((s) => s.file) },
        provider: res.provider,
        isMock: res.isMock,
        createdBy: actor,
      })
      .returning()
      .get();
    // Older staged versions for the same target are superseded (kept for history).
    const older = this.ctx.db.select().from(automationScripts).where(eq(automationScripts.targetPath, targetPath)).all().filter((s) => s.id !== row.id && ['staged', 'validated', 'validation_failed'].includes(s.status));
    for (const o of older) this.ctx.db.update(automationScripts).set({ status: 'rejected', supersededBy: row.id }).where(eq(automationScripts.id, o.id)).run();

    // A case that already runs from a promoted script keeps that status and mapping until the new version is promoted.
    for (const c of cases) {
      if (c.automationStatus === 'Automated') continue;
      this.ctx.db.update(testCases).set({ automationStatus: validation.ok ? 'Script Validated' : 'Script Generated', updatedAt: nowIso() }).where(eq(testCases.id, c.id)).run();
      this.cases.upsertMapping(c.id, storyId, { scriptId: row.id, scriptPath: targetPath });
    }
    this.ctx.audit.record(actor, 'script.generate', 'automation_script', row.id, { storyId, testCaseIds, fileName, valid: validation.ok, provider: res.provider, isMock: res.isMock, usedExecutionFeedback: Boolean(feedback), pageSnapshotSent: Boolean(feedback?.pageSnapshot) });
    return { ...toScriptDto(row), notes: row.generationNotes };
  }

  async revalidate(id: number, actor: string) {
    const row = this.get(id);
    const catalog = this.wrapRegression(() => this.ctx.framework.catalog(true));
    const validation = validateScript({ code: row.code, targetRelPath: row.targetPath, repoRoot: this.ctx.config.regression.projectPath, catalog, expectedTestCaseIds: row.testCaseIds });
    const status = row.status === 'promoted' || row.status === 'rejected' ? row.status : validation.ok ? 'validated' : 'validation_failed';
    this.ctx.db.update(automationScripts).set({ validation, status }).where(eq(automationScripts.id, id)).run();
    if (status === 'validated' || status === 'validation_failed') {
      for (const c of this.cases.getMany(row.testCaseIds)) {
        if (c.automationStatus === 'Automated') continue;
        this.ctx.db.update(testCases).set({ automationStatus: validation.ok ? 'Script Validated' : 'Script Generated', updatedAt: nowIso() }).where(eq(testCases.id, c.id)).run();
      }
    }
    if (status === 'promoted') await this.recordListing(id);
    this.ctx.audit.record(actor, 'script.validate', 'automation_script', id, { ok: validation.ok });
    return toScriptDto(this.get(id));
  }

  /**
   * QA revision of a script (e.g. applying a proposed fix): saved as a NEW staged version attributed to the reviewer,
   * validated like a generated script, and promoted only through the normal approval. The edited version is never
   * written to the regression pack directly.
   */
  revise(id: number, code: string, actor: string, comment?: string) {
    const base = this.get(id);
    if (!code.trim()) throw badRequest('The revised code is empty.');
    const cases = this.cases.getMany(base.testCaseIds);
    const scriptCases: ScriptTestCase[] = cases.map((c) => ({ id: c.id, adoTestCaseId: c.adoTestCaseId, title: c.title, description: c.description, preconditions: c.preconditions, testData: c.testData, steps: c.steps, caseType: c.caseType, module: c.module }));
    const finalCode = finalizeScript(code, { storyId: base.storyId, testCases: scriptCases, provider: `QA revision of script #${id} by ${actor}`, isMock: false });
    if (scriptBody(finalCode) === scriptBody(base.code)) throw badRequest('The revision is identical to the current version.');
    const stagedRel = `US${base.storyId}/${base.fileName.replace(/\.spec\.js$/, '')}.v${Date.now()}.spec.js`;
    const stagedAbs = resolveInside(this.ctx.config.stagingDir, stagedRel);
    fs.mkdirSync(path.dirname(stagedAbs), { recursive: true });
    fs.writeFileSync(stagedAbs, finalCode, 'utf8');
    const catalog = this.wrapRegression(() => this.ctx.framework.catalog(true));
    const validation = validateScript({ code: finalCode, targetRelPath: base.targetPath, repoRoot: this.ctx.config.regression.projectPath, catalog, expectedTestCaseIds: base.testCaseIds });
    const row = this.ctx.db
      .insert(automationScripts)
      .values({
        storyId: base.storyId,
        fileName: base.fileName,
        stagedPath: stagedRel,
        targetPath: base.targetPath,
        code: finalCode,
        codeHash: sha256(finalCode),
        status: validation.ok ? 'validated' : 'validation_failed',
        testCaseIds: base.testCaseIds,
        validation,
        generationNotes: { revisedFrom: id, comment: comment ?? null, revisedBy: actor },
        provider: 'qa-revision',
        isMock: false,
        createdBy: actor,
      })
      .returning()
      .get();
    for (const o of this.ctx.db.select().from(automationScripts).where(eq(automationScripts.targetPath, base.targetPath)).all()) {
      if (o.id !== row.id && ['staged', 'validated', 'validation_failed'].includes(o.status)) this.ctx.db.update(automationScripts).set({ status: 'rejected', supersededBy: row.id }).where(eq(automationScripts.id, o.id)).run();
    }
    this.ctx.audit.record(actor, 'script.revise', 'automation_script', row.id, { revisedFrom: id, valid: validation.ok, comment });
    return toScriptDto(row);
  }

  reject(id: number, actor: string, comment?: string) {
    const row = this.get(id);
    if (row.status === 'promoted') throw conflict('A promoted script cannot be rejected here; remove it from the regression project through its normal review.');
    this.ctx.db.update(automationScripts).set({ status: 'rejected' }).where(eq(automationScripts.id, id)).run();
    this.ctx.audit.record(actor, 'script.reject', 'automation_script', id, { comment });
    return toScriptDto(this.get(id));
  }

  /**
   * Lists a promoted script with Playwright (proves it loads; global setup does not run) and records the result:
   * listed titles on the script, Playwright test ids in the mapping registry, and Automated status per test case.
   */
  private async recordListing(id: number) {
    const row = this.get(id);
    const list = await this.ctx.framework.listTests([row.targetPath], this.ctx.config.regression.allowedEnvs[0] ?? 'uat');
    const validation = { ...((row.validation as ScriptValidationReport) ?? { ok: true, issues: [], checkedAt: nowIso() }), listedTests: list.titles, listNote: list.ok ? `Playwright lists ${list.titles.length} test(s).` : `Playwright could not list the script: ${list.error ?? 'unknown error'}` };
    this.ctx.db.update(automationScripts).set({ validation }).where(eq(automationScripts.id, id)).run();
    for (const tcId of row.testCaseIds) {
      const title = list.titles.find((t) => t.includes(`[AQA-${tcId}]`)) ?? null;
      this.cases.upsertMapping(tcId, row.storyId, { scriptId: id, scriptPath: row.targetPath, playwrightTestId: title ? `${row.targetPath} › ${title}` : null });
      this.ctx.db.update(testCases).set({ automationStatus: list.ok && title ? 'Automated' : 'Script Validated', updatedAt: nowIso() }).where(eq(testCases.id, tcId)).run();
    }
    return list;
  }

  /**
   * Approval gate for script changes to the regression framework: copies the validated script from staging
   * into REGRESSION_GENERATED_DIR, then asks Playwright to list it (proves it loads) and records the mapping.
   */
  async promote(id: number, actor: string, comment?: string) {
    const row = this.get(id);
    if (row.status !== 'validated') throw badRequest(`Only validated scripts can be promoted (status: ${row.status}). Re-validate or regenerate it.`);
    const linked = this.cases.getMany(row.testCaseIds);
    const notApproved = linked.filter((c) => c.reviewStatus !== 'approved');
    if (notApproved.length || linked.length !== row.testCaseIds.length) {
      throw badRequest(`All test cases of the script must still be approved (changed since: ${notApproved.map((c) => `AQA-${c.id}`).join(', ') || 'deleted cases'}).`);
    }
    const previous = this.ctx.db.select().from(automationScripts).where(eq(automationScripts.targetPath, row.targetPath)).all().filter((s) => s.status === 'promoted' && s.id !== id);
    const prevHash = previous.sort((a, b) => b.id - a.id)[0]?.codeHash ?? null;
    const { overwritten } = this.wrapRegression(() => this.ctx.framework.promote(row.targetPath, row.code, prevHash));

    this.ctx.db.update(automationScripts).set({ status: 'promoted', promotedAt: nowIso(), approvedBy: actor }).where(eq(automationScripts.id, id)).run();
    for (const p of previous) this.ctx.db.update(automationScripts).set({ status: 'rejected', supersededBy: id }).where(eq(automationScripts.id, p.id)).run();
    const list = await this.recordListing(id);

    this.ctx.audit.record(actor, 'script.promote', 'automation_script', id, { targetPath: row.targetPath, overwritten, listed: list.titles.length, listOk: list.ok, comment });
    return { ...toScriptDto(this.get(id)), overwritten, listOk: list.ok };
  }

  /**
   * Associates promoted scripts with their Azure DevOps test cases (AutomatedTestName/Storage/Id/Type). Separate
   * from publishing results. Requires the case to be published to Azure DevOps first.
   */
  async associate(id: number, actor: string) {
    const ado = requireAdo(this.ctx);
    const row = this.get(id);
    if (row.status !== 'promoted') throw badRequest('Only promoted scripts can be associated with Azure DevOps test cases.');
    const mappings = this.ctx.db.select().from(testCaseMappings).where(inArray(testCaseMappings.testCaseId, row.testCaseIds)).all();
    const results: { testCaseId: number; adoTestCaseId: number | null; associated: boolean; reason?: string }[] = [];
    for (const tcId of row.testCaseIds) {
      const m = mappings.find((x) => x.testCaseId === tcId);
      if (!m?.adoTestCaseId) {
        results.push({ testCaseId: tcId, adoTestCaseId: null, associated: false, reason: 'Not published to Azure DevOps yet' });
        continue;
      }
      if (!m.playwrightTestId) {
        results.push({ testCaseId: tcId, adoTestCaseId: m.adoTestCaseId, associated: false, reason: 'Playwright did not list this test' });
        continue;
      }
      const guid = m.automatedTestGuid ?? crypto.randomUUID();
      try {
        await ado.associateAutomation(m.adoTestCaseId, {
          automatedTestName: m.playwrightTestId,
          automatedTestStorage: row.targetPath,
          automatedTestId: guid,
          automatedTestType: 'Playwright',
        });
      } catch (err) {
        if (err instanceof AzureDevOpsError) throw new AppError(err.message, err.code === 'WRITE_DISABLED' ? 403 : 502, `ADO_${err.code}`);
        throw err;
      }
      this.ctx.db.update(testCaseMappings).set({ automatedTestGuid: guid, automationAssociatedAt: nowIso(), updatedAt: nowIso() }).where(eq(testCaseMappings.id, m.id)).run();
      results.push({ testCaseId: tcId, adoTestCaseId: m.adoTestCaseId, associated: true });
    }
    this.ctx.audit.record(actor, 'script.associate_ado', 'automation_script', id, { results });
    return results;
  }

  /** The mapping registry: Azure test case <-> story <-> script <-> Playwright test. */
  registry(storyId?: number) {
    const mappings = this.cases.mappings(storyId);
    const caseRows = mappings.length ? this.cases.getMany(mappings.map((m) => m.testCaseId)) : [];
    return mappings.map((m) => {
      const tc = caseRows.find((c) => c.id === m.testCaseId);
      return {
        testCaseId: m.testCaseId,
        title: tc?.title ?? '(deleted)',
        storyId: m.storyId,
        adoTestCaseId: m.adoTestCaseId,
        adoPlanId: m.adoPlanId,
        adoSuiteId: m.adoSuiteId,
        scriptId: m.scriptId,
        script: m.scriptPath,
        playwrightTest: m.playwrightTestId,
        automationStatus: tc?.automationStatus ?? null,
        adoAutomationAssociated: Boolean(m.automationAssociatedAt),
      };
    });
  }
}
