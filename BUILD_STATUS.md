# Build status

_Last updated: 2026-12-17_

Legend: **Done (live)** = verified against the real system · **Done (mocked)** = implemented, verified only against mocks · **Pending live** = needs credentials/approval to verify live.

## Phases

| Phase | Scope | Status |
|---|---|---|
| 1 | Monorepo, SQLite + migrations, configuration, Azure DevOps client, User Story retrieval | **Done (live)** — connected to project "AeliusCase"; US 26511 retrieved read-only |
| 2 | Agent 1 analysis, existing test case retrieval, impact analysis, duplicate detection, Agent 2 generation | **Done (live)** — US 26511 analysed and 11 cases generated with the Claude CLI provider |
| 3 | Review/approval, Azure test case creation, plan + requirement suite | Review/approval **done (live)** (AQA-1…10 approved). Publishing **done (mocked)**, not yet run live (writes are now enabled in `.env`) |
| 4 | Framework integration, script generation, validation, promotion, `--list`, mapping registry, automation association | **Done (live)** — script v3 generated with UAT feedback, validated, promoted into the pack, listed (10 tests). Azure association **mocked** |
| 5 | UAT execution orchestration, results, evidence, execution dashboard | **Done (live)** — 22 UAT executions (headed, one by one) |
| 6 | Failure analysis, fix proposals, bug drafts, Azure reporting | Analysis **done (live)**; bug publishing and Azure test-run publishing **mocked** |
| 7 | Tests, security review, error handling, documentation, deployment | Done |
| 8 | **Execution evidence, screen recording, Trace Viewer, AI failure analysis dashboard** | **Done (live)** — see below |
| 10 | **AI analysis review queue: bulk approve/dismiss, filters, priority order, audit** | **Done** — live data migrated; workflows verified with mocks; see below |
| 9 | **Execution history management, test runs, latest result tracking** | **Done** — live data migrated; workflows verified with mocks; see below |

## Phase 8 — evidence feature

| Requirement | Status | Verification |
|---|---|---|
| Evidence capture via Playwright native options, pack config untouched | Done (live) | Per-run config loads the pack config and sets video/screenshot (full page)/trace (with screencast frames)/retries; real UAT runs #21–22 |
| Screenshots: full page + viewport, path recorded, viewable, original openable | Done (live) | Real 1280×720 failure screenshot and viewport frame extracted from the real trace, shown in the gallery and full-size viewer (browser check) |
| Video per attempt, associated with test case / story / execution, player, download, finalised | Done (live) | Real WebM plays and seeks (byte ranges, 206) in the browser; download works |
| Trace: download + open in Trace Viewer | Done (live) | Self-hosted Trace Viewer (from the pack's Playwright) loaded a real 2.4 MB trace with its actions; download returned a valid zip |
| Trace data: timeline, console, page errors, network failures, locators, durations | Done (live) | Real UAT trace: 72–74 steps, 277–336 console messages, 15–40 failed requests; WebSocket tokens stripped |
| AI failure analysis service (7 questions, inconclusive, evidence only) | Done (live) | Claude CLI with screenshots (Read-only, confined), page snapshot, trace DOM styles, retry history; result #11/#21 explained correctly (see Known issues 1) |
| Test Execution Details page (summary, gallery, analysis, timeline, logs) | Done (live) | Browser check of results #11 and #21 |
| Dashboard: totals, failure rate, most failing, recent failed, classifications, awaiting; all clickable; filters | Done (live) | Browser check; filters on Test Results |
| Structured storage `data/executions/US-…/execution-…/TC-…/attempt-…/` + result.json/analysis.json, metadata in DB, store interface for cloud | Done (live) | Execution #21 folder tree verified |
| Retention / cleanup policies; sensitive data protection | Done (mocked) | Integration test 18 (30/90-day policies, 410 for removed files, records kept) |
| Retries: all attempt evidence kept; flaky marked | Done — retries **live** (2 failed attempts of AQA-1 both kept); flaky (fail→pass) **mocked** only (test 17): cannot be forced on UAT |
| Backfill of executions made before the feature | Done (live) | Executions #1–20 got attempts, timelines, console and network data from their real reports/traces |

## Phase 9 — execution history, test runs, latest results (2026-12-16)

Design and rules: [docs/EXECUTION_HISTORY.md](docs/EXECUTION_HISTORY.md). Migration `0003_execution_history`.

| Requirement | Status | Verification |
|---|---|---|
| Test Run entity (Run ID, name, type, requested / approved / **executed by** kept separate, times, environment, counts incl. timed out, overall status, story, plan, suite) | Done (live data) | `execution_requests` extended (no duplicate table). The 55 existing runs were named, typed (Retest derived from history: 29 runs) and attributed to the runner identity |
| Stable test identity (automation id → AQA id → Playwright id → file+title; aliases; merges) | Done | All 58 existing records mapped to 14 identities; rename/move with an id keeps history, merge for id-less renames (integration H4, unit) |
| Latest execution and last valid execution per test, materialised, never overwriting history | Done (live data) | `test_latest_results`; US 26511: AQA-1…10 latest Passed with their earlier failures kept; deleteNote tests latest Timed Out |
| Blocked / Not Run separate from valid results | Done (mocked runs) | Integration H2 (crashed run → Blocked, omitted test → Not Run, last valid stays Passed); unit tests |
| Timed out reported separately | Done (live data) | 3 existing records flagged from their final attempt (#40, #55, #56); stored status unchanged |
| Two dashboard perspectives + excluded count, never combined | Done (live) | Browser check of the live dashboard: current 12/14 passed (2 timed out); history 58 executions, 28 failures + 3 timed out |
| Execution Centre: Latest Results / All Executions / Test Runs, combinable filters, reset | Done (live) | Browser check on live data; filter combinations in integration H1 |
| Test history (chronological, evidence, AI analysis) and compare two executions | Done (live) | Browser check: AQA-8 history, RUN-000040 vs RUN-000052 side by side with screenshot, video and AI analysis |
| Retest resolution: failure kept, "resolved in RUN-…", evidence and analysis untouched | Done | Integration H1 (evidence downloadable, analysis present); live AQA-8 shows 4 failures resolved in RUN-000043 |
| Exclusions: QA leads only, reason, reversible, audited, still visible | Done (mocked) | Integration H3 (403/400/409, recalculation, restore, audit, snapshot of records/attempts/evidence/analyses unchanged). Enabled on this installation (`QA_LEADS=Suvi Dison`); not used on live data yet |
| Manual and CI/CD runs (recorded results, executor required) | Done (mocked) | Integration H4 |
| No deletion or overwrite of history; evidence preserved | Done (live) | Database backed up first (`data/backups/aqa-before-0003-2026-12-16.sqlite`); after migration: 55 runs, 58 records, 90 attempts, 381 attachments, 32 analyses — identical |
| Azure DevOps bugs not closed by a passing test | Done | No code path changes bug status on results |

## Phase 10 — AI analysis review queue (2026-12-17)

Design: [docs/AI_ANALYSIS_REVIEW.md](docs/AI_ANALYSIS_REVIEW.md). Migration `0004_analysis_review` (database backed up first: `data/backups/aqa-before-0004-2026-12-16.sqlite`).

| Requirement | Status | Verification |
|---|---|---|
| Review status Pending / Approved / Dismissed separate from the AI outcome | Done (live data) | Migrated: 29 pending, 3 dismissed (reviewer and time from the audit log); AI fields unchanged by reviews (integration R2) |
| Selection, select all visible, clear, approve/dismiss selected, approve/dismiss all in filtered scope, confirmation with count | Done | Browser check on live data (dialog opened and cancelled; no write request sent); integration R3, R4 |
| Only Pending processed; failures reported; list, counts and dashboard refreshed; selection cleared | Done (mocked) | Integration R3 (already-approved record reported as failed), R4 |
| Duplicate bulk actions prevented; concurrent reviewers cannot overwrite | Done (mocked) | Unique request key → replay without changes (R3); conditional update on status + version → 409 (R2, R3) |
| Filters (status, dates, story, test case, run, classification, priority, reviewed by, keyword), combinable, Pending default | Done | Integration R1, R4, R5; browser check |
| Sorting: Pending by priority then oldest; reviewed by review date or analysis date | Done | Integration R1, R5; unit test for the priority rule |
| Audit history (previous/new status, reviewer, time, comment, individual/bulk) and authorised reopen | Done (mocked) | Integration R6 (403 non-lead, 400 no reason, 409 with bug draft) |
| Dashboard Pending / Approved / Dismissed counts | Done (live) | Dashboard section; equals `/failures/counts` (R6) |
| Nothing deleted | Done | Counts unchanged after migration (32 analyses, 58 results, 381 attachments) and after every test action (R6) |
| Behaviour change | — | Reviewing an already-reviewed analysis is now refused (409) instead of silently re-applied; test 13 updated |

## Phase 11 — workflow improvements (2026-12-17 … 2026-12-18)

| Change | Verification |
|---|---|
| Accept script fix feeds regeneration; **Script fixes** tab tracks each accepted fix: Regenerate → Review & promote → Rerun → Verified / Still failing (nav badge, links from AI Analysis) | Integration 11e; live: US 26559 fixes #33–#83 verified across v8–v10 |
| Run Tests: bulk approve, **Running & queued** panel with cancel/stop (selected or all) | Integration 11d; browser check with writes blocked |
| Searchable user-story dropdown on Test Cases, Run Tests, Execution Centre, AI Analysis | Browser check |
| Automation Management: current versions only (older ones "replaced by #N" behind a switch) | Browser check |
| Result page: recording preview skips the blank start; **Steps followed** with the failed step in red; test.step markers required in generated scripts | Browser check on results #233/#236 |
| **Confirm defect & draft bug** from a result: prefilled, one action per step (reorderable), evidence chooser incl. videos; reported as a **child of the user story** with the project's own severity values | Integration 13, 13b; unit tests; live: bug draft #1 reported as Azure DevOps bug 26893 |
| Regression pack (with approval): login handles UAT's "Active Session Detected" prompt; login.spec.js reads credentials from .env | Live runs RUN-000097 onward; login.spec passed on UAT |

## Phase 12 — AI QA Assistant (2026-12-20)

Design and usage: [docs/AI_QA_ASSISTANT.md](docs/AI_QA_ASSISTANT.md). Migration `0005_assistant_chat` (database backed up first: `data/backups/aqa-before-0005-2026-12-20.sqlite`).

| Requirement | Status | Verification |
|---|---|---|
| Sidebar page, chat UI (history, new/reopen/rename/delete, suggestions, Enter/Shift+Enter, progress, errors, Markdown tables/code) | Done | Browser check on live conversations |
| Uses the configured provider (claude-cli / Anthropic / mock) through the existing agent runner; context across follow-ups | Done (live) | Live claude-cli · claude-opus-5-5: investigation of AQA-41 (3 read tools + failure screenshot), follow-up "go with step 2" (2 searches) |
| Controlled tool registry: 13 read, 11 write tools, validated input, named-actor check for writes, audit | Done | Integration A1–A4 (registry has no shell/SQL/file/code tool; unknown tools refused) |
| Writes only proposed; run on explicit confirmation as the confirming user, with QA edits re-validated; never twice; reject runs nothing | Done | Integration A2 (edited test case created as draft, audited), A3 (no name / invalid edit / read / rejected → nothing runs); live: proposal #15 (edit AQA-13) reviewed and rejected, AQA-13 unchanged |
| Test case creation with duplicate check; bug drafts (from result or described) with similar-bug search; automation generation/promotion; script-fix acceptance; UAT runs | Done (mocked) | A1 (bug draft proposal), A2 (test case), A3 (automation proposal); live: Claude found existing coverage (AQA-13) and the already-reported bug (26893) instead of duplicating |
| Results shown from the server (ids, statuses, approval still required, Azure links), not the model's claim | Done | A2 (result fields); result cards per tool |
| Conversation persistence with related story / test case / run / Azure ids; restart recovery; secrets redacted | Done | A1 (refs), A4 (PAT redacted), A5 (interrupted reply marked failed) |
| Streaming | Not done | Providers return structured output; step progress is shown instead |

## Test results

`npm test` — **90 passed, 0 failed** (Vitest, 2026-12-20). Server and web typecheck clean.

- AI QA Assistant: 5 integration tests A1–A5 (**mocked** provider = rule-based assistant, labelled; fake Azure DevOps). Live checks with claude-cli are listed in Phase 12.
- Bugs from results: 13b (draft, edit, gated publish, parent link, evidence choice, severity mapping); unit tests for one-action repro steps and severity mapping.

- AI analysis review queue: 1 unit test (priority rule) and 6 integration tests R1–R6 (**mocked**: Pending default and priority order, individual approve/dismiss with stale-version and already-reviewed refusal, bulk selected with partial failure and duplicate replay, dismiss-all under filters with scope-change refusal, filters/sorting, audit history, reopen, dashboard counts, no deletions).
- Execution history: 7 unit tests (repeated executions, fail→pass, time-outs, Blocked/Not Run vs last valid, exclusions and revocation, run status, automation ids) and 5 integration tests H1–H5 (**mocked** runs through the real REST API and a fake Playwright CLI with controllable outcomes).
- `apps/server/test/unit.test.ts` (38): formatting, redaction, path guard, config secrecy, similarity/duplicates, agent fallbacks, script validator (incl. false-positive regressions), context selection, catalogue, UAT/production guard, promotion protection, Playwright JSON parsing, failure rules/guardrails, page-snapshot sanitising.
- `apps/server/test/integration.test.ts` (27, **MOCKED**: in-memory fake Azure DevOps, mock AI, fake regression pack with a stand-in Playwright CLI producing real-format reports, videos, traces and page snapshots): the full workflow plus evidence filing per attempt, trace parsing, analysis details, video byte ranges, flaky retries, retention, headed flag, UAT-feedback regeneration, Anthropic request shape.

## Live findings on US 26511

- **QA decision (2026-12-16):** a green badge (green background, white text) satisfies "Last View content in green". AQA-1…6, 8 and 10 were updated, dated and attributed, and re-approved.
- **All 10 automated tests pass on UAT:** AQA-1…7 and 9 in executions #33–#41 (script v5); AQA-8 and AQA-10 in #43–#44 (script v6, which changes only those two tests). **Final full run on v6 (2026-12-16): all 10 passed on the first attempt, headed, one by one, in executions #45–#54 (no retries, none flaky).** The app renders the badge as `rgb(0, 128, 0)` with white text, confirmed from the trace's DOM snapshot with UAT's real CSS.
- Script fixes along the way: v5 corrected a generated transparency check that treated `rgb(0, 128, 0)` as transparent; v6 treats the Active/Closed/Sub In/Sub Out tabs as filtered views of the Recent Cases list and uses the note tracker for AQA-8 cleanup.
- **Note deletion on UAT, reproduced by the pack's own spec (execution #55, 2026-12-16, headed):** `tests/case/notes/deleteNote.spec.js`: "Delete Note from Note List" and "Delete Note from Note Tile" failed in both attempts; "Delete Settlement Note" and "Delete Negotiation Note" passed. Evidence: the confirmation "Are you sure you want to delete this note ID 1386 ?" appears, Proceed is clicked and the dialog closes, but no `DELETE /api/CaseNote/1386` is sent and the note stays listed (trace network log + failure screenshot). The tracker's own API call `DELETE /api/CaseNote/1386` then returned 200, so the note is deletable server-side. Likely a UI defect in case-note deletion; awaiting QA confirmation before any bug is raised. Same behaviour as AQA-8 run #40.
- No bug was created for US 26511.

## Integration status

| Integration | Status |
|---|---|
| Azure DevOps | Configured; read verified live; `AZURE_DEVOPS_WRITE_ENABLED=true` set in `.env` but no write has been performed yet |
| AI provider | `claude-cli` (`claude-opus-5-5`), live; screenshots and page snapshots enabled in `.env` |
| Regression pack | Configured; promotion enabled; UAT host `uat.aeliuscase.com` allow-listed; one generated file promoted: `tests/regression/generated/US26511/us26511-regression.spec.js` (uncommitted in the pack) |

## Known issues and limitations

1. Case-note deletion from the Notes list / Note tile sends no DELETE on UAT (reproduced by the pack spec, execution #55); awaiting QA decision on a bug.
2. No user authentication / SSO: the reviewer name attributes actions but is not authenticated. Keep the server on loopback or behind `APP_API_TOKEN` + reverse proxy.
3. trace.zip files with screencast frames are large (≈25 MB per failed attempt on UAT) and contain session cookies/headers; access is limited to the platform; retention removes them after 90 days.
4. Video is not sent to the AI (models do not take video); the trace screencast frame at the failure is used instead.
5. A real flaky (fail→pass) run has not occurred yet; that path is verified with mocks only.
6. Azure DevOps publishing of test cases, automation association and test runs is verified only against the fake. Bug reporting is live (bug draft #1 → Azure DevOps bug 26893, 2026-12-18).
7. Results publishing supports one test plan per execution; executions run one at a time on the server machine.
8. Claude CLI token usage reporting is incomplete (cached input not counted).
9. QA leads: `QA_LEADS=Suvi Dison` (set 2026-12-16). Only QA leads can exclude/restore results and merge identities. Exclusions have not been used on live data yet.
10. Execution history is computed in memory from all records (fine for thousands of records; for very large histories move the views to SQL window queries).
11. Recorded Manual / CI/CD runs carry results only (no evidence import yet).
12. Windows: stopping `npm run dev` can leave child processes holding ports 4100/5173 — stop them by PID (see TROUBLESHOOTING).
13. AI QA Assistant: no token streaming; replies take one to four model calls (minutes with the CLI). Coverage checks are word-similarity based (Claude also reads the story's test cases). It cannot edit Azure DevOps bugs after reporting or edit script code directly.
14. UAT allows one session per user: a manual login with the automation account during a run signs the run out.

## Remaining requirements

1. QA decision on the case-note deletion finding (execution #55): raise a bug (approval required) or investigate manually.
2. First live Azure DevOps publish in a disposable test plan.
3. SSO before exposing the platform beyond this machine.
4. Optional: add `@TID:` tags / `test-id` annotations to pack tests not generated by the platform, so renames never split their history.
5. Git: committed up to the user manual (1abd159); everything since 2026-12-17 is uncommitted in the platform and (login changes) in the regression pack.
