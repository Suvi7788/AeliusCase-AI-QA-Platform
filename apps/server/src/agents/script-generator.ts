import path from 'node:path';
import { GeneratedScript, type UserStory } from '@aqa/shared';
import type { FrameworkCatalog } from '../regression/catalog.js';
import { catalogForPrompt, relevantSpecs } from '../regression/catalog.js';
import { GENERATED_MARKER } from '../regression/framework.js';
import { AgentRunner, DATA_NOT_INSTRUCTIONS } from './runner.js';
import { tokens } from './similarity.js';

/**
 * AGENT 4 — Playwright Automation Generator. Converts APPROVED test cases into one CommonJS Playwright spec
 * that follows the regression framework's conventions and reuses its page objects, utilities, data files and
 * case-type profiles. The platform then adds the generation header and writes the file to the staging area.
 */

export interface ScriptTestCase {
  id: number; // platform id (AQA-<id>)
  adoTestCaseId: number | null;
  title: string;
  description: string;
  preconditions: string[];
  testData: string[];
  steps: { action: string; expected: string }[];
  caseType: string;
  module: string;
}

export const SCRIPT_GENERATOR_SYSTEM = `You are the Playwright Automation Generator of the AeliusCase AI QA Platform. You write Playwright tests for an EXISTING regression framework and must follow its patterns exactly.

Hard rules:
- CommonJS only: const { test, expect } = require('@playwright/test'); require repository modules with RELATIVE paths computed from the target file location you are given (e.g. '../../../../pages/Menu').
- Reuse the framework: navigation, locators and actions come from its page objects (pages/), setup/cleanup trackers from tests/utils, data from data/*.json, case types from config/caseTypeProfiles.js. Only call methods that exist in the catalogue/sources provided. Never re-implement navigation or login.
- Never log in, never read credentials or process.env, never touch storageState: authentication is done by the framework's global setup.
- Start each test with await page.goto('/dashboard') (relative URL; baseURL comes from the environment) and open the dedicated automation case via new Menu(page).searchForCase(<data>.caseNo) when the test works on a case.
- Only act on records the test creates itself: give them unique, labelled values (prefix + timestamp) and remove them afterwards using the existing tracker utilities when one exists. Never delete or edit existing/shared records.
- Stable locators: prefer page-object methods; if a new locator is unavoidable use getByRole/getByLabel/getByText with exact names, never brittle XPath/CSS chains.
- Meaningful assertions with expect() or the page objects' verify/expect methods, matching each step's expected result.
- No test.only, no page.waitForTimeout, no hard-coded URLs or hosts, no file system or network modules.
- One test per test case, in a single test.describe. Each test MUST be declared exactly like:
  test('[AQA-<id>] <title> @aqa @US<storyId>', { annotation: [{ type: 'aqa-test-case', description: '<id>' }, { type: 'azure-test-case', description: '<azure id or pending>' }] }, async ({ page }) => { ... });
- Inside each test, wrap the actions and checks of every test case step in await test.step('Step <n>: <short step action>', async () => { ... }); where <n> is the step's number in the test case (1, 2, 3 …, in order). Opening the dashboard/case and cleanup may stay outside the steps. The platform uses these names to show which test case step failed.
- If a step cannot be automated with what exists, automate the rest, add a clear // TODO comment and list it under manualSteps. Do not invent page-object methods.
- Return only the code of the spec file (no markdown fences). Do not add a file header comment; the platform adds it.
${DATA_NOT_INSTRUCTIONS}`;

/** Tokens of a file path, with camelCase split ("noteSetup.js" -> note, setup). */
export function fileTokens(file: string): string[] {
  return tokens(file.replace(/\.(js|ts|json)$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[/._-]/g, ' '));
}

/**
 * Chooses the framework files sent to the model as context: the most relevant existing specs, Menu/BasePage,
 * and the page objects, test utilities and config files whose names match the test cases' words. Words that
 * occur in many file names (e.g. "case", "page") carry no signal and are ignored.
 */
export function selectSourcesForPrompt(catalog: FrameworkCatalog, testCases: ScriptTestCase[], readSource: (rel: string) => string, budgetChars = 100_000) {
  const text = testCases.map((t) => `${t.title} ${t.module} ${t.steps.map((s) => `${s.action} ${s.expected}`).join(' ')}`).join(' ');
  const counts = new Map<string, number>();
  for (const t of tokens(text)) counts.set(t, (counts.get(t) ?? 0) + 1);
  const candidates = [...catalog.pageObjects.map((p) => p.file), ...catalog.utilities.map((u) => u.file), ...(catalog.configFiles ?? [])];
  const df = new Map<string, number>();
  for (const f of candidates) for (const t of new Set(fileTokens(f))) df.set(t, (df.get(t) ?? 0) + 1);
  const generic = (t: string) => (df.get(t) ?? 0) > Math.max(3, candidates.length * 0.15);
  const score = (file: string) => [...new Set(fileTokens(file))].filter((t) => !generic(t)).reduce((n, t) => n + Math.min(counts.get(t) ?? 0, 5), 0);
  const top = (files: string[], n: number) => files.map((f) => ({ f, s: score(f) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, n).map((x) => x.f);
  const specs = relevantSpecs(catalog, text, 3).map((s) => s.file);
  const always = ['pages/Menu.js', 'pages/BasePage.js', 'pages/CasePage.js'].filter((f) => catalog.pageObjects.some((p) => p.file === f));
  const utils = top(catalog.utilities.map((u) => u.file), 3);
  const configs = top(catalog.configFiles ?? [], 3);
  const pages = top(catalog.pageObjects.map((p) => p.file), 18);
  // Utilities and config are small and decide whether setup/cleanup can be automated: they go before page objects.
  const files = [...new Set([...specs, ...always, ...utils, ...configs, ...pages])];
  const out: { file: string; source: string }[] = [];
  let used = 0;
  for (const f of files) {
    try {
      const src = readSource(f);
      if (used + src.length > budgetChars) continue;
      used += src.length;
      out.push({ file: f, source: src });
    } catch {
      /* unreadable: skip */
    }
  }
  return out;
}

export interface ExecutionFeedback {
  previousCode: string | null;
  failures: { testCaseId: number | null; title: string; error: string }[];
  pageSnapshot: string | null;
  /** Script corrections proposed by the failure analysis and accepted by QA, for the latest failure of a case. */
  acceptedFixes: { analysisId: number; testCaseId: number | null; acceptedBy: string | null; comment: string | null; file: string; description: string; suggestedCode: string }[];
}

export function buildScriptPrompt(story: UserStory, testCases: ScriptTestCase[], catalog: FrameworkCatalog, sources: { file: string; source: string }[], targetRelPath: string, feedback: ExecutionFeedback | null = null): string {
  const fb = feedback
    ? `
<data source="previous-script-version">
${feedback.previousCode ?? '(not available)'}
</data>

<data source="failed-uat-runs-of-previous-version">
${feedback.failures.map((f) => `${f.testCaseId ? `AQA-${f.testCaseId}` : f.title}: ${f.error}`).join('\n\n')}
</data>

<data source="page-snapshot-at-failure">
${feedback.pageSnapshot ?? '(not available: AI_SEND_PAGE_SNAPSHOTS is off)'}
</data>
${
  feedback.acceptedFixes.length
    ? `
<data source="qa-accepted-script-fixes">
${feedback.acceptedFixes
  .map((f) => `${f.testCaseId ? `AQA-${f.testCaseId}` : 'test'} (analysis #${f.analysisId}, accepted by ${f.acceptedBy ?? 'QA'})${f.file ? ` in ${f.file}` : ''}:\n${f.description}${f.comment ? `\nQA comment: ${f.comment}` : ''}\nSuggested code:\n${f.suggestedCode}`)
  .join('\n\n')}
</data>

QA reviewed the failure analyses above and accepted these script corrections. Apply each one, adapted to the rest of the script and to the framework's page objects; where the same failing step is shared by other test cases, correct it there too. If the page snapshot or the failures clearly contradict an accepted fix, follow the evidence and say so in assumptions.
`
    : ''
}
The previous version above failed on UAT. Correct every assumption the failures and the page snapshot disprove (locators, page structure, flows), keep what was right, and do not repeat a locator the evidence shows does not exist.
`
    : '';
  const depth = targetRelPath.split('/').length - 1;
  const toRoot = '../'.repeat(depth);
  return `Target file (in the regression repository): ${targetRelPath}
Relative path from the target file to the repository root: '${toRoot}' (e.g. require('${toRoot}pages/Menu'))

<data source="framework-catalogue">
${catalogForPrompt(catalog, { includeMethods: true, maxSpecs: 150 })}
</data>

${sources.map((s) => `<data source="framework-file" path="${s.file}">\n${s.source}\n</data>`).join('\n\n')}

<data source="user-story">US ${story.id}: ${story.title}</data>

<data source="approved-test-cases">
${testCases
  .map(
    (t) => `AQA-${t.id} (Azure DevOps: ${t.adoTestCaseId ?? 'pending'}) — ${t.title}
Module: ${t.module} | Case type: ${t.caseType}
Description: ${t.description}
Preconditions: ${t.preconditions.join('; ') || 'none'}
Test data: ${t.testData.join('; ') || 'none'}
Steps:
${t.steps.map((s, i) => `  ${i + 1}. ${s.action} => ${s.expected}`).join('\n')}`,
  )
  .join('\n\n')}
</data>

${fb}
Write the spec file for these ${testCases.length} approved test case(s). Suggested file name: ${path.posix.basename(targetRelPath)}`;
}

/** Adds the platform header (generation marker and traceability) and strips any model-written header/fences. */
/** Script code without the platform header (used to compare versions). */
export function scriptBody(code: string): string {
  return code
    .split("\n")
    .filter((l) => !l.includes("@generated-by") && !/^\/\/ (User Story: \d+|Test cases: |Generator: |Staged by the platform and promoted only after QA approval)/.test(l))
    .join("\n")
    .trim();
}

export function finalizeScript(code: string, meta: { storyId: number; testCases: ScriptTestCase[]; provider: string; isMock: boolean }): string {
  let body = code.replace(/^\s*```(?:javascript|js)?\s*\n/, '').replace(/\n```\s*$/, '');
  body = body
    .split('\n')
    .filter((l) => !l.includes('@generated-by') && !/^\/\/ (User Story: \d+|Test cases: |Generator: |Staged by the platform and promoted only after QA approval)/.test(l))
    .join('\n')
    .trim();
  const header = [
    `// ${GENERATED_MARKER}`,
    `// User Story: ${meta.storyId}`,
    `// Test cases: ${meta.testCases.map((t) => `AQA-${t.id}${t.adoTestCaseId ? ` (Azure TC ${t.adoTestCaseId})` : ''}`).join(', ')}`,
    `// Generator: ${meta.provider}${meta.isMock ? ' (MOCK skeleton, not AI-generated: complete the TODOs before use)' : ''}`,
    '// Staged by the platform and promoted only after QA approval. Regenerate rather than editing by hand.',
  ].join('\n');
  return `${header}\n${body}\n`;
}

export function safeSpecFileName(name: string, storyId: number): string {
  const base = path.posix
    .basename(name.replace(/\\/g, '/'))
    .replace(/\.spec\.(js|ts)$/i, '')
    .replace(/\.(js|ts)$/i, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${base || `us${storyId}-regression`}.spec.js`;
}

// ------------------------------------------------------------------ rule-based fallback (MOCK provider)

export function scriptSkeleton(story: UserStory, testCases: ScriptTestCase[], targetRelPath: string, catalog: FrameworkCatalog | null): GeneratedScript {
  const toRoot = '../'.repeat(targetRelPath.split('/').length - 1);
  const hasMenu = catalog?.pageObjects.some((p) => p.file === 'pages/Menu.js') ?? true;
  const tests = testCases
    .map((t) => {
      const steps = t.steps.map((s, i) => `        // Step ${i + 1}: ${s.action.replace(/\n/g, ' ')}\n        //   Expected: ${s.expected.replace(/\n/g, ' ')}`).join('\n');
      return `    test('[AQA-${t.id}] ${t.title.replace(/'/g, "\\'")} @aqa @US${story.id}', { annotation: [{ type: 'aqa-test-case', description: '${t.id}' }, { type: 'azure-test-case', description: '${t.adoTestCaseId ?? 'pending'}' }] }, async ({ page }) => {
        // MOCK skeleton: no AI was used. Replace the TODOs with existing page-object calls, then remove test.fixme.
        test.fixme(true, 'Generated skeleton: steps not automated yet');
        await page.goto('/dashboard');
${steps}
        // TODO: automate the steps above with the framework's page objects and add assertions.
    });`;
    })
    .join('\n\n');
  return {
    fileName: `us${story.id}-regression.spec.js`,
    code: `const { test, expect } = require('@playwright/test');
${hasMenu ? `const { Menu } = require('${toRoot}pages/Menu');\n` : ''}
test.describe('[US${story.id}] ${story.title.replace(/'/g, "\\'")}', () => {
${tests}
});`,
    reusedModules: hasMenu ? ['pages/Menu.js'] : [],
    assumptions: ['MOCK provider: a non-executable skeleton (test.fixme) was produced instead of an AI-generated script.'],
    manualSteps: testCases.flatMap((t) => t.steps.map((s) => `AQA-${t.id}: ${s.action}`)),
  };
}

export async function runScriptGenerator(
  runner: AgentRunner,
  input: { story: UserStory; testCases: ScriptTestCase[]; catalog: FrameworkCatalog; sources: { file: string; source: string }[]; targetRelPath: string; actor: string; feedback?: ExecutionFeedback | null },
) {
  return runner.run(
    {
      agent: 'playwright-generator',
      system: SCRIPT_GENERATOR_SYSTEM,
      user: buildScriptPrompt(input.story, input.testCases, input.catalog, input.sources, input.targetRelPath, input.feedback ?? null),
      schema: GeneratedScript,
      fallback: () => scriptSkeleton(input.story, input.testCases, input.targetRelPath, input.catalog),
      maxTokens: 32000,
    },
    {
      storyId: input.story.id,
      actor: input.actor,
      inputSummary: `US ${input.story.id}: ${input.testCases.length} approved case(s); ${input.sources.length} framework file(s) as context${input.feedback ? `; UAT feedback: ${input.feedback.failures.length} failure(s), page snapshot ${input.feedback.pageSnapshot ? 'included' : 'not included'}, ${input.feedback.acceptedFixes.length} accepted script fix(es)` : ''}`,
      outputSummary: (o) => `${o.fileName}: ${o.code.length} chars, reuses ${o.reusedModules.length} module(s), ${o.manualSteps.length} manual step(s)`,
    },
  );
}
