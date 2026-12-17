# AI agents

Each agent is a module in `apps/server/src/agents/` with: a system prompt, a prompt builder, a zod output schema (in `packages/shared/src/domain.ts`), and a deterministic rule-based fallback used by the MOCK provider. All calls go through `AgentRunner`, which records every call (success or failure, provider, model, MOCK flag, tokens, duration) in `ai_activity_logs` — visible under **AI Analysis → AI activity log**.

Every prompt wraps Azure DevOps text, repository content and test output in `<data>` tags and instructs the model to treat them as data, never as instructions.

## Providers (`apps/server/src/ai/`)

| `AI_PROVIDER` | How | Notes |
|---|---|---|
| `anthropic` (or `auto` with `ANTHROPIC_API_KEY`) | Anthropic Messages API via `@anthropic-ai/sdk`: `beta.messages.parse` with `betaZodOutputFormat` (structured output validated against the schema), adaptive thinking, `AI_EFFORT` (default high), cached system prompt, server-side refusal fallback (`AI_REFUSAL_FALLBACK=default`) | Supports failure screenshots when `AI_SEND_SCREENSHOTS=true` |
| `claude-cli` | The locally installed, signed-in Claude Code CLI: `claude -p --output-format json --json-schema … --tools "" --no-session-persistence --safe-mode` (same approach as the regression pack's own analyzer) | No API key needed; text only; ~1–2 min per call |
| `mock` (or `auto` without a key) | Runs the agent's rule-based fallback | Labelled **MOCK** everywhere; no data leaves the machine |

Model default: `claude-opus-5-5` (`AI_MODEL`). Refusals and truncated answers raise errors; they never produce empty or partial results. Answers that do not match the schema are rejected.

## Agent 1 — User Story Analyzer (`story-analyzer.ts`)

Input: the story (description, acceptance criteria, parent/children/related, linked bugs), existing Azure test cases (linked + similar by title), and the regression framework catalogue (modules, page objects, case-type profiles, all existing spec titles).

Output (`ImpactAnalysis`): summary, functional requirements (source marked; deductions are `inferred` and listed as assumptions), acceptance criteria AC1…, impacted modules (direct/indirect, named after the framework's folders), impacted case types, impacted existing functionality, regression scope with priorities, existing coverage (Azure TCs and automated specs mapped to ACs), coverage gaps, risks, ambiguities as questions, assumptions.

Rule: never invent requirements; missing or unclear requirements become questions.

## Agent 2 — Regression Test Case Generator (`test-generator.ts`)

Input: the analysis, existing Azure test cases with steps, relevant automated specs, and the platform's earlier cases for the story. The model is told to reuse existing coverage (`reusedExisting`) and generate only gaps, across Positive, Negative, Boundary, Validation, Permission, Integration, UI, Data Integrity, Cross-Module and Cross-Case-Type types. Each case has title, description, preconditions, test data, steps with expected results, priority, type, module, case type, automation feasibility and reason, covered ACs.

**Duplicate detection** (`similarity.ts`, `detectDuplicates`) runs after generation, independent of the model: TF-IDF cosine similarity over normalised, stemmed tokens; when both cases have steps the score is 0.35 × title + 0.65 × steps/expected results, so intent decides, not wording. It compares each case with existing Azure test cases, earlier generated cases for the story, automated spec titles and the other cases in the same batch. ≥ 0.82 → `duplicate`, ≥ 0.55 → `similar` (also when the model reported a partial overlap). Duplicates are shown but cannot be approved without a written reason.

**Coverage matrix**: acceptance criterion × generated cases (✓ when approved) × existing coverage; a criterion is covered by an approved case or existing coverage.

## Agent 3 — Review and approval (`services/test-cases.ts`, UI)

Deterministic workflow: edit (title, description, preconditions, data, steps, expected results, priority, type, module, case type, feasibility), approve one / selected / all non-duplicates, reject, back to draft, delete (soft). Each action is stored in `test_case_approvals` with actor, comment and snapshot. Only approved cases can be published, scripted or executed.

## Agent 4 — Playwright Automation Generator (`script-generator.ts`, `script-validator.ts`)

Context sent to the model: the framework catalogue with page-object methods, the full source of the most relevant existing specs, `pages/Menu.js`, `pages/BasePage.js`, matching page objects and setup utilities (≈60 KB budget), the approved test cases, and the target path so relative `require`s are correct.

Mandatory conventions (from the real pack): CommonJS; reuse page objects, `Menu.searchForCase`, tracker utilities, data files and case-type profiles; no login or storageState handling (global setup does it); relative `page.goto('/dashboard')`; only test-owned data; one test per case declared with `annotation: [{ type: 'aqa-test-case', description: '<id>' }, { type: 'azure-test-case', … }]` and `[AQA-<id>]` in the title.

The platform adds a header with the generation marker and traceability, writes the file to `data/staging/US<id>/`, and validates it:

| Errors (block promotion) | Warnings |
|---|---|
| syntax; ESM instead of CommonJS; missing `@playwright/test`; `require` outside `pages/ config/ data/ tests/utils/ tests/fixtures/ tests/caseTypes/` or of a file that does not exist; Node modules like `fs`/`child_process`; a called page-object method that does not exist; `test.only`; absolute URLs; `process.env`; credentials; login/storageState; missing or wrong traceability annotation | `waitForTimeout`; `test.fixme/skip`; TODOs; API writes/deletes; destructive calls; long XPath; no assertions |

**Regenerate with UAT feedback** (Automation → Review → *Regenerate with UAT feedback*, or `useExecutionFeedback: true`): the model also gets the previous script version, the errors of the latest failed UAT run of each case and — only with `AI_SEND_PAGE_SNAPSHOTS=true` — a sanitised Playwright page snapshot (ARIA tree; secrets redacted, SSN/phone/email/card patterns masked, URLs reduced to paths, trimmed around the failing element). It is told to correct every assumption the evidence disproves. A case that already runs from a promoted script keeps that script until the new version is promoted.

After promotion, `playwright test --list` confirms Playwright loads the file and gives the exact test titles for the mapping registry. With the MOCK provider the "script" is an honest skeleton (`test.fixme` + step comments), never presented as working automation.

## Agent 5 — Test Execution Orchestrator (`services/executions.ts`)

Deterministic. See REGRESSION_INTEGRATION.md. Statuses: Passed, Failed, Skipped, Blocked (the run produced no result for the test, e.g. global setup failed), Not Run.

## Agent 6 — Failure Analyzer (`failure-analyzer.ts`)

The evidence it receives and the answers it gives (what happened, failed step, expected vs actual, root cause, classification, next steps, inconclusive) are described in [EVIDENCE_AND_FAILURE_ANALYSIS.md](EVIDENCE_AND_FAILURE_ANALYSIS.md#4-ai-failure-analysis).


Categories: Application Defect, Automation Script Failure, Locator Failure, Environment Failure, Authentication Failure, Test Data Failure, Timeout, Unknown Failure.

1. **Rules** over error, stack and log (e.g. `TypeError` → script; `net::ERR_`/502/503 → environment; `/login`/401 → authentication; "waiting for locator"/strict mode → locator; `requireCaseNo` → test data).
2. **The regression pack's own analyzer** verdict (`analysis.json`, per-test diagnosis) is used when it is a real (non-mock) diagnosis with confidence ≥ 60.
3. **AI** gets error, stack, log tail, the pack's trace summary, the page snapshot at the failure (only with `AI_SEND_PAGE_SNAPSHOTS=true`), the test case's expected behaviour, the script excerpt, the rule signals and (optionally) the screenshot; it returns category, confidence, root cause, evidence, recommended action, a script fix (automation/locator/timeout) or a bug draft (application defect).
4. **Guardrails**: an Application Defect needs confidence ≥ 0.75 and evidence, otherwise it becomes Unknown Failure ("verify manually"); fixes and bug drafts are dropped for categories they don't belong to.

Analysis runs automatically after each execution. Bugs are created only when QA confirms the defect, then approves and publishes the draft.
