# Test execution evidence, screen recording and AI failure analysis

Every executed test can be opened from the dashboard (**Test Results → a row**, or any failed test on the Dashboard) to see exactly what happened: real screenshots, the browser recording, the Playwright trace, the step timeline, logs, and the AI's evidence-based explanation.

## 1. Capture (Playwright native, no separate recorder)

The platform never edits the regression pack's `playwright.config.js`. For each execution it writes a small config into the run folder (`data/evidence/exec-<id>/playwright.aqa-evidence.config.cjs`) that **loads the pack's config unchanged** and only sets the evidence options, then passes it with `--config`. Paths in the pack config are made absolute so nothing else changes.

| Setting (`.env`) | Values (default) | Playwright option |
|---|---|---|
| `EXECUTION_VIDEO` | `on` · `retain-on-failure` (default) · `pack` | `use.video` |
| `EVIDENCE_SCREENSHOT` | `only-on-failure` (default) · `on` · `pack` | `use.screenshot = { mode, fullPage: true }` (full page) |
| `EVIDENCE_TRACE` | `retain-on-failure` (default) · `on` · `pack` | `use.trace = { mode, screenshots: true, snapshots: true, sources: true }` |
| `EXECUTION_RETRIES` | empty = pack setting (0 locally) · `0`–`5` | `--retries=N` |

`retain-on-failure` keeps the trace of **every** failed attempt (the pack's own `retain-on-first-failure` keeps only the first). Trace screencast frames are switched on so the **viewport at the failure** can be extracted.

Captured per attempt: full-page failure screenshot, viewport frame at failure (from the trace), video (WebM), trace.zip, Playwright page snapshot (`error-context.md`), test stdout/stderr, error message, stack trace, failing file:line, start time, duration, attempt number. Parsed from the trace: step timeline (test steps, API calls, assertions, durations, locators, errors), browser console messages, uncaught page errors, failed/aborted network requests.

Videos are finalised by Playwright when the browser context closes, before the JSON report is written; the platform ingests evidence only after the run has ended.

## 2. Storage

```
data/executions/
  US-26511/
    execution-021/
      TC-AQA-1/
        result.json            summary, status, flaky flag, attempts and their files (sha256)
        analysis.json          latest AI failure analysis
        attempt-1/
          screenshots/         test-failed-1.png (full page), viewport-at-failure.jpeg
          videos/              video.webm
          traces/              trace.zip
          logs/                error-context.md, test-output.log, browser-console.log, network-failures.json
        attempt-2/ ...         every retry, including a passing retry after a failure
  regression/                  broader (grep) runs without a user story
```

- Metadata lives in the database (`execution_results`, `execution_attempts`, `attachments` with size, sha256, attempt link and retention state); paths are store keys relative to `data/`.
- `apps/server/src/evidence/store.ts` defines an `EvidenceStore` interface (put / read with byte range / remove / exists). `LocalEvidenceStore` is the implementation today; an S3 or Azure Blob store can implement the same interface without changing callers.
- Raw Playwright output (HTML report, JUnit, JSON, console log) stays in `data/evidence/exec-<id>/`. Executions made before this feature keep their files there and were back-filled (attempts, timelines, logs) at start-up.

### Retention

| Setting | Default | Meaning |
|---|---|---|
| `EVIDENCE_PASSED_KEEP` | `all` | Evidence of passing attempts kept at ingestion: `all`, `screenshots`, `none` |
| `EVIDENCE_RETENTION_DAYS` | 90 | Files of failed / flaky / blocked results are removed after N days (0 = keep) |
| `EVIDENCE_RETENTION_DAYS_PASSED` | 30 | Files of cleanly passed results are removed after N days (0 = keep) |

Retention runs at start-up and daily; `POST /api/evidence/cleanup { "dryRun": true }` previews it. Only **files** are removed: results, attempts, analyses and the attachment rows (marked `deletedAt`) remain, and the UI shows "removed by retention". A flaky result is kept for the longer period because its failed attempt is the evidence.

### Retries and flaky tests

If attempt 1 fails and attempt 2 passes, the result is **Passed** and marked **Flaky** (Playwright's `flaky` outcome). Both attempts, with all their evidence, are stored and shown as tabs; the failure evidence is never discarded. The AI analyses the last failed attempt and receives the retry history.

### Sensitive information

- Text taken from traces, logs and console messages is redacted (registered secrets, credential patterns); URLs lose their query strings (WebSocket `access_token` values included).
- Screenshots, videos and trace.zip files are kept as produced by Playwright (they cannot be redacted without altering evidence). **trace.zip contains network data, including request headers and cookies of the automation session.** Access is limited to the platform (loopback by default, `APP_API_TOKEN` otherwise); do not share these files outside the QA team.
- The `.env.<ENV>` credentials of the pack are never read into evidence; their values are registered for redaction.

## 3. Viewing

- **Test Results** (`/results`): every executed test with filters for user story, test case, module, case type, environment, date range, failure classification, status, flaky, awaiting investigation.
- **Test Execution Details** (`/results/:id`): execution summary (test case, story, module, case type, environment, status, duration, start/end, attempts, script), AI failure analysis, one tab per attempt with the evidence gallery (thumbnails → full-size viewer → original), video player (seekable: the server supports HTTP byte ranges) with download, trace download and **Open in Playwright Trace Viewer**, the execution timeline, and technical logs (assertion details, stack trace, Playwright output, browser console, network failures).
- **Playwright Trace Viewer**: served by the platform at `/trace-viewer/` from the regression pack's own Playwright installation, so it always matches the version that recorded the trace. It runs in the browser and loads the trace from `/api/attachments/<id>`; nothing is uploaded. It shows the action timeline, before/after DOM snapshots, network, console, durations, locators and assertion failures. Offline: `npx playwright show-trace trace.zip`.

## 4. AI failure analysis

`apps/server/src/agents/failure-analyzer.ts` + `services/failures.ts`. Runs automatically after each execution for every failed result; **Re-analyse** on the details page runs it again (history is kept).

Evidence sent (when available): test case id, title, steps and expected results; user story; error message, stack trace, failing line; test output; retry history; the trace timeline around the failure; browser console errors and page errors; failed network requests; with `AI_SEND_PAGE_SNAPSHOTS=true` the Playwright page snapshot and the trace DOM elements matching the failure (tag, class, inline style); with `AI_SEND_SCREENSHOTS=true` the real full-page failure screenshot and the viewport frame. Video is not sent (models do not take video); the trace's screencast frame is the extracted frame at the failure.

Output: what happened, failed step, expected vs actual, root cause, detailed category (8) and the QA classification (application defect / automation defect / environment issue / test data issue / inconclusive), confidence with supporting evidence, recommended action, investigation steps, a script fix (automation failures) or a bug draft (application defects). Rules: evidence only; "inconclusive" when the evidence does not decide; an application defect needs confidence ≥ 0.75 and evidence; a requirement-interpretation mismatch is not called a defect. Nothing is published from the analysis.

With the Claude CLI provider, images are written into the CLI's private temporary working directory and opened with the **Read** tool only. `Read` is **not** pre-approved (that would allow reading any file); reads outside the working directory need a permission that `--permission-prompts none` denies. This was verified: the model read the screenshot and was refused `C:/Windows/win.ini`.
