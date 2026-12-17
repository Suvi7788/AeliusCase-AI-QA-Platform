# AeliusCase AI QA Platform

An AI-assisted QA platform that turns an **Azure DevOps User Story ID** into reviewed regression test cases, Azure DevOps Test Plan entries, Playwright automation in the existing AeliusCase regression pack, UAT execution, AI failure analysis, defect reporting and a QA report — with a human approval gate before anything is published, changed or executed.

```
User Story ID ─► Retrieve (Azure DevOps, read-only) ─► Agent 1: impact analysis ─► Agent 2: test cases + duplicate check
   ─► QA review & approval ─► Publish to Test Plans* ─► Agent 4: Playwright script (staged + validated)
   ─► Promote into regression pack* ─► Agent 5: UAT execution* ─► Agent 6: failure analysis
   ─► Bug draft ─► Publish bug* ─► QA report                       (* = explicit approval required)
```

## Quick start

```powershell
npm install
copy .env.example .env        # then edit .env (see docs/SETUP.md)
npm run db:migrate             # creates data/aqa.sqlite
npm run dev                    # API http://127.0.0.1:4100  +  UI http://127.0.0.1:5173
```

Production: `npm run build` then `npm start` (serves API and UI on http://127.0.0.1:4100).
Check integrations: `npm run check:connections`. Tests: `npm test`.

Enter your name in the top-right box of the UI: approvals and changes are recorded against it.

## What works without credentials

| Without | Effect |
|---|---|
| Azure DevOps PAT | Retrieval and publishing are unavailable. Use **Manual entry (offline)** on the User Story Testing page to work on a story by hand. |
| AI provider | The **MOCK** provider runs rule-based heuristics. Everything it produces is labelled MOCK. Set `ANTHROPIC_API_KEY`, or `AI_PROVIDER=claude-cli` to use your signed-in Claude Code CLI. |
| `UAT_ALLOWED_HOSTS` | Every execution is refused until the UAT host is explicitly allow-listed. |
| `REGRESSION_ALLOW_PROMOTION=true` | Generated scripts stay in the platform's staging area. |

## Repository layout

```
apps/server     Node.js + TypeScript API (Fastify), agents, integrations, SQLite (Drizzle)
apps/web        React + TypeScript UI (Mantine, TanStack Query)
packages/shared Zod schemas and API types shared by server, agents and UI
docs/           Architecture, setup, Azure DevOps, agents, regression integration, API, troubleshooting
data/           Runtime data (database, evidence, staged scripts, reports) — git-ignored
```

## Documentation

- [docs/SETUP.md](docs/SETUP.md) — installation, configuration, startup, deployment
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — modules, data model, workflow, safety design
- [docs/AZURE_DEVOPS_SETUP.md](docs/AZURE_DEVOPS_SETUP.md) — PAT scopes, REST APIs used, traceability
- [docs/AI_AGENT_DOCUMENTATION.md](docs/AI_AGENT_DOCUMENTATION.md) — the six agents, providers, guardrails
- [docs/REGRESSION_INTEGRATION.md](docs/REGRESSION_INTEGRATION.md) — the interface to the Playwright regression pack
- [docs/EVIDENCE_AND_FAILURE_ANALYSIS.md](docs/EVIDENCE_AND_FAILURE_ANALYSIS.md) — screenshots, video, traces, Test Execution Details, retries, retention, AI failure analysis
- [docs/EXECUTION_HISTORY.md](docs/EXECUTION_HISTORY.md) — test runs, latest vs historical reporting, stable test identity, exclusions
- [docs/AI_ANALYSIS_REVIEW.md](docs/AI_ANALYSIS_REVIEW.md) — review queue: statuses, bulk approve/dismiss, filters, priority order, audit
- [docs/API_DOCUMENTATION.md](docs/API_DOCUMENTATION.md) — REST endpoints
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)
- [BUILD_STATUS.md](BUILD_STATUS.md) — what is implemented, tested, and still needed
