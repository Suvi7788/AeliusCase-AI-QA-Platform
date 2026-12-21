import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, beforeEach } from 'vitest';
import { buildStepsXml, htmlToText, parseStepsXml, parseWorkItemId } from '../src/azure-devops/format.js';
import { redact, registerSecret, clearRegisteredSecrets, containsKnownSecret, redactDeep } from '../src/security/redact.js';
import { resolveInside, PathGuardError } from '../src/security/paths.js';
import { loadConfig, publicConfig } from '../src/config.js';
import { bestMatches, classifySimilarity, stem } from '../src/agents/similarity.js';
import { analyzeStoryRules, splitCriteria } from '../src/agents/story-analyzer.js';
import { buildCoverageMatrix, detectDuplicates, generateTestCasesRules } from '../src/agents/test-generator.js';
import { validateScript } from '../src/agents/script-validator.js';
import { analyzeFailureRules, applyGuardrails, classifyByRules, type FailureInput } from '../src/agents/failure-analyzer.js';
import { fileTokens, finalizeScript, safeSpecFileName, scriptSkeleton, selectSourcesForPrompt } from '../src/agents/script-generator.js';
import { parsePlaywrightJson, testCaseIdOf, mapStatus } from '../src/regression/results.js';
import { parseSpec, parsePageObject, buildCatalog } from '../src/regression/catalog.js';
import { RegressionFramework, GENERATED_MARKER } from '../src/regression/framework.js';
import { ImpactAnalysis, type UserStory } from '@aqa/shared';
import { createFakeFramework } from './helpers/fake-framework.js';

const story = (over: Partial<UserStory> = {}): UserStory => ({
  id: 12345,
  type: 'User Story',
  title: 'Add character counter to case note description',
  description: 'As a paralegal I want to see how many characters remain. The note form should show a counter.',
  acceptanceCriteria: '- The note form shows a character counter\n- The description cannot exceed 2000 characters and an error is displayed\n- Saving a valid note creates it on the case',
  assignedTo: null,
  state: 'Active',
  priority: 2,
  tags: [],
  areaPath: null,
  iterationPath: null,
  url: null,
  parent: null,
  children: [],
  related: [],
  bugs: [],
  testCases: [],
  ...over,
});

describe('Azure DevOps formatting', () => {
  it('parses numeric and configured work item identifiers', () => {
    const p = ['US', 'AB#', '#'];
    expect(parseWorkItemId('12345', p)).toBe(12345);
    expect(parseWorkItemId('US12345', p)).toBe(12345);
    expect(parseWorkItemId('us-12345', p)).toBe(12345);
    expect(parseWorkItemId('AB#987', p)).toBe(987);
    expect(parseWorkItemId('#42', p)).toBe(42);
    expect(parseWorkItemId('https://dev.azure.com/o/p/_workitems/edit/777', p)).toBe(777);
    expect(parseWorkItemId('TASK12', p)).toBeNull();
    expect(parseWorkItemId('12abc', p)).toBeNull();
    expect(parseWorkItemId('0', p)).toBeNull();
  });

  it('converts Azure DevOps HTML to readable text', () => {
    expect(htmlToText('<div>Hello&nbsp;<b>world</b></div><ul><li>One</li><li>Two &amp; three</li></ul>')).toBe('Hello world\n\n- One\n- Two & three');
    expect(htmlToText(null)).toBe('');
  });

  it('round-trips test steps through the Microsoft.VSTS.TCM.Steps XML', () => {
    const steps = [
      { action: 'Open <case> & dashboard', expected: 'Dashboard "opens"' },
      { action: 'Click Save', expected: '' },
    ];
    const xml = buildStepsXml(steps);
    expect(xml).toContain('last="3"');
    expect(xml).toContain('type="ActionStep"');
    expect(parseStepsXml(xml)).toEqual(steps);
  });
});

describe('security', () => {
  beforeEach(() => clearRegisteredSecrets());

  it('redacts registered secrets and credential-shaped text', () => {
    registerSecret('my-very-secret-pat');
    const out = redact('pat my-very-secret-pat Authorization: Basic abcdefghijklmnopqrstuvwxyz== password=hunter22 https://u:p@host/x sk-ant-abcdefghijklmnop');
    expect(out).not.toContain('my-very-secret-pat');
    expect(out).not.toContain('hunter22');
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(out).not.toContain('u:p@');
    expect(out).not.toContain('sk-ant-abcdefghijklmnop');
    expect(containsKnownSecret('xx my-very-secret-pat')).toBe(true);
    expect(redactDeep({ token: 'abc', nested: ['password: x1'] })).toEqual({ token: '[REDACTED]', nested: ['password: [REDACTED]'] });
  });

  it('keeps file access inside its root', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aqa-guard-'));
    expect(resolveInside(root, 'a/b.txt')).toBe(path.join(root, 'a', 'b.txt'));
    for (const bad of ['../x', 'a/../../x', 'C:/Windows', '/etc/passwd', '%2e%2e/x', '~/x']) {
      expect(() => resolveInside(root, bad)).toThrow(PathGuardError);
    }
  });

  it('never exposes secrets in the public configuration', () => {
    const { config, secrets } = loadConfig({ AZURE_DEVOPS_ORG_URL: 'https://dev.azure.com/o/', AZURE_DEVOPS_PROJECT: 'P', AZURE_DEVOPS_PAT: 'pat-secret-value', ANTHROPIC_API_KEY: 'sk-ant-secret', APP_API_TOKEN: 'tok-secret' });
    const json = JSON.stringify(publicConfig(config, secrets));
    expect(json).not.toContain('pat-secret-value');
    expect(json).not.toContain('sk-ant-secret');
    expect(json).not.toContain('tok-secret');
    expect(config.azure.orgUrl).toBe('https://dev.azure.com/o');
    expect(config.azure.configured).toBe(true);
    expect(config.azure.writeEnabled).toBe(false); // read-only by default
    expect(config.ai.provider).toBe('anthropic'); // auto + key
    expect(loadConfig({}).config.ai.provider).toBe('mock');
    expect(loadConfig({}).config.azure.missing).toEqual(['AZURE_DEVOPS_ORG_URL', 'AZURE_DEVOPS_PROJECT', 'AZURE_DEVOPS_PAT']);
  });
});

describe('duplicate detection (similarity)', () => {
  it('stems consistently', () => {
    expect(stem('notes')).toBe(stem('note'));
    expect(stem('cases')).toBe(stem('case'));
    for (const w of ['saved', 'saving', 'saves']) expect(stem(w)).toBe(stem('save'));
    for (const w of ['created', 'creating', 'creates']) expect(stem(w)).toBe(stem('create'));
    expect(stem('class')).toBe('class');
  });

  it('matches by functional intent, not only by title', () => {
    const [m] = bestMatches(
      [{ ref: 'new', title: 'Case note longer than 2000 characters is rejected', body: 'Enter a 2001 character description and save. Validation message is shown, note is not saved.' }],
      [
        { ref: 'TC 1', title: 'Note length validation', body: 'Type 2001 characters in the note description and click save. Validation message shown and the note is not saved.' },
        { ref: 'TC 2', title: 'Create task from dashboard', body: 'Open task form, fill title, save. Task created.' },
      ],
    );
    expect(m!.ref).toBe('TC 1');
    expect(m!.score).toBeGreaterThan(0.55);
    expect(classifySimilarity(0.9)).toBe('duplicate');
    expect(classifySimilarity(0.6)).toBe('similar');
    expect(classifySimilarity(0.2)).toBe('new');
  });

  it('flags duplicates against existing Azure test cases and within the batch', () => {
    const gen = [
      { title: 'Create case note from the case dashboard', description: '', preconditions: [], testData: [], steps: [{ action: 'Open the case dashboard', expected: 'Dashboard opens' }, { action: 'Add a note with a description and save', expected: 'The note is listed' }], priority: 2, testType: 'Positive' as const, module: 'notes', caseType: 'All' as const, automationFeasibility: 'High' as const, feasibilityReason: '', coversCriteria: ['AC3'], overlapsExisting: [] },
      { title: 'Delete a task', description: '', preconditions: [], testData: [], steps: [{ action: 'Delete own task', expected: 'Task removed from list' }], priority: 3, testType: 'Positive' as const, module: 'tasks', caseType: 'All' as const, automationFeasibility: 'High' as const, feasibilityReason: '', coversCriteria: [], overlapsExisting: [] },
    ];
    const existing = [{ id: 300, title: 'Create case note from case dashboard', state: 'Ready', steps: [{ action: 'Open the case dashboard', expected: 'Dashboard opens' }, { action: 'Add a note with a description and save', expected: 'The note is listed' }], automationStatus: null, automatedTestName: null, areaPath: null, source: 'linked' as const }];
    const d = detectDuplicates(gen, existing, [], []);
    expect(d[0]!.status).toBe('duplicate');
    expect(d[0]!.matchedRef).toBe('TC 300');
    expect(d[1]!.status).toBe('new');
  });
});

describe('Agent 1/2 rule-based fallbacks', () => {
  it('splits acceptance criteria including Given/When/Then', () => {
    expect(splitCriteria('Given a case\nWhen I save\nThen it is saved\n- Second item')).toEqual(['Given a case When I save Then it is saved', 'Second item']);
    expect(splitCriteria('')).toEqual([]);
  });

  it('produces a schema-valid analysis without inventing requirements', () => {
    const a = analyzeStoryRules(story(), [], null);
    expect(ImpactAnalysis.safeParse(a).success).toBe(true);
    expect(a.acceptanceCriteria.map((x) => x.key)).toEqual(['AC1', 'AC2', 'AC3']);
    expect(a.assumptions[0]).toMatch(/MOCK/);
    expect(a.impactedCaseTypes[0]!.caseType).toBe('All');
    const empty = analyzeStoryRules(story({ acceptanceCriteria: '' }), [], null);
    expect(empty.acceptanceCriteria).toEqual([]);
    expect(empty.ambiguities.some((q) => /no acceptance criteria/i.test(q.question))).toBe(true);
  });

  it('generates cases for gaps and builds a coverage matrix', () => {
    const a = analyzeStoryRules(story(), [], null);
    const g = generateTestCasesRules(story(), a, 25);
    expect(g.testCases.length).toBeGreaterThanOrEqual(3);
    expect(g.testCases.some((t) => t.testType === 'Boundary')).toBe(true);
    const cases = g.testCases.map((t, i) => ({ id: i + 1, title: t.title, reviewStatus: i === 0 ? 'approved' : 'draft', coversCriteria: t.coversCriteria }));
    const m = buildCoverageMatrix(a, cases);
    expect(m.rows[0]!.covered).toBe(true);
    expect(m.rows[1]!.covered).toBe(false);
  });
});

describe('Agent 4: script finalisation and validation', () => {
  const fw = createFakeFramework();
  const catalog = buildCatalog(fw.root);
  const target = 'tests/regression/generated/US12345/note-counter.spec.js';
  const good = finalizeScript(
    `const { test, expect } = require('@playwright/test');
const { Menu } = require('../../../../pages/Menu');
const { NoteForm } = require('../../../../pages/components/NoteForm');
const noteData = require('../../../../data/noteData.json');
test.describe('[US12345] Counter', () => {
    test('[AQA-7] Counter shown @aqa @US12345', { annotation: [{ type: 'aqa-test-case', description: '7' }, { type: 'azure-test-case', description: 'pending' }] }, async ({ page }) => {
        await page.goto('/dashboard');
        const menu = new Menu(page);
        await menu.searchForCase(noteData.caseNo);
        const form = new NoteForm(page);
        await form.fillNoteForm('x');
        await expect(page.getByText('1999 characters left')).toBeVisible();
    });
});`,
    { storyId: 12345, testCases: [{ id: 7, adoTestCaseId: null, title: 't', description: '', preconditions: [], testData: [], steps: [], caseType: 'All', module: 'notes' }], provider: 'test', isMock: false },
  );

  it('accepts a script that reuses existing page objects', () => {
    expect(good.startsWith(`// ${GENERATED_MARKER}`)).toBe(true);
    const r = validateScript({ code: good, targetRelPath: target, repoRoot: fw.root, catalog, expectedTestCaseIds: [7] });
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('rejects unsafe or untraceable scripts', () => {
    const bad = good
      .replace("await page.goto('/dashboard');", "await page.goto('https://prod.example.com'); const p = process.env.TEST_PASSWORD; await menu.openEverything();")
      .replace("description: '7'", "description: '8'")
      .replace("require('../../../../pages/Menu')", "require('../../../../pages/Menu'); const cp = require('child_process'); test.only('x', () => {})");
    const r = validateScript({ code: bad, targetRelPath: target, repoRoot: fw.root, catalog, expectedTestCaseIds: [7] });
    const rules = r.issues.filter((i) => i.level === 'error').map((i) => i.rule);
    expect(r.ok).toBe(false);
    expect(rules).toEqual(expect.arrayContaining(['absolute-url', 'env-access', 'credentials', 'require-forbidden', 'only', 'traceability', 'unknown-method']));
  });

  it('flags missing modules, ESM and syntax errors', () => {
    const r = validateScript({ code: `// ${GENERATED_MARKER}\nimport x from 'y';\nconst a = require('../../../../pages/Nope');\nfunction (`, targetRelPath: target, repoRoot: fw.root, catalog, expectedTestCaseIds: [] });
    expect(r.issues.map((i) => i.rule)).toEqual(expect.arrayContaining(['syntax', 'module-system', 'require-missing', 'playwright-import']));
  });

  it('mock skeleton is valid but clearly incomplete', () => {
    const sk = scriptSkeleton(story(), [{ id: 3, adoTestCaseId: 501, title: "Counter's limit", description: '', preconditions: [], testData: [], steps: [{ action: 'a', expected: 'b' }], caseType: 'All', module: 'notes' }], target, catalog);
    const code = finalizeScript(sk.code, { storyId: 12345, testCases: [], provider: 'mock', isMock: true });
    const r = validateScript({ code, targetRelPath: target, repoRoot: fw.root, catalog, expectedTestCaseIds: [3] });
    expect(r.ok).toBe(true);
    expect(r.issues.map((i) => i.rule)).toEqual(expect.arrayContaining(['incomplete', 'todo']));
    expect(code).toContain('MOCK skeleton');
  });

  it('checks methods only on the page object itself, not on its properties', () => {
    const code = good.replace(
      "await page.goto('/dashboard');",
      "await page.goto('/dashboard'); const list = new NoteForm(page).records; await list.expectListed('x'); const nf = new NoteForm(page); await nf.records.expectListed('x'); await nf.nope();",
    );
    const errors = validateScript({ code, targetRelPath: target, repoRoot: fw.root, catalog, expectedTestCaseIds: [7] }).issues.filter((i) => i.rule === 'unknown-method');
    expect(errors.map((e) => e.message)).toEqual(['NoteForm.nope() does not exist in pages/components/NoteForm.js.']);
  });

  it('does not flag variable names as destructive operations', () => {
    const code = good.replace("await page.goto('/dashboard');", "await page.goto('/dashboard'); const truncated = []; const deleteAllowed = true;");
    expect(validateScript({ code, targetRelPath: target, repoRoot: fw.root, catalog, expectedTestCaseIds: [7] }).issues.map((i) => i.rule)).not.toContain('destructive');
    const bad = good.replace("await page.goto('/dashboard');", "await page.goto('/dashboard'); await api.truncateTable('x');");
    expect(validateScript({ code: bad, targetRelPath: target, repoRoot: fw.root, catalog, expectedTestCaseIds: [7] }).issues.map((i) => i.rule)).toContain('destructive');
  });

  it('selects setup utilities, config and form page objects as generation context', () => {
    expect(fileTokens('tests/utils/noteSetup.js')).toEqual(expect.arrayContaining([stem('note'), stem('setup')]));
    const tc = { id: 1, adoTestCaseId: null, title: 'Create note from case options', description: '', preconditions: [], testData: [], steps: [{ action: 'Open case options and compose a note', expected: 'Note saved' }], caseType: 'All', module: 'notes' };
    const files = selectSourcesForPrompt(catalog, [tc], (rel) => fs.readFileSync(path.join(fw.root, rel), 'utf8')).map((s) => s.file);
    expect(files).toEqual(expect.arrayContaining(['pages/Menu.js', 'pages/components/NoteForm.js', 'tests/utils/noteSetup.js']));
    expect(catalog.configFiles).toEqual(expect.arrayContaining(['config/caseTypeProfiles.js', 'config/routes.js']));
  });

  it('sanitises spec file names', () => {
    expect(safeSpecFileName('../../evil name.spec.ts', 5)).toBe('evil-name.spec.js');
    expect(safeSpecFileName('', 5)).toBe('us5-regression.spec.js');
  });
});

describe('regression framework adapter', () => {
  it('parses specs and page objects statically', () => {
    expect(parseSpec("test.describe('A', () => { test('B @smoke', async () => {}); test.skip('C', () => {}); });").tests.map((t) => t.title)).toEqual(['B @smoke', 'C']);
    expect(parsePageObject('class X {\n    async go(a, b) {\n    }\n}\nmodule.exports = { X };').methods).toEqual(['go(a, b)']);
  });

  it('builds a catalogue of the framework', () => {
    const fw = createFakeFramework();
    const c = buildCatalog(fw.root);
    expect(c.moduleSystem).toBe('commonjs');
    expect(c.pageObjects.map((p) => p.file)).toEqual(expect.arrayContaining(['pages/Menu.js', 'pages/components/NoteForm.js']));
    expect(c.caseTypeProfiles[0]!.label).toBe('WCAB');
    expect(c.environments).toEqual(expect.arrayContaining(['uat', 'prod']));
    expect(c.utilities[0]!.exports).toEqual(['noteTracker']);
  });

  it('allows execution only on an allow-listed, non-production UAT host', () => {
    const fw = createFakeFramework();
    const base = { projectPath: fw.root, generatedDir: 'tests/regression/generated', allowPromotion: true, allowedEnvs: ['uat'], uatAllowedHosts: [] as string[], productionHostPatterns: ['prod', 'production', 'live'], analyzerProvider: null, executionTimeoutMs: 60_000, video: 'pack' as const, screenshot: 'pack' as const, trace: 'pack' as const, retries: null };
    expect(() => new RegressionFramework(base).assertEnvironmentAllowed('uat')).toThrow(/UAT_ALLOWED_HOSTS is empty/);
    expect(() => new RegressionFramework({ ...base, uatAllowedHosts: ['other.example'] }).assertEnvironmentAllowed('uat')).toThrow(/not listed/);
    expect(new RegressionFramework({ ...base, uatAllowedHosts: ['uat.aeliuscase.example'] }).assertEnvironmentAllowed('UAT')).toEqual({ env: 'uat', host: 'uat.aeliuscase.example' });
    expect(() => new RegressionFramework({ ...base, allowedEnvs: ['uat', 'prod'], uatAllowedHosts: ['app.aeliuscase.example'] }).assertEnvironmentAllowed('prod')).toThrow(/production/);
    const prodHost = createFakeFramework({ baseUrl: 'https://prod.aeliuscase.example' });
    expect(() => new RegressionFramework({ ...base, projectPath: prodHost.root, uatAllowedHosts: ['prod.aeliuscase.example'] }).assertEnvironmentAllowed('uat')).toThrow(/production pattern/);
    // TEST_PASSWORD of the framework is registered for redaction once read.
    expect(redact('x SuperSecret!Pass123 y')).not.toContain('SuperSecret!Pass123');
  });

  it('promotes only platform-generated scripts and never overwrites foreign files', () => {
    const fw = createFakeFramework();
    const cfg = { projectPath: fw.root, generatedDir: 'tests/regression/generated', allowPromotion: false, allowedEnvs: ['uat'], uatAllowedHosts: [], productionHostPatterns: ['prod'], analyzerProvider: null, executionTimeoutMs: 60_000, video: 'pack' as const, screenshot: 'pack' as const, trace: 'pack' as const, retries: null };
    const rel = new RegressionFramework(cfg).targetRelPath(1, 'a.spec.js');
    expect(rel).toBe('tests/regression/generated/US1/a.spec.js');
    expect(() => new RegressionFramework(cfg).promote(rel, `// ${GENERATED_MARKER}\n`, null)).toThrow(/disabled/);
    const on = new RegressionFramework({ ...cfg, allowPromotion: true });
    expect(() => on.promote(rel, 'no marker', null)).toThrow(/marker/);
    expect(on.promote(rel, `// ${GENERATED_MARKER}\nv1`, null).overwritten).toBe(false);
    expect(on.promote(rel, `// ${GENERATED_MARKER}\nv2`, null).overwritten).toBe(true);
    fs.writeFileSync(path.join(fw.root, 'tests/regression/generated/US1/b.spec.js'), 'hand written');
    expect(() => on.promote('tests/regression/generated/US1/b.spec.js', `// ${GENERATED_MARKER}\n`, null)).toThrow(/not generated by the platform/);
    expect(() => on.targetRelPath(1, '../x.spec.js')).toThrow();
  });
});

describe('results processing', () => {
  it('maps Playwright outcomes to execution statuses', () => {
    expect(mapStatus('expected', 'passed')).toBe('Passed');
    expect(mapStatus('flaky', 'passed')).toBe('Passed');
    expect(mapStatus('unexpected', 'timedOut')).toBe('Failed');
    expect(mapStatus('unexpected', 'interrupted')).toBe('Not Run');
    expect(mapStatus('skipped', 'skipped')).toBe('Skipped');
  });

  it('parses a Playwright JSON report with evidence and traceability', () => {
    const json = {
      suites: [
        {
          title: 'regression/generated/US1/a.spec.js',
          file: 'regression/generated/US1/a.spec.js',
          specs: [],
          suites: [
            {
              title: '[US1] Story',
              specs: [
                {
                  title: '[AQA-4] Thing @aqa',
                  file: 'regression/generated/US1/a.spec.js',
                  id: 'abc',
                  tags: ['@aqa'],
                  tests: [{ status: 'unexpected', annotations: [{ type: 'aqa-test-case', description: '4' }], results: [{ status: 'failed', duration: 50, error: { message: '\u001b[31mExpected 1\u001b[39m password=abc123' }, attachments: [{ name: 'screenshot', contentType: 'image/png', path: '/x/s.png' }, { name: 'trace', contentType: 'application/zip', path: '/x/trace.zip' }] }] }],
                },
              ],
            },
          ],
        },
      ],
      errors: [],
      stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0, duration: 50 },
    };
    const r = parsePlaywrightJson(JSON.stringify(json));
    expect(r.results).toHaveLength(1);
    const t = r.results[0]!;
    expect(t.title).toBe('[US1] Story › [AQA-4] Thing @aqa');
    expect(t.file).toBe('tests/regression/generated/US1/a.spec.js');
    expect(t.status).toBe('Failed');
    expect(t.errorMessage).toBe('Expected 1 password=[REDACTED]');
    expect(t.attachments.map((a) => a.kind)).toEqual(['screenshot', 'trace']);
    expect(testCaseIdOf(t)).toBe(4);
    expect(testCaseIdOf({ annotations: [], title: 'x @AQA-9', tags: [] })).toBe(9);
  });
});

describe('Agent 6: failure classification and guardrails', () => {
  const base: FailureInput = { title: 't', file: null, errorMessage: null, errorStack: null, stdout: null, analyzer: null, testCase: null, scriptExcerpt: null, traceSummary: null, environment: 'uat', storyId: 1 };
  const cat = (msg: string) => analyzeFailureRules({ ...base, errorMessage: msg }).category;

  it('classifies common failure signatures into the eight categories', () => {
    expect(cat("TypeError: menu.openX is not a function")).toBe('Automation Script Failure');
    expect(cat('page.goto: net::ERR_CONNECTION_REFUSED at https://uat')).toBe('Environment Failure');
    expect(cat('Expected URL /dashboard, received https://uat/login?returnUrl=x')).toBe('Authentication Failure');
    expect(cat("locator.click: Timeout 5000ms exceeded.\n  - waiting for getByRole('button', { name: 'Save' })")).toBe('Locator Failure');
    expect(cat('Test timeout of 100000ms exceeded.')).toBe('Timeout');
    expect(cat('requireCaseNo: AUTOMATION-PI is not provisioned for env')).toBe('Test Data Failure');
    expect(cat('something odd happened')).toBe('Unknown Failure');
  });

  it('never calls a failure an application defect without strong evidence', () => {
    // An assertion mismatch alone is only 0.5 confidence: downgraded to Unknown, no bug draft.
    const weak = analyzeFailureRules({ ...base, errorMessage: 'expect(locator).toHaveText(expected) failed\nExpected: "A"\nReceived: "B"' });
    expect(weak.category).toBe('Unknown Failure');
    expect(weak.bugDraft).toBeNull();
    // A confident AI verdict with evidence keeps the category and gets a bug draft.
    const strong = applyGuardrails({ whatHappened: 'Save failed', failedStep: 'Step 1: Save', expectedBehaviour: 'Saved', actualBehaviour: 'HTTP 500', inconclusive: false, investigationSteps: [], category: 'Application Defect', confidence: 0.9, rootCause: 'Server returned 500 on save', evidence: ['POST /api/CaseNote 500'], recommendedAction: '', proposedScriptFix: { file: 'x', description: 'y', suggestedCode: 'z' }, bugDraft: null }, { ...base, testCase: { id: 1, title: 'Save note', steps: [{ action: 'Save', expected: 'Saved' }] } });
    expect(strong.category).toBe('Application Defect');
    expect(strong.bugDraft?.reproSteps).toEqual(['Save']);
    expect(strong.proposedScriptFix).toBeNull();
  });

  it('uses the regression framework analyzer verdict when it is real and confident', () => {
    const r = analyzeFailureRules({ ...base, errorMessage: 'weird', analyzer: { category: 'ENVIRONMENT_ISSUE', confidence: 82, rootCause: 'UAT down', recommendation: null, isMock: false } });
    expect(r.category).toBe('Environment Failure');
    expect(classifyByRules({ ...base, errorMessage: 'locator.fill: Timeout 3000ms exceeded waiting for locator' }).hits.map((h) => h.category)).not.toContain('Timeout');
  });
});

describe('page snapshot sanitising', () => {
  it('masks personal-data patterns, redacts secrets and trims around the failure', async () => {
    const { sanitizePageSnapshot, focusTermsFromError } = await import('../src/security/snapshot.js');
    registerSecret('topsecretvalue123');
    const filler = Array.from({ length: 400 }, (_, i) => `- generic [ref=e${i}]: filler line ${i}`).join('\n');
    const snap = `${filler}\n- table:\n  - columnheader "Case"\n  - cell "SSN 123-45-6789 tel (555) 123-4567 mail a.b@example.com token topsecretvalue123"\n  - cell "(last view: 12/16/2026 06:40 AM)"\n- link "https://uat.example.com/dashboard/case-overview/42?x=1"\n${filler}`;
    const focus = focusTermsFromError("Locator: getByRole('columnheader').filter({ hasText: /Last View/i })");
    expect(focus).toEqual(['Last View']);
    const out = sanitizePageSnapshot(snap, { focus, maxChars: 2000 });
    expect(out).toContain('(last view: 12/16/2026 06:40 AM)');
    expect(out).toContain('columnheader "Case"');
    expect(out).toContain('/dashboard/case-overview/42');
    for (const leaked of ['123-45-6789', '(555) 123-4567', 'a.b@example.com', 'topsecretvalue123', 'uat.example.com']) expect(out).not.toContain(leaked);
    expect(out.length).toBeLessThan(2200);
  });
});

// ---------------------------------------------------------------- execution history calculations
import { currentStatus, historicalStats, positions, resolutions, runCounts, runStatus, type HistRow } from '../src/history/calc.js';
import { automationIdOf, fileTitleKey } from '../src/history/identity.js';

describe('execution history calculations', () => {
  let n = 0;
  const row = (testId: number, status: string, opts: Partial<HistRow> = {}): HistRow => {
    n++;
    return { resultId: n, executionId: n, testId, status, timedOut: false, executedAt: `2026-12-16T10:${String(n).padStart(2, '0')}:00.000Z`, excluded: false, ...opts };
  };

  it('repeated executions: failed, failed, passed -> latest Passed, two historical failures, one test', () => {
    n = 0;
    const rows = [row(1, 'Failed'), row(1, 'Failed'), row(1, 'Passed')];
    const p = positions(rows).get(1)!;
    expect(positions(rows).size).toBe(1);
    expect(p.latest?.outcome).toBe('Passed');
    expect(p.lastValid?.outcome).toBe('Passed');
    expect(p).toMatchObject({ executions: 3, failures: 2, passes: 1 });
    const h = historicalStats(rows, 3);
    expect(h).toMatchObject({ executionAttempts: 3, passes: 1, failures: 2, failureRate: 66.7, testRuns: 3 });
    const c = currentStatus(positions(rows).values());
    expect(c).toMatchObject({ tests: 1, passed: 1, failed: 0, passPercent: 100, resolvedAfterFailure: 1 });
    const res = resolutions(rows);
    expect(res.get(1)?.resultId).toBe(3);
    expect(res.get(2)?.resultId).toBe(3);
    expect(res.has(3)).toBe(false);
  });

  it('orders by execution time, not by insertion', () => {
    n = 0;
    const late = row(1, 'Failed', { executedAt: '2026-12-16T12:00:00.000Z' });
    const early = row(1, 'Passed', { executedAt: '2026-12-16T09:00:00.000Z' });
    expect(positions([late, early]).get(1)!.latest?.resultId).toBe(late.resultId);
  });

  it('reports time-outs separately from failures', () => {
    n = 0;
    const rows = [row(1, 'Failed', { timedOut: true }), row(2, 'Failed'), row(3, 'Passed')];
    expect(historicalStats(rows, 1)).toMatchObject({ failures: 1, timedOut: 1, passes: 1, failureRate: 66.7 });
    expect(currentStatus(positions(rows).values())).toMatchObject({ tests: 3, timedOut: 1, failed: 1, passed: 1, passPercent: 33.3 });
    expect(runCounts(rows)).toMatchObject({ total: 3, failed: 1, timedOut: 1, passed: 1 });
  });

  it('Blocked and Not Run: latest execution differs from the last valid execution', () => {
    n = 0;
    const rows = [row(1, 'Passed'), row(1, 'Blocked'), row(2, 'Failed'), row(2, 'Not Run'), row(3, 'Not Run')];
    const pos = positions(rows);
    expect(pos.get(1)!.latest?.outcome).toBe('Blocked');
    expect(pos.get(1)!.lastValid?.outcome).toBe('Passed');
    expect(pos.get(2)!.latest?.outcome).toBe('Not Run');
    expect(pos.get(2)!.lastValid?.outcome).toBe('Failed');
    expect(pos.get(3)!.lastValid).toBeNull();
    expect(pos.get(2)!.executions).toBe(1); // Not Run is not an execution
    const c = currentStatus(pos.values());
    expect(c).toMatchObject({ tests: 3, blocked: 1, notRun: 2, passed: 0, lastValid: { passed: 1, failed: 1, timedOut: 0, none: 1 } });
    const h = historicalStats(rows, 5);
    expect(h).toMatchObject({ executionAttempts: 3, blocked: 1, notRun: 2, passes: 1, failures: 1, failureRate: 50 });
    // Skipped is shown as the latest outcome but is not a valid result
    n = 0;
    const s = positions([row(9, 'Passed'), row(9, 'Skipped')]).get(9)!;
    expect([s.latest?.outcome, s.lastValid?.outcome]).toEqual(['Skipped', 'Passed']);
  });

  it('exclusions are ignored by both perspectives, counted separately, and revocation restores the position', () => {
    n = 0;
    const rows = [row(1, 'Failed'), row(1, 'Passed')];
    const excluded = rows.map((r, i) => (i === 1 ? { ...r, excluded: true } : r));
    const p = positions(excluded).get(1)!;
    expect(p.latest?.outcome).toBe('Failed');
    expect(p.excluded).toBe(1);
    expect(historicalStats(excluded, 2)).toMatchObject({ executionAttempts: 1, passes: 0, failures: 1, excluded: 1 });
    expect(resolutions(excluded).size).toBe(0); // an excluded pass does not resolve a failure
    expect(runCounts(excluded)).toMatchObject({ total: 2, failed: 1, passed: 0, excluded: 1 });
    // revoked: the record counts again
    expect(positions(rows).get(1)!.latest?.outcome).toBe('Passed');
    // a test whose every record is excluded is shown as "only excluded", never dropped
    const all = rows.map((r) => ({ ...r, excluded: true }));
    expect(currentStatus(positions(all).values())).toMatchObject({ tests: 0, onlyExcluded: 1 });
  });

  it('derives the run status', () => {
    const c = (o: Partial<ReturnType<typeof runCounts>>) => ({ total: 1, passed: 0, failed: 0, timedOut: 0, skipped: 0, blocked: 0, notRun: 0, excluded: 0, ...o });
    expect(runStatus('completed', c({ passed: 2 }))).toBe('Passed');
    expect(runStatus('completed', c({ passed: 1, timedOut: 1 }))).toBe('Failed');
    expect(runStatus('completed', c({ passed: 1, notRun: 1 }))).toBe('Incomplete');
    expect(runStatus('failed', c({ blocked: 2 }))).toBe('Blocked');
    expect(runStatus('pending_approval', c({}))).toBe('Pending approval');
    expect(runStatus('cancelled', c({}))).toBe('Cancelled');
  });

  it('reads persistent automation ids and normalises file + title keys', () => {
    expect(automationIdOf({ annotations: [{ type: 'test-id', description: 'NOTE-DEL-01' }] })).toBe('NOTE-DEL-01');
    expect(automationIdOf({ tags: ['@smoke', '@TID:note-del-01'] })).toBe('note-del-01');
    expect(automationIdOf({ title: 'Delete note @TID-abc_1 @smoke' })).toBe('abc_1');
    expect(automationIdOf({ annotations: [{ type: 'aqa-test-case', description: '3' }], tags: ['@smoke'] })).toBeNull();
    expect(fileTitleKey('tests\\Case\\a.spec.js', 'Delete  Note ›Tile')).toBe('tests/case/a.spec.js|delete note › tile');
  });
});

import { analysisPriority } from '../src/services/failures.js';
describe('AI analysis review priority', () => {
  it('uses the bug draft severity, then the test case priority, then Medium', () => {
    expect(analysisPriority('1 - Critical', 3)).toBe('Critical');
    expect(analysisPriority('2 - High', null)).toBe('High');
    expect(analysisPriority('4 - Low', 1)).toBe('Low');
    expect(analysisPriority(null, 1)).toBe('High');
    expect(analysisPriority(null, 2)).toBe('Medium');
    expect(analysisPriority(null, 4)).toBe('Low');
    expect(analysisPriority(null, null)).toBe('Medium');
  });
});

describe('bug repro steps: one simple action per line', async () => {
  const { splitStep, reproStepsFor, FAIL_MARK } = await import('../src/services/repro-steps.js');
  it('splits a compound step at then / and / commas that start a new action, and paths at ">"', () => {
    expect(splitStep('Session A: from the AeliusCase dashboard, open AQA-MOVE-SRC > Docs, open Move to Different Case on the test document, then select AQA-MOVE-TGT and click Move Document')).toEqual([
      'Session A: Go to the AeliusCase dashboard',
      'Session A: Open AQA-MOVE-SRC',
      'Session A: Open Docs',
      'Session A: Open Move to Different Case on the test document',
      'Session A: Select AQA-MOVE-TGT',
      'Session A: Click Move Document',
    ]);
  });
  it('keeps lists that are not new actions, splits sentences and repairs shortened clauses', () => {
    expect(splitStep('Check that Type, Category and Note are kept')).toEqual(['Check that Type, Category and Note are kept']);
    expect(splitStep('Search for and click AUTO-TGT, then click Move Document')).toEqual(['Search for AUTO-TGT', 'Click AUTO-TGT', 'Click Move Document']);
    expect(splitStep('Open the injury details of SRC, then of TGT')).toEqual(['Open the injury details of SRC', 'Open the injury details of TGT']);
    expect(splitStep('Open X > Docs. Click ··· on the document and choose Move')).toEqual(['Open X', 'Open Docs', 'Click ··· on the document', 'Choose Move']);
    expect(splitStep('Move the document to TGT through ··· > Move > Confirm Move')).toEqual(['Click ··· (to move the document to TGT)', 'Click Move', 'Click Confirm Move']);
  });
  it('leaves out teardown and repeat-the-steps housekeeping', () => {
    expect(splitStep('Click Cancel. Teardown: delete the test document')).toEqual(['Click Cancel']);
    expect(splitStep('Teardown: delete the document. Repeat the steps for the next case type')).toEqual([]);
  });
  it('lists preconditions first and marks only the last action of the failed step', () => {
    const steps = [{ stepNo: 1, action: 'Open A > Docs' }, { stepNo: 2, action: 'Select B and click Move' }, { stepNo: 3, action: 'Click Confirm' }];
    expect(reproStepsFor(['Logged in'], steps, 2)).toEqual(['Precondition: Logged in', 'Open A', 'Open Docs', 'Select B', `Click Move  ${FAIL_MARK}`]);
    expect(reproStepsFor([], steps, null)).toHaveLength(5);
  });
});

describe('bug severity matches the Azure DevOps process', async () => {
  const { matchAllowed } = await import('../src/services/failures.js');
  const allowed = ['1 - Critical', '2 - Major', '3 - Moderate', '4 - Minor'];
  it('keeps an allowed value, maps by number otherwise, and refuses an unknown one', () => {
    expect(matchAllowed('2 - Major', allowed, 'Severity')).toBe('2 - Major');
    expect(matchAllowed('3 - Medium', allowed, 'Severity')).toBe('3 - Moderate');
    expect(matchAllowed('4 - Low', allowed, 'Severity')).toBe('4 - Minor');
    expect(() => matchAllowed('9 - Unknown', allowed, 'Severity')).toThrow(/Choose one of: 1 - Critical/);
    expect(matchAllowed('3 - Medium', [], 'Severity')).toBe('3 - Medium');
  });
});
