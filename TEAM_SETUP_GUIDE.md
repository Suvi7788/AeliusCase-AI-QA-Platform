# AeliusCase AI QA Platform — Team Setup Guide

This guide is for QA team members who join the platform. Everything below comes from the code in this repository. Detailed references: [docs/SETUP.md](docs/SETUP.md), [docs/AZURE_DEVOPS_SETUP.md](docs/AZURE_DEVOPS_SETUP.md), [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

> **Read this first: how the team shares data**
>
> The platform stores **all** of its data on the machine the server runs on. That includes test cases, User Stories, Test Runs, results, AI analyses, approval and dismissal statuses, screenshots, videos, traces and reports:
>
> - Database: a **SQLite file**, `<DATA_DIR>/aqa.sqlite` ([apps/server/src/config.ts](apps/server/src/config.ts), [apps/server/src/db/client.ts](apps/server/src/db/client.ts))
> - Evidence and reports: the **local folders** `<DATA_DIR>/evidence`, `executions`, `staging` and `reports`
>
> There is no central database server and no cloud evidence storage. **The team shares data by using one shared server instance** ([docs/SETUP.md › Deployment](docs/SETUP.md)). Team members do not each run their own copy.
>
> If you clone the repository and run `npm run dev` on your own machine, the server **creates a new, empty database** in your `data/` folder. Your copy is completely separate from the team's records. Use it only for development work on the platform itself.

---

## 1. Project overview

The platform turns an Azure DevOps User Story into QA work. It generates regression test cases with AI, writes Playwright automation, runs it against UAT, analyses failures with AI, and publishes results and bugs back to Azure DevOps after QA approval.

| Area | Technology (from `package.json` files) |
|---|---|
| Monorepo | npm workspaces: `apps/server`, `apps/web`, `packages/shared` |
| Backend | Fastify 5, TypeScript, run with `tsx` (dev) or `tsup` build (prod) |
| Database | SQLite via `better-sqlite3` 13 + Drizzle ORM 0.45, migrations in `apps/server/drizzle/` |
| Frontend | React 19, Vite 8, Mantine 9, TanStack Query, React Router 7 |
| Shared types | `packages/shared` (zod 4 schemas) |
| AI | `anthropic` (API key), `claude-cli` (signed-in Claude Code CLI) or `mock` |
| Test execution | The separate Playwright regression pack at `REGRESSION_PROJECT_PATH` |
| Tests | Vitest (`npm test`) |

**Configuration files**

| File | Purpose |
|---|---|
| `.env` (git-ignored) | All runtime configuration and secrets. The server reads it from the repository root. |
| `.env.example` | Template listing every supported variable |
| `apps/server/src/config.ts` | How every variable is parsed, plus defaults |
| `apps/web/vite.config.ts` | Dev UI port 5173 and the proxy from `/api` to `127.0.0.1:4100` |
| `apps/server/drizzle.config.ts` | Migration generator config (SQLite dialect) |

---

## 2. Software prerequisites

| Software | Needed by | Requirement |
|---|---|---|
| Web browser | Everyone | Any current browser |
| Node.js | Machines that run the server, and platform developers | `>= 20.11` (`engines` in `package.json`). Node 24 is in use. |
| npm | Same | Comes with Node. The repo uses `package-lock.json`, so use **npm**, not yarn or pnpm. |
| Git | Platform developers | Any recent version |
| Regression pack | Only the machine that **executes** tests | A checkout of the AeliusCase Playwright pack with `npm ci` and `npx playwright install chromium` run inside it |
| Claude Code CLI | Only if `AI_PROVIDER=claude-cli` | Installed and signed in on the server machine |

`better-sqlite3` is a native module. Prebuilt binaries exist for common Node versions. If one is missing, npm compiles it, which needs the Visual Studio Build Tools (C++ workload) on Windows.

---

## 3. Which setup do you need?

| You want to… | Setup |
|---|---|
| Review test cases, run tests, approve or dismiss AI analyses, read reports | **A. Use the shared instance.** You only need a browser, the URL, the API token and your reviewer name. No clone and no `.env`. |
| Change the platform's code | **B. Developer setup.** Clone it, install it and run it locally with your **own** local data and **your own** credentials. |
| Host the shared instance | **C. Shared server setup** (one person or machine for the whole team) |

> **Current state (checked 2026-12-17):** the only running instance is on the original author's machine. It listens on `127.0.0.1` with no API token, so **other machines cannot reach it yet**. Setup C has to be done before team members can use setup A. See §8.

---

## 4. First-time Git clone (setups B and C)

The repository is hosted at `origin` (`git remote -v`). Ask the repository owner for access.

```bash
git clone <repository-url> "AeliusCase AI QA Platform"
cd "AeliusCase AI QA Platform"
git checkout main
```

## 5. Pulling updates (existing members)

```bash
git checkout main
git pull --ff-only
npm ci                      # only if package.json or package-lock.json changed (see §17)
git diff HEAD@{1} --stat -- .env.example apps/server/drizzle/   # did configuration or migrations change?
```

---

## 6. Dependency installation

From the repository root:

```bash
npm ci          # exact versions from package-lock.json; installs all three workspaces
```

Use `npm install` only when you are intentionally adding or upgrading a package, and commit the updated `package-lock.json` with that change.

Optional checks:

```bash
npm run typecheck
npm test        # uses in-memory databases and fakes; never touches data/ or Azure DevOps
```

---

## 7. Environment configuration

```bash
# Only if .env does not exist yet. Never overwrite an existing .env.
test -f .env || cp .env.example .env          # Git Bash
if (-not (Test-Path .env)) { Copy-Item .env.example .env }   # PowerShell
```

Then edit `.env`. The variables, grouped:

| Group | Variables | Notes |
|---|---|---|
| Server | `PORT` (default 4100), `HOST` (default 127.0.0.1), `APP_API_TOKEN`, `DATA_DIR` (default `./data`), `LOG_LEVEL` | The server **refuses to start** on a non-loopback `HOST` without `APP_API_TOKEN` |
| Azure DevOps | `AZURE_DEVOPS_ORG_URL`, `AZURE_DEVOPS_PROJECT`, `AZURE_DEVOPS_PAT`, `AZURE_DEVOPS_API_VERSION`, `AZURE_DEVOPS_WRITE_ENABLED`, `AZURE_DEVOPS_WORK_ITEM_PREFIXES`, `AZURE_DEVOPS_TEST_PLAN_ID`, `AZURE_DEVOPS_AREA_PATH`, `AZURE_DEVOPS_ITERATION_PATH`, `AZURE_DEVOPS_ATTACH_EVIDENCE` | The first three are required for Azure DevOps features |
| AI | `AI_PROVIDER`, `ANTHROPIC_API_KEY`, `AI_MODEL`, `AI_EFFORT`, `AI_REFUSAL_FALLBACK`, `AI_TIMEOUT_MS`, `AI_SEND_SCREENSHOTS`, `AI_SEND_PAGE_SNAPSHOTS`, `CLAUDE_CLI_PATH` | `auto` = `anthropic` if a key is set, otherwise `mock` (labelled MOCK in the UI) |
| Execution | `REGRESSION_PROJECT_PATH`, `REGRESSION_GENERATED_DIR`, `REGRESSION_ALLOW_PROMOTION`, `ALLOWED_EXECUTION_ENVS`, `UAT_ALLOWED_HOSTS`, `PRODUCTION_HOST_PATTERNS`, `REGRESSION_ANALYZER_PROVIDER`, `EXECUTION_TIMEOUT_MINUTES`, `EXECUTION_RETRIES` | `UAT_ALLOWED_HOSTS` must be set before any execution is allowed |
| Evidence and history | `EXECUTION_VIDEO`, `EVIDENCE_SCREENSHOT`, `EVIDENCE_TRACE`, `EVIDENCE_PASSED_KEEP`, `EVIDENCE_RETENTION_DAYS`, `EVIDENCE_RETENTION_DAYS_PASSED`, `EXECUTOR_ID`, `QA_LEADS` | Retention deletes **files** only; database records are never removed |

`.env` gotcha: `#` starts a comment, so quote values that contain it, for example `AZURE_DEVOPS_WORK_ITEM_PREFIXES="US,AB#,#"`.

---

## 8. Credential setup

The platform has **no per-user login accounts**. The credentials work like this:

| Credential | Where it lives | Who needs it |
|---|---|---|
| `APP_API_TOKEN` | Server `.env`. Users type it into the **API token** box at the top of the UI (kept in the browser's sessionStorage for that tab session). | One shared token per instance. The shared-server owner gives it to team members through a secure channel (password manager), **never** by chat or email. |
| Reviewer name | Typed into the name box at the top of the UI (kept in localStorage, sent as the `X-QA-User` header) | Everyone. Approvals, dismissals and exclusions are recorded against this name. Use your **own real name**. |
| QA lead rights | `QA_LEADS` in the server `.env` (comma-separated names) | Leads only. They can exclude and restore results and merge test identities. Your reviewer name must match an entry exactly (case-insensitive). |
| `AZURE_DEVOPS_PAT` | Server `.env` | The **server** only. Every Azure DevOps read and write runs as the PAT's owner. For the shared server, use a team or service-account PAT, not a personal one. In developer setup B, create **your own** PAT. |
| `ANTHROPIC_API_KEY` | Server `.env` | Only if `AI_PROVIDER=anthropic` (or `auto`) |
| Claude CLI sign-in | The server machine's Claude Code login | Only if `AI_PROVIDER=claude-cli` |

**Azure DevOps PAT scopes** ([docs/AZURE_DEVOPS_SETUP.md](docs/AZURE_DEVOPS_SETUP.md)): Work Items **Read** and Test Management **Read**. Add **Read & Write** on both only if this instance publishes (`AZURE_DEVOPS_WRITE_ENABLED=true`). Writes still need an approval in the UI.

> The reviewer name is **self-declared**: the server does not verify it. Anyone with the API token can type any name. Treat the token as the only real access control, and keep `QA_LEADS` short.

Never copy another team member's `.env`, because it contains their PAT. Never paste secrets into chat, tickets or commits.

---

## 9. Shared database configuration

- Engine: SQLite (WAL mode), one file at `<DATA_DIR>/aqa.sqlite`. There is no connection string, host or database password.
- Sharing model: **one server process owns the file.** Everyone else uses that server over HTTP.
- **Do not** point `DATA_DIR` at a network share (SMB, OneDrive, etc.) to "share" the database between several servers. SQLite in WAL mode is not safe across machines, and several servers would also run Playwright executions in parallel, which the pack does not support ([docs/SETUP.md](docs/SETUP.md): "single-instance by design").
- Moving to a real central database (PostgreSQL) is possible but is a code change ([docs/SETUP.md › Moving to PostgreSQL later](docs/SETUP.md)).

### Setting up the shared instance (setup C, done once, by the instance owner)

1. On the host machine: install Node, clone this repo and the regression pack, and run `npm ci && npm run build`.
2. `.env`: `HOST=0.0.0.0` (or the machine's address) and a long random `APP_API_TOKEN`. Use a team PAT, and set `QA_LEADS`, `UAT_ALLOWED_HOSTS` and `REGRESSION_PROJECT_PATH`.
3. To keep the **existing** records, stop the old server and copy the whole existing `data/` folder (database, `-wal`/`-shm` files and every subfolder) to the new host's `DATA_DIR` **before** the first start. If you start first, the server creates an empty database there.
4. Run `npm start` as a service (NSSM or a scheduled task), behind the company HTTPS reverse proxy.
5. Back up `data/` regularly.

With `npm run build` done, the server also serves the web UI, so the team uses a single URL: `http://<host>:<PORT>/`.

---

## 10. Shared evidence storage configuration

Evidence lives next to the database, under `DATA_DIR`:

| Path | Content |
|---|---|
| `data/executions/US-<story>/execution-<id>/TC-<case>/attempt-<n>/` | Per-attempt screenshots, videos, traces, page snapshots |
| `data/evidence/` | Per-execution Playwright reports and logs |
| `data/staging/` | Every generated script version |
| `data/reports/` | Saved QA reports (HTML, Markdown, JSON) |
| `data/backups/` | Database backups taken before migrations |

Users never open these folders directly. The UI serves files through `/api/attachments/:id`, `/api/reports/files/:name` and the bundled Playwright Trace Viewer at `/trace-viewer/`, all behind the API token. There are no separate storage credentials. Expect several GB per month with video on (the current instance holds about 6 GB).

---

## 11. Database migrations

- Migrations are SQL files in `apps/server/drizzle/` (currently `0000_init` … `0004_analysis_review`), tracked in the `__drizzle_migrations` table.
- **They run automatically every time the server opens the database**, whether through `npm run dev`, `npm start` or `npm run db:migrate`. There is no separate confirmation step. So:
  - **Before pulling a change that adds a new `apps/server/drizzle/*.sql` file onto the shared server, back up the database first** (stop the server, then copy `data/aqa.sqlite*`, or use `sqlite3 data/aqa.sqlite ".backup data/backups/aqa-before-<migration>-<date>.sqlite"`). Read the SQL and look for `DROP`/`DELETE`.
  - Then restart the server. It applies the migration on start.
- There are **no seed or reset scripts** in this repo. Never delete `aqa.sqlite` to "fix" something.
- Developers changing the schema: stop the dev server **before** `npx drizzle-kit generate` (run inside `apps/server`). `tsx watch` would otherwise apply a half-written migration.

Check the migration status read-only by comparing `apps/server/drizzle/meta/_journal.json` with the row count of `__drizzle_migrations`.

---

## 12. Application startup commands

All commands run from the repository root:

| Command | What it does |
|---|---|
| `npm run dev` | Backend (`tsx watch`, port 4100) and frontend (Vite, port 5173) together |
| `npm run dev:server` / `npm run dev:web` | Each one alone |
| `npm run build` | Builds the server (`apps/server/dist`) and the UI (`apps/web/dist`) |
| `npm start` | Production server. It also serves the built UI on the same port. |
| `npm run check:connections` | Live, **read-only** check of Azure DevOps, the AI provider and the regression pack. Exits 1 on failure. |
| `npm run db:migrate` | Opens the database, applies pending migrations, lists the tables. This **changes the database**; see §11. |
| `npm test`, `npm run typecheck` | Tests and type checks |

There are no other background services. The server itself starts Playwright runs.

## 13. Application URLs

| Mode | UI | API |
|---|---|---|
| Development (`npm run dev`) | http://127.0.0.1:5173 | http://127.0.0.1:4100/api (Vite proxies `/api` and `/trace-viewer`) |
| Production (`npm start` after build) | http://127.0.0.1:4100 | same origin |
| Shared instance | `http(s)://<shared-host>[:PORT]/`, from the instance owner | same origin |

Health check: `GET /api/health`. Integration status: `GET /api/status?live=1`. Both are also visible in **Settings**.

## 14. Login instructions

1. Open the UI URL.
2. In the header, enter **your own name** in the reviewer box.
3. If the instance needs a token, the **API token** box appears. Paste the token from the password manager. It is kept only for that browser tab session.
4. If you get `401 UNAUTHORIZED`, the token is missing or wrong. If you get "requires a QA lead", your name is not in `QA_LEADS`.

---

## 15. Verification checklist

- [ ] `node -v` shows ≥ 20.11 *(B/C)*
- [ ] `npm ci` completed without errors *(B/C)*
- [ ] `.env` exists, is **not** shown by `git status`, and holds your own credentials *(B/C)*
- [ ] `npm run check:connections` shows OK for Azure DevOps, the AI provider and the regression framework *(B/C)*
- [ ] `/api/health` returns `{"ok":true,…}`
- [ ] The UI loads, and **Settings** shows the expected Azure DevOps project, the AI provider (not MOCK unless intended) and the regression path
- [ ] The Dashboard shows the expected counts. On the shared instance: existing stories, test cases and Test Runs are listed.
- [ ] Opening a result shows its screenshot, video or trace
- [ ] Your reviewer name is set in the header

---

## 16. Troubleshooting

| Problem | Cause | Verify | Fix |
|---|---|---|---|
| `npm ci` fails on `better-sqlite3` | No prebuilt binary for your Node version or architecture, and no C++ toolchain | Look for `gyp ERR!` in the npm output | Use a Node LTS version, or install the VS Build Tools (C++) and rerun `npm ci` |
| `npm ci` says the lockfile is out of sync | Someone changed `package.json` without committing the lockfile | `git status`, `git log -- package-lock.json` | Pull again. Otherwise ask the author to commit the lockfile. Don't commit a lockfile you regenerated by accident. |
| Node version mismatch, or syntax errors on start | Node < 20.11 (the scripts use `--env-file-if-exists`) | `node -v` | Install a current Node LTS version |
| `Invalid configuration: <VAR>: …` on start | A `.env` value has the wrong form (e.g. text in `PORT`, unknown `AI_PROVIDER`) | Read the variable named in the message | Fix it to match `.env.example` |
| Azure DevOps shows **NOT CONFIGURED (…)** | One of the `AZURE_DEVOPS_ORG_URL`/`PROJECT`/`PAT` variables is empty | Startup log line or **Settings** | Fill them in, then restart |
| Database: `SQLITE_BUSY` / `database is locked` | Two server processes use the same `data/`, or a DB tool holds a lock | `netstat -ano \| findstr :4100`, check for open DB browsers | Run one server only, and close other tools |
| Database: unexpectedly empty | The server started against a new or different `DATA_DIR` | **Settings**, and check `DATA_DIR` | Point to the right `DATA_DIR`. Don't run anything against the empty one. |
| Migration error on start | A migration conflicts with the existing data or schema | The server log names the SQL statement | Stop. Restore the backup from §11 if needed, and get the migration's author involved. Never delete the database. |
| Azure DevOps `401`/`203` | PAT expired, revoked or mistyped | `npm run check:connections` | Create a new PAT with the scopes in §8 and update `.env` |
| Azure DevOps `403` on publish | PAT has Read scope only | The detail in check:connections or the UI error | Add Read & Write scopes, or keep `AZURE_DEVOPS_WRITE_ENABLED=false` |
| AI shows **MOCK** | `AI_PROVIDER=auto` with no `ANTHROPIC_API_KEY` | **Settings** | Set the key, or `AI_PROVIDER=claude-cli` |
| AI `401` / CLI not found | Invalid key, or Claude CLI not installed or signed in | `npm run check:connections`, `claude --version` | Fix the key, sign in to the CLI, or set `CLAUDE_CLI_PATH` |
| Evidence link gives 401 or 404 | Token missing in the tab, or the file was removed by retention (`EVIDENCE_RETENTION_DAYS`) | `/api/evidence/policy` | Re-enter the token. Records stay even when old files are gone. |
| Trace viewer unavailable | The regression pack's Playwright is not installed | `/api/trace-viewer` → `available:false` | Run `npm ci` in the regression pack |
| `EADDRINUSE` on 4100 or 5173 | An earlier server is still running | `netstat -ano \| findstr ":4100 :5173"` | Stop **that** process by PID (`taskkill /PID <pid>`), or change `PORT` (the Vite proxy target is fixed at 4100 in `apps/web/vite.config.ts`) |
| Server exits: "Refusing to listen … without APP_API_TOKEN" | `HOST` is not loopback | — | Set `APP_API_TOKEN`, or `HOST=127.0.0.1` |
| UI loads but every call fails | The backend is not running (dev), or the UI build is outdated (prod) | `/api/health` | Start `npm run dev:server`, or `npm run build` again |

More: [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

---

## 17. Security guidelines

- `.env`, `data/`, `auth/`, `storageState*.json`, `credentials*.json`, keys and certificates are git-ignored. **Keep it that way.** Run `git status` before each commit and never `git add -f` them.
- Never commit, paste or screenshot PATs, API keys or the API token. If you expose one, revoke it immediately.
- Use your own PAT for development. The shared server uses a team PAT.
- Keep `AZURE_DEVOPS_WRITE_ENABLED=false` on development machines unless you are testing publishing on purpose.
- Executions are restricted to `ALLOWED_EXECUTION_ENVS` and `UAT_ALLOWED_HOSTS`. Production patterns (`prod`, `production`, `live` + `PRODUCTION_HOST_PATTERNS`) are blocked. Don't weaken these settings.
- UAT evidence can show client data. Keep `AI_SEND_SCREENSHOTS` and `AI_SEND_PAGE_SNAPSHOTS` off unless that is approved.
- Don't edit server code while a UAT execution is running on that server: `tsx watch` restarts it.

---

## 18. Daily development workflow

```bash
git checkout main && git pull --ff-only
git diff HEAD@{1} --name-only     # check: package-lock.json → npm ci; .env.example → compare with your .env;
                                  #        apps/server/drizzle/*.sql → back up data/ first (§11)
git checkout -b feature/<short-description>
npm run dev
# … make changes …
npm run typecheck && npm test
git status                        # make sure no .env, data/, reports or evidence are staged
git add <specific files>
git commit -m "Short description of the change"
git push -u origin feature/<short-description>
# open a pull request into main and ask for review
```

- Add new configuration variables to `.env.example` (no real values) and to `apps/server/src/config.ts` in the same change.
- Schema changes: edit `apps/server/src/db/schema.ts`, stop the dev server, run `npx drizzle-kit generate` in `apps/server`, and commit the new `drizzle/*.sql` plus `drizzle/meta/*`.
- Don't commit local databases, evidence, generated reports or the `dist/` folders.
