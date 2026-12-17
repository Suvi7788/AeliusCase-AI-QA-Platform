# REST API

Base URL `http://127.0.0.1:4100/api`. JSON in and out.

Headers:
- `X-QA-User: <name>` — required on approvals and changes (they are attributed to it).
- `Authorization: Bearer <APP_API_TOKEN>` — required on every route except `/health` when a token is configured (links opened in a browser may use `?token=`).

Errors: `{ "error": "<CODE>", "message": "...", "details"?: [...] }` with 400 (validation), 403 (gate/disabled/blocked environment), 404, 409 (state conflict), 502 (Azure DevOps / AI provider error), 503 (integration not configured).

## System

| Method | Path | Description |
|---|---|---|
| GET | `/health` | liveness |
| GET | `/config` | non-secret configuration (secrets only as present/missing) |
| GET | `/status?live=1` | integration status; `live=1` calls Azure DevOps (read-only) and the AI provider |
| GET | `/dashboard` | counters, pending approvals, recent activity |
| GET | `/audit?entityType=&entityId=&limit=` | audit log |
| GET | `/ai-activity?limit=` | AI call log |

## User stories

| Method | Path | Body | Description |
|---|---|---|---|
| GET | `/stories` | | stories retrieved so far |
| POST | `/stories/retrieve` | `{ storyId: "US12345" }` | retrieve from Azure DevOps with existing test cases |
| POST | `/stories/manual` | `{ id, title, description, acceptanceCriteria }` | offline entry (source `manual`) |
| GET | `/stories/:id` | | story, latest analysis, versions, test cases, coverage matrix |
| POST | `/stories/:id/analyze` | | Agent 1 (new version) |
| POST | `/stories/:id/generate` | `{ maxCases? }` (1–60, default 25) | Agent 2 + duplicate detection; returns `generation` |

## Test cases

| Method | Path | Body |
|---|---|---|
| GET | `/test-cases?storyId=&reviewStatus=&automationStatus=&search=` | |
| GET | `/test-cases/:id` | (includes `history`) |
| PATCH | `/test-cases/:id` | any of `title, description, preconditions[], testData[], steps[{action,expected}], priority, testType, module, caseType, automationFeasibility` |
| POST | `/test-cases/:id/approve` · `/reject` · `/reopen` | `{ comment? }` (comment required to approve a duplicate) |
| DELETE | `/test-cases/:id` | soft delete (not allowed once published) |
| POST | `/test-cases/approve` | `{ testCaseIds: [], comment? }` → per-id result |
| POST | `/test-cases/publish` | `{ testCaseIds: [], planId?, planName?, confirm: true }` → plan, suite, per-case `created/reused/already-published` |

## Automation

| Method | Path | Body |
|---|---|---|
| GET | `/automation/framework` | framework status and catalogue summary |
| GET | `/automation/scripts?storyId=` · `/automation/scripts/:id` | |
| POST | `/automation/generate` | `{ testCaseIds: [] }` (approved, one story) → staged + validated script |
| POST | `/automation/scripts/:id/validate` | re-validate |
| POST | `/automation/scripts/:id/promote` | `{ confirm: true, comment? }` |
| POST | `/automation/scripts/:id/reject` | `{ comment? }` |
| POST | `/automation/scripts/:id/associate` | `{ confirm: true }` → Azure automation association per case |
| GET | `/automation/registry?storyId=` | mapping registry |

## Executions

| Method | Path | Body |
|---|---|---|
| GET | `/executions?storyId=` · `/executions/:id` | detail includes results, attachments, analyses, log tail |
| POST | `/executions` | optional `name`, `executionType` (`Automated` / `Retest`); `{ scope: "story", storyId, environment: "uat", testCaseIds: [] }` or `{ scope: "regression", environment: "uat", grep: "@smoke" }` → `pending_approval` |
| POST | `/executions/:id/approve` | `{ confirm: true, comment? }` → queued |
| POST | `/executions/bulk` | `{ confirm: true, action: "approve"\|"cancel", ids: number[] (1–200), comment? }` → `{ requested, succeeded[], failed[{id, error}] }`. Each request goes through the same checks and audit as a single approve/cancel; wrong-state ids are reported, not changed. Cancel in bulk only touches waiting or queued requests. |
| POST | `/executions/:id/cancel` | |
| POST | `/executions/:id/publish` | `{ confirm: true }` → Azure DevOps test run |
| GET | `/attachments/:id` | evidence file |

## Executed tests and evidence

| Method | Path | Description |
|---|---|---|
| GET | `/results?storyId=&testCaseId=&executionId=&module=&caseType=&environment=&from=YYYY-MM-DD&to=YYYY-MM-DD&category=&status=&flaky=true&awaiting=true` | executed tests with AI classification (detailed category or QA class) |
| GET | `/results/:id` | Test Execution Details: summary, test case, attempts (timeline, console, network, page errors, attachments), latest analysis with details, analysis history, other runs |
| GET | `/attachments/:id` | evidence file; supports `Range: bytes=…` (206) for video seeking; `?download=1` forces download; 410 when removed by retention |
| GET | `/trace-viewer` | whether the self-hosted Trace Viewer is available (`/trace-viewer/index.html?trace=<attachment url>`) |
| GET | `/evidence/policy` | capture and retention settings |
| POST | `/evidence/cleanup` | `{ dryRun: true }` previews; `{ dryRun: false }` (reviewer name required) removes expired files |

`GET /dashboard` includes `execution` (same filters as below): `current` (latest result per test), `historical` (every record), `excluded`, `failingNow`, `classifications` (of failing-now tests), `awaitingInvestigation`, `mostFailing`, `recentRuns`, `perspective` (definitions).

## Execution history (see [EXECUTION_HISTORY.md](EXECUTION_HISTORY.md))

Filters (all optional, combinable): `from`, `to` (YYYY-MM-DD), `status`, `executedBy`, `requestedBy`, `runId` (55 or RUN-000055), `executionType`, `environment`, `storyId`, `suiteId`, `testCaseId`, `testId`, `category`, `flaky`, `excluded=include|only|hide`, `limit`.

| Method | Path | Description |
|---|---|---|
| GET | `/history/latest` | Latest Results: one row per test — `latest` and `lastValid` execution, executions, failures, excluded, resolved |
| GET | `/history/executions` | All Executions: every record with run, executed by, outcome, failure reason, AI classification, `excluded`, `resolvedBy` |
| GET | `/history/stats` | the dashboard's `execution` block for any filter |
| GET | `/runs` · `/runs/:id` | Test Runs with counts and overall status; one run with all its records |
| POST | `/runs/record` | record a Manual or CI/CD run: `{ confirm, name, executionType, executedBy, environment, results: [...] }` (reviewer name / API token required) |
| GET | `/history/tests?search=` · `/history/tests/:id` · `/history/test-case/:aqaId` | test identities; one test's chronological history with evidence, AI analysis, exclusions |
| POST | `/history/tests/:id/merge` | `{ confirm, intoId, reason }` — QA leads only |
| GET | `/history/permissions` | whether the current reviewer is a QA lead |
| GET | `/history/exclusions` · `/results/:id/exclusions` | every exclusion ever made / of one record |
| POST | `/results/:id/exclude` · `/results/:id/restore` | `{ confirm: true, reason }` (≥ 10 characters) — QA leads only; 403 otherwise, 409 when already (not) excluded |

`GET /results/:id` also returns `record`: run, outcome, executed by, exclusion, `resolvedBy`, `isLatest`, the test's `position` and `timeline`.

## Failure analysis and bugs

| Method | Path | Body |
|---|---|---|
| GET | `/failures?status=pending\|approved\|dismissed\|all&from=&to=&storyId=&testCaseId=&runId=&category=&priority=&reviewedBy=&q=&sort=reviewedAt\|createdAt` | review queue (default Pending, priority then oldest first); see [AI_ANALYSIS_REVIEW.md](AI_ANALYSIS_REVIEW.md) |
| GET | `/failures/counts?<same filters>` | `{ pending, approved, dismissed, total }` in the filtered scope |
| POST | `/failures/bulk-review` | `{ confirm: true, requestKey, action: "approve" \| "dismiss", comment?, ids?: [{ id, version }] \| filters?: {…}, expectedCount? }` → `{ requested, updated[], failed[{ id, reason }], replayed }` |
| GET | `/failures/:id/reviews` | review history (previous/new status, actor, individual/bulk, batch) |
| POST | `/failures/:id/reopen` | `{ confirm: true, reason }` — QA leads; not when a bug draft exists |
| POST | `/results/:id/analyze` | (re)run Agent 6 on a failed result |
| POST | `/failures/:id/review` | `{ decision: "approve" \| "confirm_defect" \| "dismiss" \| "accept_fix", comment?, expectedVersion? }` — Pending only (409 if already reviewed or changed); `confirm_defect` creates a bug draft |
| GET | `/bugs` | |
| PATCH | `/bugs/:id` | `title, reproSteps[], expectedResult, actualResult, severity, priority` |
| POST | `/bugs/:id/approve` · `/bugs/:id/reject` | |
| POST | `/bugs/:id/publish` | `{ confirm: true }` (approved bugs only) |

## Reports

| Method | Path | Description |
|---|---|---|
| GET | `/reports` | saved files + stories |
| GET | `/reports/story/:id?format=json\|md\|html` | live report |
| POST | `/reports/story/:id` | save HTML, Markdown and JSON to `data/reports` |
| GET | `/reports/files/:name` | download a saved report |
