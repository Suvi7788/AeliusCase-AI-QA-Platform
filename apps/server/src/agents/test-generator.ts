import {
  TestCaseGenerationResult,
  TEST_TYPES,
  type CaseType,
  type ExistingTestCase,
  type GeneratedTestCase,
  type ImpactAnalysis,
  type UserStory,
} from '@aqa/shared';
import { AgentRunner, DATA_NOT_INSTRUCTIONS } from './runner.js';
import { bestMatches, classifySimilarity, type SimilarityDoc } from './similarity.js';

/**
 * AGENT 2 — Regression Test Case Generator, with duplicate detection.
 *
 * 1. The model receives the impact analysis, the existing Azure DevOps test cases, the automated specs and the
 *    platform's own earlier cases for the story, and is told to reuse existing coverage and generate only gaps.
 * 2. Every generated case is then compared deterministically (title + steps + expected results) with all of
 *    those, and marked new / similar / duplicate. Duplicates are kept for QA to see but never auto-approved.
 */

export const TEST_GENERATOR_SYSTEM = `You are the Regression Test Case Generator of the AeliusCase AI QA Platform (a legal case-management web application; case types WCAB, Personal Injury, Civil, Employment Law).

Generate detailed, executable regression test cases for one user story from its impact analysis.

Rules:
- Cover every testable acceptance criterion. Each case lists the AC keys it verifies in coversCriteria.
- Reuse before you write: when an existing Azure DevOps test case or automated spec already verifies the same intent, list it under reusedExisting and do NOT generate a copy. Compare intent (what is done and what is verified), not titles. If a new case only partly overlaps an existing one, generate it and name the overlap in overlapsExisting.
- Use these test types where they genuinely apply: ${TEST_TYPES.join(', ')}. Do not pad: no case without a clear purpose.
- Titles: professional and specific, "<Action/condition> <object> <expected outcome>", e.g. "Save case note with 2000-character description succeeds". Never vague titles like "Test notes".
- Steps: concrete UI actions in order, each with its own expected result; start from the AeliusCase dashboard; use the dedicated automation cases (never real client cases); state the test data needed (unique, clearly labelled, created by the test and removed afterwards).
- Preconditions: user role/permissions, case type, required existing data.
- Priority 1 (critical) to 4 (low). Automation feasibility High/Medium/Low/Not Feasible with a short reason (e.g. needs email delivery, third-party system, visual judgement).
- Never invent behaviour that is not in the story or analysis. Where the requirement is ambiguous, write the case against the stated behaviour and note the open question in the description.
- List acceptance criteria you could not write a test for under notGenerated with the reason.
${DATA_NOT_INSTRUCTIONS}`;

export interface PriorCase {
  ref: string; // "AQA-12"
  title: string;
  steps: { action: string; expected: string }[];
}

export function buildTestGeneratorPrompt(story: UserStory, analysis: ImpactAnalysis, existing: ExistingTestCase[], automated: string[], prior: PriorCase[], maxCases: number): string {
  return `<data source="user-story">
US ${story.id}: ${story.title}
Description:
${story.description || '(empty)'}
Acceptance criteria (raw):
${story.acceptanceCriteria || '(none)'}
</data>

<data source="impact-analysis">
${JSON.stringify(analysis, null, 1)}
</data>

<data source="existing-azure-test-cases" count="${existing.length}">
${existing.map((t) => `TC ${t.id}: ${t.title}\n${t.steps.map((s, i) => `  ${i + 1}. ${s.action}${s.expected ? ` => ${s.expected}` : ''}`).join('\n')}`).join('\n') || '(none)'}
</data>

<data source="existing-automated-specs" count="${automated.length}">
${automated.join('\n') || '(none)'}
</data>

<data source="previously-generated-for-this-story" count="${prior.length}">
${prior.map((p) => `${p.ref}: ${p.title}`).join('\n') || '(none)'}
</data>

Generate at most ${maxCases} new regression test cases for US ${story.id}, covering only what is not already covered.`;
}

// ------------------------------------------------------------------ rule-based fallback (MOCK provider)

export function generateTestCasesRules(story: UserStory, analysis: ImpactAnalysis, maxCases: number): TestCaseGenerationResult {
  const module = analysis.impactedModules[0]?.module ?? 'General';
  const caseTypes = analysis.impactedCaseTypes.map((c) => c.caseType);
  const caseType: CaseType = caseTypes.length === 1 ? caseTypes[0]! : 'All';
  const gapKeys = new Set(analysis.coverageGaps.flatMap((g) => g.criteria));
  const testCases: GeneratedTestCase[] = [];
  const notGenerated: TestCaseGenerationResult['notGenerated'] = [];
  const base = {
    module,
    caseType,
    preconditions: ['QA user is logged in to AeliusCase (UAT) with permission to edit the dedicated automation case', 'The dedicated automation case for the case type exists'],
    overlapsExisting: [] as string[],
  };

  for (const ac of analysis.acceptanceCriteria) {
    if (!ac.testable) {
      notGenerated.push({ criteria: ac.key, reason: 'No observable outcome stated; see ambiguities.' });
      continue;
    }
    if (!gapKeys.has(ac.key) && analysis.coverageGaps.length) {
      notGenerated.push({ criteria: ac.key, reason: 'Already covered by existing tests (see existing coverage).' });
      continue;
    }
    const short = ac.text.replace(/\s+/g, ' ').slice(0, 90);
    testCases.push({
      ...base,
      title: `Verify ${ac.key}: ${short}`,
      description: `Positive check of ${ac.key} for US ${story.id}: "${ac.text}"`,
      testData: [`Unique automation-labelled data for US${story.id} (created by the test and removed afterwards)`],
      steps: [
        { action: 'Open the AeliusCase dashboard and search for the dedicated automation case', expected: 'The case overview opens' },
        { action: `Perform the action described in ${ac.key}: ${ac.text}`, expected: 'The action completes without error' },
        { action: `Verify the outcome required by ${ac.key}`, expected: ac.text },
      ],
      priority: 2,
      testType: 'Positive',
      automationFeasibility: 'Medium',
      feasibilityReason: 'Rule-based draft: steps must be refined by QA before automation.',
      coversCriteria: [ac.key],
    });
    if (/\b(required|mandatory|valid|invalid|must not|cannot|error|limit|max|min|characters?|length)\b/i.test(ac.text)) {
      testCases.push({
        ...base,
        title: `Reject invalid input for ${ac.key}: ${short}`.slice(0, 200),
        description: `Negative/validation check of ${ac.key} for US ${story.id}.`,
        testData: ['Invalid or boundary value relevant to the criterion'],
        steps: [
          { action: 'Open the AeliusCase dashboard and search for the dedicated automation case', expected: 'The case overview opens' },
          { action: `Attempt the action in ${ac.key} with invalid or out-of-range data`, expected: 'The application prevents the action' },
          { action: 'Check the validation message and that nothing was saved', expected: 'A validation message is shown and no record is created or changed' },
        ],
        priority: 2,
        testType: /\b(limit|max|min|characters?|length)\b/i.test(ac.text) ? 'Boundary' : 'Validation',
        automationFeasibility: 'Medium',
        feasibilityReason: 'Rule-based draft: validation message text must be confirmed.',
        coversCriteria: [ac.key],
      });
    }
  }
  if (caseTypes.length > 1 || caseType === 'All') {
    testCases.push({
      ...base,
      caseType: 'All',
      title: `Verify US ${story.id} behaviour is consistent across WCAB, Personal Injury, Civil and Employment Law cases`,
      description: 'Cross-case-type regression: repeat the primary scenario on each dedicated automation case.',
      testData: ['Dedicated automation case of each case type'],
      steps: [
        { action: 'Repeat the primary scenario of this story on the WCAB automation case', expected: 'Behaves as specified' },
        { action: 'Repeat it on the Personal Injury, Civil and Employment Law automation cases', expected: 'Behaves identically on every case type' },
      ],
      priority: 3,
      testType: 'Cross-Case-Type',
      automationFeasibility: 'High',
      feasibilityReason: 'Case-type profiles exist in the regression framework (config/caseTypeProfiles.js).',
      coversCriteria: analysis.acceptanceCriteria.map((a) => a.key),
    });
  }
  return {
    testCases: testCases.slice(0, maxCases),
    reusedExisting: analysis.existingCoverage.filter((e) => e.coversCriteria.length).map((e) => ({ reference: e.reference, coversCriteria: e.coversCriteria, reason: e.note })),
    notGenerated,
  };
}

// ------------------------------------------------------------------ duplicate detection

export interface DuplicateAssessment {
  status: 'new' | 'similar' | 'duplicate';
  matchedRef: string | null;
  matchedTitle: string | null;
  score: number | null;
  reason: string | null;
}

export function detectDuplicates(generated: GeneratedTestCase[], existing: ExistingTestCase[], automated: { ref: string; title: string; body: string }[], prior: PriorCase[]): DuplicateAssessment[] {
  const corpus: SimilarityDoc[] = [
    ...existing.map((t) => ({ ref: `TC ${t.id}`, title: t.title, body: t.steps.map((s) => `${s.action} ${s.expected}`).join(' ') })),
    ...prior.map((p) => ({ ref: p.ref, title: p.title, body: p.steps.map((s) => `${s.action} ${s.expected}`).join(' ') })),
    ...automated,
  ];
  const candidates = generated.map((g, i) => ({ ref: `new-${i}`, title: g.title, body: g.steps.map((s) => `${s.action} ${s.expected}`).join(' ') }));

  // Also within the generated batch itself: a later case that repeats an earlier one is a duplicate.
  const intra = bestMatchesWithinBatch(candidates);
  const matches = corpus.length ? bestMatches(candidates, corpus) : candidates.map(() => null);

  return generated.map((g, i) => {
    const m = matches[i];
    const inBatch = intra[i];
    const best = inBatch && (!m || inBatch.score > m.score) ? inBatch : m;
    const aiOverlap = g.overlapsExisting[0] ?? null;
    if (!best) {
      return aiOverlap
        ? { status: 'similar', matchedRef: aiOverlap, matchedTitle: null, score: null, reason: 'The generator reported a partial overlap.' }
        : { status: 'new', matchedRef: null, matchedTitle: null, score: null, reason: null };
    }
    let status = classifySimilarity(best.score);
    if (status === 'new' && aiOverlap) status = 'similar';
    const reason =
      status === 'duplicate' ? `Same functional intent as ${best.ref} (title, steps and expected results match ${(best.score * 100).toFixed(0)}%).`
      : status === 'similar' ? `Overlaps ${aiOverlap && best.score < 0.55 ? aiOverlap : best.ref} (${(best.score * 100).toFixed(0)}% similar); review before approving.`
      : null;
    return { status, matchedRef: status === 'new' ? null : best.ref, matchedTitle: status === 'new' ? null : best.title, score: Number(best.score.toFixed(3)), reason };
  });
}

function bestMatchesWithinBatch(candidates: SimilarityDoc[]) {
  return candidates.map((c, i) => {
    if (i === 0) return null;
    const earlier = candidates.slice(0, i).map((e, j) => ({ ...e, ref: `this batch #${j + 1}` }));
    return bestMatches([c], earlier)[0] ?? null;
  });
}

// ------------------------------------------------------------------ coverage matrix

export interface CoverageMatrix {
  criteria: { key: string; text: string }[];
  rows: { criterion: string; generated: { id: number; title: string; reviewStatus: string }[]; existing: string[]; covered: boolean }[];
}

export function buildCoverageMatrix(
  analysis: ImpactAnalysis,
  cases: { id: number; title: string; reviewStatus: string; coversCriteria: string[]; deletedAt?: string | null }[],
): CoverageMatrix {
  const rows = analysis.acceptanceCriteria.map((ac) => {
    const generated = cases.filter((c) => !c.deletedAt && c.reviewStatus !== 'rejected' && c.coversCriteria.includes(ac.key)).map((c) => ({ id: c.id, title: c.title, reviewStatus: c.reviewStatus }));
    const existing = analysis.existingCoverage.filter((e) => e.coversCriteria.includes(ac.key)).map((e) => e.reference);
    return { criterion: ac.key, generated, existing, covered: generated.some((g) => g.reviewStatus === 'approved') || existing.length > 0 };
  });
  return { criteria: analysis.acceptanceCriteria.map((a) => ({ key: a.key, text: a.text })), rows };
}

export async function runTestGenerator(
  runner: AgentRunner,
  input: { story: UserStory; analysis: ImpactAnalysis; existing: ExistingTestCase[]; automated: string[]; prior: PriorCase[]; actor: string; maxCases?: number },
) {
  const maxCases = input.maxCases ?? 25;
  return runner.run(
    {
      agent: 'test-case-generator',
      system: TEST_GENERATOR_SYSTEM,
      user: buildTestGeneratorPrompt(input.story, input.analysis, input.existing, input.automated, input.prior, maxCases),
      schema: TestCaseGenerationResult,
      fallback: () => generateTestCasesRules(input.story, input.analysis, maxCases),
      maxTokens: 32000,
    },
    {
      storyId: input.story.id,
      actor: input.actor,
      inputSummary: `US ${input.story.id}: ${input.analysis.acceptanceCriteria.length} AC, ${input.existing.length} existing TC, ${input.prior.length} prior generated`,
      outputSummary: (o) => `${o.testCases.length} case(s), ${o.reusedExisting.length} reused, ${o.notGenerated.length} not generated`,
    },
  );
}
