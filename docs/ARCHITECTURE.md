# Architecture

## Overview

```
┌──────────────── apps/web (React + Mantine) ────────────────┐
│ Dashboard · User Story Testing · Test Cases · Automation · │
│ Execution Centre · AI Analysis · Reports · Settings        │
└──────────────────────────┬─────────────────────────────────┘
                           │ REST /api (JSON, X-QA-User, optional Bearer token)
┌──────────────────────────▼──────── apps/server (Fastify) ──────────────────────────┐
│ app.ts            routes, validation (zod), auth hook, error mapping                │
│ services/         workflows: stories, test-cases (review/publish), automation,     │
│                   executions (queue/worker), failures (analysis/bugs), reports,    │
│                   status, audit                                                    │
│ agents/           1 story-analyzer · 2 test-generator (+similarity, duplicates)    │
│                   4 script-generator + script-validator · 6 failure-analyzer       │
│                   runner (logs every AI call)                                      │
│ ai/               provider abstraction: anthropic (API) · claude-cli · mock        │
│ azure-devops/     REST client (PAT, retries, redaction) + service (WIT, Test Plans,│
│                   Test Runs, Bugs) + format (HTML, steps XML, ID parsing)          │
│ regression/       framework adapter (catalogue, env guard, promotion, CLI runner), │
│                   results parser (Playwright JSON, framework analysis.json)        │
│ security/         redaction, path guard                                            │
│ db/               Drizzle schema + migrations (SQLite now, PostgreSQL-ready)       │
└───────┬──────────────────────────────┬───────────────────────────────┬────────────┘
        │ HTTPS                        │ child process (node)          │ HTTPS / CLI
  Azure DevOps REST          Regression pack (REGRESSION_PROJECT_PATH)   Claude
                             playwright test --list / run-local.js
```

`packages/shared` holds the zod schemas for agent outputs and API inputs; the server validates with them, the AI providers use them as structured-output schemas, and the UI imports the types.

Agent 3 (review and approval) and Agent 5 (execution orchestration) are deterministic workflows (`services/test-cases.ts`, `services/executions.ts`), not AI calls: approval and execution must be predictable.

## Workflow and approval gates

| Step | Module | Gate |
|---|---|---|
| Retrieve story + existing test cases | `StoryService.retrieve` | read-only |
| Impact analysis (Agent 1) | `StoryService.analyze` | none (read-only; every run is a new version) |
| Generate test cases + duplicate check (Agent 2) | `StoryService.generate` | none; cases are created as **draft** |
| Review / edit / approve / reject / delete | `TestCaseService` | reviewer name required; edits to an approved case return it to draft; approving a duplicate needs a reason |
| Publish to Azure Test Plans | `TestCaseService.publish` | approved cases only · `AZURE_DEVOPS_WRITE_ENABLED` · explicit `confirm` |
| Generate script (Agent 4) | `AutomationService.generate` | approved cases only; written to **staging** |
| Promote script into the regression pack | `AutomationService.promote` | validated script · cases still approved · `REGRESSION_ALLOW_PROMOTION` · `confirm` · never overwrites files it did not write |
| Associate automation in Azure | `AutomationService.associate` | promoted · published · write enabled · `confirm` |
| Execute (Agent 5) | `ExecutionService` | request → **pending_approval** → approve → queue; allowed env + UAT host allow-list checked at request, approval and run |
| Failure analysis (Agent 6) | `FailureService.analyzeExecution` | runs automatically (read-only) |
| Bug | `FailureService` | QA confirms defect → draft → approve → publish (`confirm`); never auto-published, never closes bugs |
| Publish results to Azure Test Run | `ExecutionService.publishResults` | completed run · write enabled · `confirm` |

## Data model (SQLite, `apps/server/src/db/schema.ts`)

| Table | Purpose |
|---|---|
| `user_stories` | Snapshot of the Azure DevOps story, relations and existing test cases |
| `impact_analyses` | Agent 1 output, versioned per story (provider, model, MOCK flag) |
| `requirements` | Acceptance criteria and functional requirements per analysis version |
| `test_cases`, `test_steps` | Generated cases (review status, duplicate status, automation/execution status, soft delete) |
| `test_case_approvals` | Every review action with actor, comment and a snapshot of the case |
| `test_case_mappings` | Traceability: story ↔ Azure test case ↔ plan ↔ suite ↔ script ↔ Playwright test ↔ automation GUID |
| `automation_scripts` | Every generated script version, validation report, status, approver |
| `execution_requests` | **Test runs** (`RUN-000123`): name, execution type (Manual / Automated / CI/CD / Retest), source (platform / recorded), requested by, approved by, **executed by**, environment, story, Azure plan/suite, state, summary |
| `execution_results` | Immutable execution records: one test in one run (status, `timed_out`, error, stack, `automation_test_id`, evidence folder) |
| `execution_attempts` | Playwright attempts (first run + retries) of a record, each with its own evidence and diagnostics |
| `automation_tests`, `automation_test_aliases` | Stable test identity across renames: persistent automation id → AQA id → Playwright id → file+title; merges via `merged_into` |
| `result_exclusions` | Exclusions from reporting: reason, by, at; restore = revoked_* (never deleted; also audited) |
| `test_latest_results` | Materialised current position per test: latest execution and last valid execution, counts (recomputed from history) |
| `attachments` | Evidence files (relative paths inside `data/evidence`) and their Azure attachment URLs |
| `failure_analyses` | Agent 6 output (never changed by a review) and the review state: `review_status` pending/approved/dismissed, decision, reviewer, time, comment, version |
| `failure_analysis_reviews`, `review_batches` | Every review status change (individual or bulk) and every bulk request (unique request key) — see [AI_ANALYSIS_REVIEW.md](AI_ANALYSIS_REVIEW.md) |
| `bugs` | Bug drafts/approved/published, with de-duplication key and Azure bug id |
| `ai_activity_logs` | Every AI call: agent, provider, model, MOCK flag, status, tokens, duration |
| `audit_logs` | Every state-changing action: who, what, which entity, details (redacted) |

Execution history and the two reporting perspectives are described in [EXECUTION_HISTORY.md](EXECUTION_HISTORY.md).

Traceability chain: `User Story → Test Plan → Suite → Test Case → Script / Playwright test → Execution result → Evidence → Bug` — all joined through `test_case_mappings`, `execution_results.test_case_id`, `attachments` and `bugs`.

## Security design

- **Secrets** come only from environment variables, live in a separate `Secrets` object, and are registered with the redactor at start-up (plus the regression pack's `TEST_USERNAME`/`TEST_PASSWORD`, read only to scrub them). Logs, API errors, AI prompts, reports, audit details and execution logs are redacted. `/api/config` reports only whether a secret is present.
- **Child processes** (Playwright, Claude CLI) get an environment without the platform's secrets.
- **AI requests** are refused if they still contain a registered secret.
- **Network exposure**: binds to 127.0.0.1 by default; any other host requires `APP_API_TOKEN` (constant-time comparison).
- **File access**: all paths built from input are resolved with `security/paths.ts` (no absolute paths, `..`, encoded or `~` segments; real path must stay inside the root). Evidence is served only from `data/evidence`.
- **Input validation**: every body/param/query goes through zod.
- **Environment separation**: execution only on `ALLOWED_EXECUTION_ENVS`, only when the pack's `BASE_URL` host is in `UAT_ALLOWED_HOSTS`, never when the env name or host matches production patterns.
- **Attribution**: write actions require a reviewer name (`X-QA-User`). This is attribution, not authentication: there is no SSO yet (see BUILD_STATUS.md).
