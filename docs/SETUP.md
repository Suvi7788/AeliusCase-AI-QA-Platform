# Setup

## Requirements

- Node.js 20.11 or later (developed on Node 24, Windows Server 2022).
- The AeliusCase regression pack checked out locally with its dependencies installed (`npm ci` and `npx playwright install chromium` inside it).
- Optional: an Azure DevOps PAT, an Anthropic API key or the Claude Code CLI signed in.

## Install

```powershell
cd "E:\Suvi\AeliusCase AI QA Platform"
npm install
copy .env.example .env
npm run db:migrate
```

`npm install` builds the native SQLite driver (`better-sqlite3`); prebuilt binaries exist for Windows x64.

## Configure `.env`

The minimum to use the platform end to end:

```ini
REGRESSION_PROJECT_PATH=D:/Aeliuscase-Smoke-Automation/Aeliuscase-Smoke-Automation

AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<your-org>
AZURE_DEVOPS_PROJECT=<project>
AZURE_DEVOPS_PAT=<pat>

AI_PROVIDER=claude-cli           # or set ANTHROPIC_API_KEY and leave AI_PROVIDER=auto

UAT_ALLOWED_HOSTS=<uat host name from the regression pack's .env.uat BASE_URL>
```

Then, when the team is ready to let the platform write:

```ini
AZURE_DEVOPS_WRITE_ENABLED=true      # publishing still needs approval in the UI
REGRESSION_ALLOW_PROMOTION=true      # promoting scripts still needs approval in the UI
```

Every variable is documented in `.env.example`. Notes:

- Keep `AZURE_DEVOPS_WORK_ITEM_PREFIXES` quoted: `#` starts a comment in `.env` files.
- `.env` is git-ignored. Never commit it. Secrets are never logged, returned by the API or put in reports.
- `HOST` other than `127.0.0.1` requires `APP_API_TOKEN`; the server refuses to start otherwise. Enter the token in the UI header.

## Start

| Purpose | Command | URL |
|---|---|---|
| Development (hot reload) | `npm run dev` | UI http://127.0.0.1:5173 (proxies `/api` to 4100) |
| API only | `npm run dev:server` | http://127.0.0.1:4100/api/health |
| Production build | `npm run build` | |
| Production run | `npm start` | UI + API on http://127.0.0.1:4100 |
| Connection check | `npm run check:connections` | exit code 1 if a configured integration fails |
| Tests | `npm test` | |
| Type check | `npm run typecheck` | |

## Data

Everything is stored under `data/` (or `DATA_DIR`):

| Path | Content |
|---|---|
| `data/aqa.sqlite` | Database (WAL mode). Back it up with the server stopped, or with `sqlite3 aqa.sqlite ".backup x.sqlite"`. |
| `data/evidence/exec-<id>/` | Per-execution Playwright reports, screenshots, traces, videos, console log |
| `data/staging/US<id>/` | Every generated script version |
| `data/reports/` | Saved QA reports (HTML, Markdown, JSON) |

History is kept: analyses are versioned, test cases are soft-deleted, executions and approvals are never removed.

## Deployment (internal server)

1. Install Node.js and clone the platform and the regression pack on the same machine (the platform runs the pack's Playwright locally).
2. `npm ci && npm run build`.
3. Set `HOST=0.0.0.0` (or the server's address) and a long random `APP_API_TOKEN`; put it behind the company reverse proxy with HTTPS.
4. Run `npm start` as a service (e.g. NSSM or a Windows scheduled task at startup), with the working directory set to the platform folder.
5. Back up `data/` regularly.

The server is single-instance by design: one Playwright execution runs at a time because the regression pack works serially on shared automation cases.

## Moving to PostgreSQL later

The data layer uses Drizzle ORM. Replace `drizzle-orm/sqlite-core` with `drizzle-orm/pg-core` in `apps/server/src/db/schema.ts` (JSON columns become `jsonb`, timestamps `timestamptz`), switch `db/client.ts` to `drizzle-orm/node-postgres`, and regenerate migrations with `npx drizzle-kit generate` (dialect `postgresql`). Services only use Drizzle query builders, so they do not change. Note that `better-sqlite3` is synchronous: `db.transaction(...)` callbacks would become async.
