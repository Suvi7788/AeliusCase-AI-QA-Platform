# Integration with the Regression Automation Framework

The AeliusCase Playwright smoke/regression pack stays a separate repository. The platform does **not** copy its execution, authentication or navigation code, and does not import it. It integrates through the interface below (`apps/server/src/regression/framework.ts`).

## What the pack looks like (inspected 2026-12-15)

- CommonJS JavaScript, Playwright 1.57, `testDir: ./tests`, `workers: 1` (serial, shared automation cases).
- `ENV` (qa / uat / reg) selects `.env.<ENV>` (`BASE_URL`, `TEST_USERNAME`, `TEST_PASSWORD`) and `storageState.<ENV>.json`; `tests/setup/global-setup.js` logs in.
- 73 page objects in `pages/`, 14 setup/cleanup utilities in `tests/utils/` (e.g. `noteTracker()`), `config/caseTypeProfiles.js` (WCAB, PI, Civil, Employment Law), `config/testCase.js` (logical → per-environment case numbers), data in `data/*.json`.
- 129 spec files / 229 tests.
- `tools/ai-failure-analyzer/run-local.js` runs Playwright then the pack's own failure analyzer (`analysis.json`, schema 6) and keeps Playwright's exit code; it honours `TEST_LOCAL_RESULTS`, `TEST_LOCAL_OUT`, `AI_PROVIDER`.

## Configuration

```ini
REGRESSION_PROJECT_PATH=D:/Aeliuscase-Smoke-Automation/Aeliuscase-Smoke-Automation
REGRESSION_GENERATED_DIR=tests/regression/generated
REGRESSION_ALLOW_PROMOTION=false
ALLOWED_EXECUTION_ENVS=uat
UAT_ALLOWED_HOSTS=<host of BASE_URL in .env.uat>
PRODUCTION_HOST_PATTERNS=
REGRESSION_ANALYZER_PROVIDER=        # mock | claude-cli for the pack's own analyzer during runs
EXECUTION_TIMEOUT_MINUTES=120
```

## The interface

| Operation | How | Changes the pack? |
|---|---|---|
| `status()` | checks the path, `playwright.config.*`, installed `@playwright/test`, the runner, `.env.*` names | no |
| `catalog()` | static parsing of `pages/`, `tests/utils/`, specs, case-type profiles, routes, data keys (no code executed) | no |
| `readSource(rel)` | reads `pages/`, `tests/`, `config/` code files for Agent 4's context (path-guarded) | no |
| `assertEnvironmentAllowed(env)` | env in `ALLOWED_EXECUTION_ENVS`; env name not production-like; reads only `BASE_URL` from `.env.<env>`; host in `UAT_ALLOWED_HOSTS` and not production-like. Registers `TEST_USERNAME`/`TEST_PASSWORD` values with the redactor (never stored or returned) | no |
| `promote(path, code, prevHash)` | writes an approved script to `REGRESSION_GENERATED_DIR/US<id>/<file>.spec.js`; refuses when disabled, when the code lacks the generation marker, when the target was not written by the platform, or when it was edited since the last promotion | **yes — only this, only after approval** |
| `listTests(files)` | `node node_modules/@playwright/test/cli.js test --list --reporter=json <files>` — list mode only loads tests; **global setup does not run, nothing reaches UAT** | no |
| `execute(request)` | see below | writes only `storageState.uat.json` (the pack's own global setup does this on every run) |

### Execution request → structured result

The platform runs, with the working directory set to the pack:

```
node tools/ai-failure-analyzer/run-local.js <spec files> --grep "\[AQA-(?:12|13)\]" --reporter=list,junit,json,html --output=<run-dir>/test-results
```

with environment `ENV=uat` (`CI` is deliberately not set: the pack enables 2 retries under CI), optional `--headed`, `PLAYWRIGHT_JSON_OUTPUT_FILE`, `PLAYWRIGHT_JUNIT_OUTPUT_FILE`, `PLAYWRIGHT_HTML_OUTPUT_DIR`, `TEST_LOCAL_RESULTS`, `TEST_LOCAL_OUT` all pointing into `data/evidence/exec-<id>/`. Playwright gives these variables precedence over the config's `outputFile`, so the pack's own `results.xml`, `playwright-report/` and `ai-analysis/` are **not** touched. The child environment contains none of the platform's secrets (`AZURE_DEVOPS_*`, `ANTHROPIC_*`, `APP_API_TOKEN`, …). If `run-local.js` is missing, Playwright's CLI is called directly.

Results are read from the JSON report (status, duration, retries, error, stack, stdout, annotations, screenshots, traces, videos) and joined with the pack's `analysis.json` per test title. Each result is mapped to a platform test case through the `aqa-test-case` annotation (or `@AQA-<id>`). Requested cases without a result become **Blocked** (run failed globally) or **Not Run**.

One execution runs at a time; queued executions wait. A run still marked running when the server restarts is marked failed.

### Broader regression

Scope "Broader regression" runs the existing pack with a `--grep` (e.g. `@smoke`) over all of `tests/`, through the same approval, environment guard and evidence collection.

## Recommended (optional) changes to the pack — not made

These would improve the integration but were **not** applied, since the pack must not be modified without your approval:

1. Add `tests/regression/generated/` to the pack's README and to code review guidelines (generated specs carry a `@generated-by aeliuscase-ai-qa-platform` header).
2. Expose the dedicated automation case alias (`config/testCase.js`) for UAT PI/Civil/Employment cases in `qa` and `reg` too, so generated case-type tests can run there.
3. Optionally add `@regression` tags to specs that should be part of a broader regression grep.
