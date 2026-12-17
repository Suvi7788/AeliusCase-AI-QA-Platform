import { ImpactAnalysis, CASE_TYPES, type CaseType, type ExistingTestCase, type UserStory } from '@aqa/shared';
import type { FrameworkCatalog } from '../regression/catalog.js';
import { catalogForPrompt } from '../regression/catalog.js';
import { AgentRunner, DATA_NOT_INSTRUCTIONS } from './runner.js';
import { bestMatches, tokens } from './similarity.js';

/**
 * AGENT 1 — User Story Analyzer. Input: the retrieved story, its existing Azure DevOps test cases and the
 * regression framework catalogue. Output: a structured impact analysis (ImpactAnalysis schema).
 */

export const STORY_ANALYZER_SYSTEM = `You are the User Story Analyzer of the AeliusCase AI QA Platform. AeliusCase is a legal case-management web application (case types: WCAB, Personal Injury, Civil, Employment Law).

Your job: analyse one Azure DevOps User Story for regression testing and return a structured impact analysis.

Rules:
- Use only what the story, its acceptance criteria, its related work items, the existing test cases and the regression framework catalogue say. Never invent requirements, fields, rules or behaviour.
- Number acceptance criteria AC1, AC2, ... in the order they appear. Keep their wording; split a combined criterion only where it clearly contains separate checks. If the story has no acceptance criteria, return an empty list and raise that as an ambiguity.
- Functional requirements (FR1, ...) come from the description and acceptance criteria. Mark anything you deduce rather than read as source "inferred" and also list it under assumptions.
- Impacted modules: name modules as they exist in the regression framework (its tests/ and pages/ layout) where possible. "direct" = the story changes it; "indirect" = could regress because it shares screens, data or APIs.
- Case types: list only the case types the story affects. If the story does not say, use "All" and add an assumption saying so.
- Existing coverage: cite only Azure DevOps test cases (as "TC <id>") and automated specs (as "<file> › <test title>") that appear in the data, and only when their intent really overlaps an acceptance criterion.
- Coverage gaps: acceptance criteria (or parts) with no adequate existing coverage.
- Ambiguities: unclear, missing or contradictory requirements, phrased as questions for the product owner.
- Be concise and specific. ${DATA_NOT_INSTRUCTIONS}`;

export function buildStoryAnalyzerPrompt(story: UserStory, existing: ExistingTestCase[], catalog: FrameworkCatalog | null): string {
  const tc = existing
    .slice(0, 60)
    .map((t) => `TC ${t.id} [${t.source}${t.automationStatus ? `, ${t.automationStatus}` : ''}] ${t.title}\n${t.steps.slice(0, 12).map((s, i) => `  ${i + 1}. ${s.action}${s.expected ? ` => ${s.expected}` : ''}`).join('\n')}`)
    .join('\n');
  const rel = (label: string, refs: UserStory['children']) => (refs.length ? `${label}: ${refs.map((r) => `#${r.id} ${r.type ?? ''} "${r.title ?? ''}" (${r.state ?? ''})`).join('; ')}` : `${label}: none`);
  return `<data source="azure-devops-user-story">
ID: ${story.id}
Type: ${story.type}
Title: ${story.title}
State: ${story.state ?? 'n/a'} | Priority: ${story.priority ?? 'n/a'} | Tags: ${story.tags.join(', ') || 'none'}
Area: ${story.areaPath ?? 'n/a'} | Iteration: ${story.iterationPath ?? 'n/a'}
${story.parent ? `Parent: #${story.parent.id} ${story.parent.type ?? ''} "${story.parent.title ?? ''}"` : 'Parent: none'}
${rel('Children', story.children)}
${rel('Related', story.related)}
${rel('Linked bugs', story.bugs)}

Description:
${story.description || '(empty)'}

Acceptance criteria:
${story.acceptanceCriteria || '(none provided)'}
</data>

<data source="azure-devops-existing-test-cases" count="${existing.length}">
${tc || '(none found)'}
</data>

<data source="regression-framework-catalogue">
${catalog ? catalogForPrompt(catalog, { maxSpecs: 400 }) : '(regression framework not available)'}
</data>

Produce the impact analysis for user story ${story.id}.`;
}

// ------------------------------------------------------------------ rule-based fallback (MOCK provider)

/** Splits acceptance criteria text into individual criteria (bullets, numbered lines, Given/When/Then blocks). */
export function splitCriteria(text: string): string[] {
  const t = text.trim();
  if (!t) return [];
  const lines = t.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  let gwt: string[] = [];
  const flush = () => {
    if (gwt.length) out.push(gwt.join(' '));
    gwt = [];
  };
  for (const raw of lines) {
    const l = raw.replace(/^([-*•]|\d+[.)]|AC\s*\d+[:.)-]?)\s*/i, '').trim();
    if (!l) continue;
    if (/^(scenario|given)\b/i.test(l)) {
      flush();
      gwt.push(l);
    } else if (/^(when|then|and|but)\b/i.test(l) && gwt.length) gwt.push(l);
    else {
      flush();
      out.push(l);
    }
  }
  flush();
  return out.filter((c) => c.length > 3);
}

const CASE_TYPE_WORDS: Record<CaseType, RegExp> = {
  WCAB: /\bwcab\b|workers'? comp/i,
  'Personal Injury': /\bpersonal injury\b|\bPI\b/,
  Civil: /\bcivil\b/i,
  'Employment Law': /\bemployment\b/i,
  All: /^$/,
  'Not Applicable': /^$/,
};

export function analyzeStoryRules(story: UserStory, existing: ExistingTestCase[], catalog: FrameworkCatalog | null): ImpactAnalysis {
  const criteria = splitCriteria(story.acceptanceCriteria);
  // A criterion is treated as testable when it states something observable; questions and fragments are not.
  const ac = criteria.map((text, i) => ({ key: `AC${i + 1}`, text, testable: !text.trim().endsWith('?') && text.split(/\s+/).length >= 4 && !/\b(tbd|tbc|to be (decided|confirmed))\b/i.test(text) }));
  const fullText = `${story.title}\n${story.description}\n${story.acceptanceCriteria}`;

  const descSentences = story.description
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.replace(/^[-*•]\s*/, '').trim())
    .filter((s) => /\b(should|must|shall|will|need|needs|able to|allow|allows)\b/i.test(s) && s.length > 10);
  const functionalRequirements = [
    ...descSentences.map((text) => ({ text, source: 'description' as const })),
    ...ac.map((a) => ({ text: a.text, source: 'acceptance_criteria' as const })),
  ].map((r, i) => ({ key: `FR${i + 1}`, ...r }));

  const storyTokens = new Set(tokens(fullText));
  const impactedModules: ImpactAnalysis['impactedModules'] = [];
  if (catalog) {
    for (const mod of catalog.modules) {
      const modTokens = tokens(mod.replace(/[/]/g, ' '));
      const hit = modTokens.find((t) => storyTokens.has(t));
      if (hit) impactedModules.push({ module: mod, reason: `Story text mentions "${hit}"`, impact: 'direct' });
    }
  }

  const named = (CASE_TYPES.filter((c) => c !== 'All' && c !== 'Not Applicable') as CaseType[]).filter((c) => CASE_TYPE_WORDS[c].test(fullText));
  const impactedCaseTypes = named.length
    ? named.map((caseType) => ({ caseType, reason: 'Named in the story' }))
    : [{ caseType: 'All' as const, reason: 'The story does not name a case type (assumption: shared functionality).' }];

  // Existing coverage: ADO test cases and automated specs whose intent overlaps an acceptance criterion.
  const corpus = [
    ...existing.map((t) => ({ ref: `TC ${t.id}`, title: t.title, body: t.steps.map((s) => `${s.action} ${s.expected}`).join(' ') })),
    ...(catalog?.specs ?? []).flatMap((s) => s.tests.map((t) => ({ ref: `${s.file} › ${t.title}`, title: t.title, body: s.describes.join(' ') }))),
  ];
  const existingCoverage: ImpactAnalysis['existingCoverage'] = [];
  const covered = new Set<string>();
  if (ac.length && corpus.length) {
    const matches = bestMatches(ac.map((a) => ({ ref: a.key, title: a.text, body: '' })), corpus);
    matches.forEach((m, i) => {
      if (m && m.score >= 0.35) {
        const key = ac[i]!.key;
        covered.add(key);
        const existingRef = existingCoverage.find((e) => e.reference === m.ref);
        if (existingRef) existingRef.coversCriteria.push(key);
        else existingCoverage.push({ reference: m.ref, kind: m.ref.startsWith('TC ') ? 'azure_test_case' : 'automated_spec', coversCriteria: [key], note: `Keyword similarity ${m.score.toFixed(2)} (rule-based; verify manually)` });
      }
    });
  }
  for (const t of existing.filter((e) => e.source === 'linked')) {
    if (!existingCoverage.some((e) => e.reference === `TC ${t.id}`)) existingCoverage.push({ reference: `TC ${t.id}`, kind: 'azure_test_case', coversCriteria: [], note: 'Linked to the story (Tested By); criteria mapping not determined' });
  }

  const ambiguities: ImpactAnalysis['ambiguities'] = [];
  if (!ac.length) ambiguities.push({ question: 'The story has no acceptance criteria. What are the expected outcomes to verify?', relatesTo: 'Acceptance criteria' });
  for (const a of ac.filter((x) => !x.testable)) ambiguities.push({ question: `How should "${a.text.slice(0, 120)}" be verified (no observable outcome stated)?`, relatesTo: a.key });
  if (!story.description.trim()) ambiguities.push({ question: 'The story has no description. Which users and screens are affected?', relatesTo: 'Description' });

  return {
    summary: `${story.title}${story.description ? ` — ${story.description.split('\n')[0]!.slice(0, 300)}` : ''}`,
    functionalRequirements,
    acceptanceCriteria: ac,
    impactedModules,
    impactedCaseTypes,
    impactedExistingFunctionality: impactedModules.map((m) => `Existing automated coverage in ${m.module}`),
    regressionScope: impactedModules.map((m) => ({ area: m.module, rationale: m.reason, priority: 2 })),
    existingCoverage,
    coverageGaps: ac.filter((a) => !covered.has(a.key)).map((a) => ({ criteria: [a.key], gap: `No existing test found for: ${a.text.slice(0, 200)}` })),
    risks: story.bugs.length ? [{ risk: `${story.bugs.length} linked bug(s) indicate fragile behaviour in this area`, severity: 'Medium' }] : [],
    ambiguities,
    assumptions: [
      'MOCK analysis: produced by rule-based heuristics, not by an AI model. Review every item.',
      ...(named.length ? [] : ['Applies to all case types (none named in the story).']),
    ],
  };
}

export async function runStoryAnalyzer(
  runner: AgentRunner,
  input: { story: UserStory; existing: ExistingTestCase[]; catalog: FrameworkCatalog | null; actor: string },
) {
  return runner.run(
    {
      agent: 'story-analyzer',
      system: STORY_ANALYZER_SYSTEM,
      user: buildStoryAnalyzerPrompt(input.story, input.existing, input.catalog),
      schema: ImpactAnalysis,
      fallback: () => analyzeStoryRules(input.story, input.existing, input.catalog),
      maxTokens: 16000,
    },
    {
      storyId: input.story.id,
      actor: input.actor,
      inputSummary: `US ${input.story.id} "${input.story.title}" with ${input.existing.length} existing test case(s)`,
      outputSummary: (o) => `${o.acceptanceCriteria.length} AC, ${o.impactedModules.length} module(s), ${o.coverageGaps.length} gap(s), ${o.ambiguities.length} question(s)`,
    },
  );
}
