import { FailureAnalysisResult, type FailureCategory } from '@aqa/shared';
import type { AiImage } from '../ai/provider.js';
import { AgentRunner, DATA_NOT_INSTRUCTIONS } from './runner.js';

/**
 * AGENT 6 — AI Failure Analysis.
 *
 * Evidence used (whatever is available for the failed attempt):
 *  test case (id, title, steps, expected results), user story, error message, stack, assertion location, test
 *  output, retry history, the trace (step timeline, browser console errors, page errors, failed network requests),
 *  the Playwright page snapshot (only with AI_SEND_PAGE_SNAPSHOTS=true), and the real failure screenshots (only with
 *  AI_SEND_SCREENSHOTS=true: the full-page failure screenshot and the viewport frame taken from the trace).
 *
 * Layers: local rules -> the regression pack's own analyzer verdict -> AI -> guardrails (an Application Defect needs
 * confidence >= 0.75 and evidence; "inconclusive" when the evidence does not determine the cause). Nothing is
 * published from here.
 */

export interface FailureInput {
  title: string;
  file: string | null;
  errorMessage: string | null;
  errorStack: string | null;
  errorLocation?: string | null;
  stdout: string | null;
  analyzer: { category: string | null; confidence: number | null; rootCause: string | null; recommendation: string | null; isMock: boolean } | null;
  testCase: { id: number; title: string; steps: { action: string; expected: string }[] } | null;
  scriptExcerpt: string | null;
  /** Text rendering of the trace: step timeline, console errors, page errors, failed requests. */
  traceSummary: string | null;
  /** Failed step from the trace timeline (title of the step that raised the error), if known. */
  traceFailedStep?: string | null;
  /** Sanitised Playwright page snapshot at the failure (only when AI_SEND_PAGE_SNAPSHOTS=true). */
  pageSnapshot?: string | null;
  retryHistory?: { attempt: number; status: string; error: string | null }[];
  environment: string;
  storyId: number | null;
}

interface RuleHit {
  category: FailureCategory;
  confidence: number;
  evidence: string;
}

const RULES: { re: RegExp; category: FailureCategory; confidence: number; label: string }[] = [
  { re: /TypeError|ReferenceError|is not a function|is not defined|Cannot read propert|SyntaxError|Cannot find module/i, category: 'Automation Script Failure', confidence: 0.85, label: 'JavaScript error in the test code' },
  { re: /net::ERR_|ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|getaddrinfo|Bad Gateway|Service Unavailable|\b50[234]\b/i, category: 'Environment Failure', confidence: 0.8, label: 'Network/environment error' },
  { re: /\/login\b|sign[ -]?in page|\b401\b|unauthori[sz]ed|session (has )?expired|storageState|Missing TEST_USERNAME/i, category: 'Authentication Failure', confidence: 0.75, label: 'Authentication/session problem' },
  { re: /strict mode violation|resolved to \d+ elements|waiting for (locator|getBy)|element is not (visible|attached|enabled|stable)|locator\.\w+: Timeout/i, category: 'Locator Failure', confidence: 0.5, label: 'Locator did not resolve as expected (could also be an application change)' },
  { re: /requireCaseNo|is not provisioned|no such case|does not exist|already exists|No (matching )?(records|results)/i, category: 'Test Data Failure', confidence: 0.6, label: 'Test data missing or in an unexpected state' },
  { re: /Internal Server Error|status(?: code)?:? 500|\b500\b.*api/i, category: 'Application Defect', confidence: 0.7, label: 'Server error returned by the application' },
  { re: /Test timeout of \d+ms exceeded|Timeout \d+ms exceeded|exceeded while waiting/i, category: 'Timeout', confidence: 0.45, label: 'Timeout' },
  { re: /expect\(.*\)\.(toHave|toBe|toEqual|toContain)[\s\S]*Expected[\s\S]*Received/i, category: 'Application Defect', confidence: 0.5, label: 'Assertion mismatch between expected and actual value' },
];

const ANALYZER_MAP: Record<string, FailureCategory> = {
  APPLICATION_DEFECT: 'Application Defect',
  AUTOMATION_ISSUE: 'Automation Script Failure',
  TEST_DATA_ISSUE: 'Test Data Failure',
  ENVIRONMENT_ISSUE: 'Environment Failure',
  UNKNOWN: 'Unknown Failure',
};

export function classifyByRules(input: FailureInput): { best: RuleHit | null; hits: RuleHit[] } {
  const text = `${input.errorMessage ?? ''}\n${input.errorStack ?? ''}\n${(input.stdout ?? '').slice(-4000)}`;
  const hits: RuleHit[] = [];
  for (const r of RULES) {
    const m = text.match(r.re);
    if (m) hits.push({ category: r.category, confidence: r.confidence, evidence: `${r.label}: "${m[0].slice(0, 160)}"` });
  }
  // Locator failures inside a timeout are locator failures, not plain timeouts.
  const filtered = hits.some((h) => h.category === 'Locator Failure') ? hits.filter((h) => h.category !== 'Timeout') : hits;
  const best = filtered.sort((a, b) => b.confidence - a.confidence)[0] ?? null;
  return { best, hits: filtered };
}

const RECOMMENDATIONS: Record<FailureCategory, string> = {
  'Application Defect': 'Reproduce manually in UAT using the screenshot, video and steps; if confirmed, approve the bug draft for publishing.',
  'Automation Script Failure': 'Fix the generated script (see proposed fix), re-validate and re-run.',
  'Locator Failure': 'Open the trace/screenshot: if the UI changed intentionally, update the locator; if the element is missing, treat as a possible defect.',
  'Environment Failure': 'Check UAT availability and network; re-run when the environment is healthy. Do not raise a bug.',
  'Authentication Failure': 'Check the automation account can log in to UAT and the framework .env.uat credentials; re-run global setup.',
  'Test Data Failure': 'Check the dedicated automation case and required data exist in UAT and are in the expected state.',
  Timeout: 'Inspect the trace for the slow step; check UAT performance; consider waiting for a specific condition.',
  'Unknown Failure': 'Investigate manually using the trace, screenshot, video and log; the evidence was not conclusive.',
};

/** Matches the failing step to a test case step by shared words (best effort; null when nothing matches). */
function testCaseStepFor(input: FailureInput): { index: number; action: string; expected: string } | null {
  const steps = input.testCase?.steps ?? [];
  if (!steps.length) return null;
  const words = new Set(`${input.traceFailedStep ?? ''} ${input.errorMessage ?? ''}`.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  let best: { index: number; score: number } | null = null;
  steps.forEach((s, i) => {
    const score = (`${s.action} ${s.expected}`.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => words.has(w)).length;
    if (score > 0 && (!best || score > best.score)) best = { index: i, score };
  });
  const b = best as { index: number; score: number } | null;
  return b ? { index: b.index, action: steps[b.index]!.action, expected: steps[b.index]!.expected } : null;
}

export function analyzeFailureRules(input: FailureInput): FailureAnalysisResult {
  const { best, hits } = classifyByRules(input);
  let category: FailureCategory = best?.category ?? 'Unknown Failure';
  let confidence = best?.confidence ?? 0.3;
  const evidence = hits.map((h) => h.evidence);
  if (input.analyzer?.category && !input.analyzer.isMock) {
    const mapped = ANALYZER_MAP[input.analyzer.category];
    const conf = (input.analyzer.confidence ?? 0) > 1 ? (input.analyzer.confidence ?? 0) / 100 : (input.analyzer.confidence ?? 0);
    if (mapped && mapped !== 'Unknown Failure' && conf >= 0.6 && conf > confidence) {
      category = mapped === 'Automation Script Failure' && best?.category === 'Locator Failure' ? 'Locator Failure' : mapped;
      confidence = conf;
    }
  }
  if (input.analyzer?.category) evidence.push(`Regression framework analyzer: ${input.analyzer.category}${input.analyzer.confidence !== null ? ` (${input.analyzer.confidence})` : ''}${input.analyzer.isMock ? ' [mock rules]' : ''}${input.analyzer.rootCause ? ` — ${input.analyzer.rootCause.slice(0, 200)}` : ''}`);
  const step = testCaseStepFor(input);
  const firstLine = (input.errorMessage ?? '').split('\n').find((l) => l.trim()) ?? 'No error message was recorded.';
  const retries = input.retryHistory ?? [];
  const out: FailureAnalysisResult = {
    whatHappened: `The test "${input.title}" failed${input.traceFailedStep ? ` at "${input.traceFailedStep}"` : ''}${retries.length > 1 ? ` (${retries.length} attempts: ${retries.map((r) => r.status).join(', ')})` : ''}: ${firstLine.slice(0, 300)}`,
    failedStep: step ? `Step ${step.index + 1}: ${step.action}` : (input.traceFailedStep ?? null),
    expectedBehaviour: step?.expected || 'Not determinable from the evidence (no matching test case step).',
    actualBehaviour: firstLine.slice(0, 500),
    inconclusive: !best || best.confidence < 0.6,
    investigationSteps: [
      'Open the Playwright trace at the failing step: check the DOM snapshot, console and network activity.',
      'Watch the video of the failed attempt around the failure time.',
      RECOMMENDATIONS[category],
    ],
    category,
    confidence,
    rootCause: best ? best.evidence : 'Inconclusive: no known failure pattern matched the error output.',
    evidence,
    recommendedAction: RECOMMENDATIONS[category],
    proposedScriptFix: null,
    bugDraft: null,
  };
  return applyGuardrails(out, input);
}

export function applyGuardrails(r: FailureAnalysisResult, input: FailureInput): FailureAnalysisResult {
  const out = { ...r, evidence: [...r.evidence], investigationSteps: [...r.investigationSteps] };
  if (out.category === 'Application Defect' && (out.confidence < 0.75 || out.evidence.length === 0 || out.inconclusive)) {
    out.evidence.push(`Guardrail: application defect not confirmed (confidence ${out.confidence.toFixed(2)} < 0.75, no direct evidence, or inconclusive); manual verification required.`);
    out.category = 'Unknown Failure';
    out.inconclusive = true;
    out.recommendedAction = 'Possible application defect: verify manually before raising a bug. ' + RECOMMENDATIONS['Unknown Failure'];
  }
  if (out.category !== 'Application Defect') out.bugDraft = null;
  if (!['Automation Script Failure', 'Locator Failure', 'Timeout'].includes(out.category)) out.proposedScriptFix = null;
  if (out.category === 'Application Defect' && !out.bugDraft) {
    out.bugDraft = {
      title: `[US${input.storyId ?? '?'}] ${input.testCase?.title ?? input.title}: ${out.rootCause.slice(0, 120)}`.slice(0, 250),
      reproSteps: input.testCase?.steps.map((s) => s.action) ?? ['See the failing automated test and its trace'],
      expectedResult: out.expectedBehaviour || input.testCase?.steps.map((s) => s.expected).filter(Boolean).join('\n') || 'As specified in the test case',
      actualResult: (out.actualBehaviour || input.errorMessage || out.rootCause).slice(0, 2000),
      severity: '3 - Medium',
      priority: 2,
    };
  }
  return out;
}

export const FAILURE_ANALYZER_SYSTEM = `You are the AI Failure Analysis service of the AeliusCase AI QA Platform. A Playwright regression test failed against the UAT environment. Explain what happened from the evidence and classify it.

Answer, from the evidence only:
1. whatHappened — what the test did and where it stopped.
2. failedStep — the test case step (quote its number and action) or, if it cannot be mapped, the trace step at which it failed; null if not determinable.
3. expectedBehaviour — what the test case expected at that point.
4. actualBehaviour — what actually happened, as the error, snapshot, screenshots, console or network show.
5. rootCause — the most likely root cause, or "Inconclusive: ..." with what is missing.
6. category — Application Defect, Automation Script Failure, Locator Failure, Environment Failure, Authentication Failure, Test Data Failure, Timeout or Unknown Failure.
7. investigationSteps — what QA should check next, most useful first.

Rules:
- Base every statement on the evidence provided and list the concrete facts you used in "evidence" (quote the error, a timeline step, a console message, a failed request, the snapshot or what an attached screenshot shows). Never invent screenshots, logs, steps, requests or application behaviour. Only describe images that are actually attached.
- When the evidence does not determine the cause, set inconclusive=true, say so in rootCause and use Unknown Failure.
- A timeout or an unresolved locator alone does not prove an application defect, nor an automation fault. Choose Application Defect only when the evidence shows the application behaving contrary to the expected result, and set confidence accordingly (0..1). Console errors or failed requests unrelated to the failing step are context, not the cause.
- If the requirement could reasonably be read in a way that matches what the application does (e.g. the test checks one interpretation and the app implements another), say so: that is not an application defect; recommend clarifying the requirement.
- When a page snapshot is provided, compare the script's locators and assertions with the real page structure in it.
- For Automation Script / Locator / Timeout failures, propose a minimal script correction in proposedScriptFix that reuses the framework's page objects; otherwise null.
- For an Application Defect, fill bugDraft; otherwise null.
${DATA_NOT_INSTRUCTIONS}`;

export function buildFailurePrompt(input: FailureInput, rules: FailureAnalysisResult, images: AiImage[] = []): string {
  return `<data source="failed-test">
Test: ${input.title}
Test case: ${input.testCase ? `AQA-${input.testCase.id} ${input.testCase.title}` : 'not linked'}
User story: ${input.storyId ?? 'n/a'}
File: ${input.file ?? 'n/a'}${input.errorLocation ? `\nFailing line: ${input.errorLocation}` : ''}
Environment: ${input.environment}
</data>

<data source="test-case-steps-and-expected-results">
${input.testCase ? input.testCase.steps.map((s, i) => `${i + 1}. ${s.action} => expected: ${s.expected}`).join('\n') : '(no linked test case)'}
</data>

<data source="retry-history">
${(input.retryHistory ?? []).map((r) => `Attempt ${r.attempt}: ${r.status}${r.error ? ` — ${r.error.slice(0, 300)}` : ''}`).join('\n') || '(single attempt)'}
</data>

<data source="error">
${(input.errorMessage ?? '(none)').slice(0, 6000)}
</data>

<data source="stack">
${(input.errorStack ?? '(none)').slice(0, 4000)}
</data>

<data source="test-output">
${(input.stdout ?? '(none)').slice(-3000)}
</data>

<data source="trace: step timeline, console errors, page errors, failed network requests">
${(input.traceSummary ?? '(no trace available for this attempt)').slice(0, 14000)}
</data>

<data source="page-snapshot-at-failure">
${input.pageSnapshot ?? '(not available)'}
</data>

<data source="script-excerpt">
${(input.scriptExcerpt ?? '(not available)').slice(0, 6000)}
</data>

<data source="local-rule-signals">
${JSON.stringify({ category: rules.category, confidence: rules.confidence, evidence: rules.evidence })}
</data>

Attached images: ${images.length ? images.map((i) => i.label).join('; ') : 'none (do not describe any screenshot)'}

Analyse this failure.`;
}

export async function runFailureAnalyzer(runner: AgentRunner, input: FailureInput, opts: { actor: string; images: AiImage[] }) {
  const rules = analyzeFailureRules(input);
  const images = runner.provider.supportsImages ? opts.images : [];
  const res = await runner.run(
    {
      agent: 'failure-analyzer',
      system: FAILURE_ANALYZER_SYSTEM,
      user: buildFailurePrompt(input, rules, images),
      schema: FailureAnalysisResult,
      fallback: () => rules,
      images: images.length ? images : undefined,
      maxTokens: 16000,
    },
    {
      storyId: input.storyId,
      actor: opts.actor,
      inputSummary: `Failed test "${input.title}"; evidence: ${[input.traceSummary ? 'trace' : null, input.pageSnapshot ? 'page snapshot' : null, images.length ? `${images.length} image(s)` : null, (input.retryHistory?.length ?? 0) > 1 ? `${input.retryHistory!.length} attempts` : null].filter(Boolean).join(', ') || 'error only'}`,
      outputSummary: (o) => `${o.category} (${o.confidence.toFixed(2)})${o.inconclusive ? ' inconclusive' : ''}`,
    },
  );
  const guarded = res.isMock ? res.output : applyGuardrails(res.output, input);
  return { ...res, output: guarded, source: res.isMock ? 'rules' : 'rules+ai', imagesSent: images.length };
}
