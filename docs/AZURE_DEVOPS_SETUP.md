# Azure DevOps setup

## 1. Create a Personal Access Token

Azure DevOps → User settings → Personal access tokens → New token. Organisation: the one that holds the project. Scopes:

| Phase | Scopes |
|---|---|
| Read-only (default) | **Work Items: Read**, **Test Management: Read**, **Project and Team: Read** |
| Publishing enabled | **Work Items: Read & write**, **Test Management: Read & write** |

Use a dedicated service account where possible, so created test cases, runs and bugs are clearly attributable. Set an expiry and a reminder to rotate it.

## 2. Configure

```ini
AZURE_DEVOPS_ORG_URL=https://dev.azure.com/<org>
AZURE_DEVOPS_PROJECT=<project name>
AZURE_DEVOPS_PAT=<token>
AZURE_DEVOPS_WRITE_ENABLED=false
# optional
AZURE_DEVOPS_TEST_PLAN_ID=<existing plan to publish into>
AZURE_DEVOPS_AREA_PATH=<Project\Area>
AZURE_DEVOPS_ITERATION_PATH=<Project\Sprint>
```

Then run `npm run check:connections`. It calls `_apis/connectionData`, `_apis/projects/<project>` and a one-row WIQL query — all read-only — and reports the authenticated user. Write permission is not tested until the first approved publish.

## 3. What the platform does in Azure DevOps

### Reads (always allowed)

| Data | REST API |
|---|---|
| Story with relations | `GET _apis/wit/workitems/{id}?$expand=relations` |
| Related items (title/type/state) | `POST _apis/wit/workitemsbatch` |
| Linked test cases + steps | relations of type `Microsoft.VSTS.Common.TestedBy-Forward`; steps parsed from `Microsoft.VSTS.TCM.Steps` |
| Similar existing test cases | WIQL: Test Cases in the story's area path whose titles contain the story's keywords |
| Test plans / suites / points | `_apis/testplan/plans`, `…/Plans/{id}/suites`, `…/Suites/{id}/TestCase`, `…/Suites/{id}/TestPoint` |

Story IDs can be entered as `12345`, `US12345`, `US-12345`, `AB#12345`, `#12345` or a work item URL (`AZURE_DEVOPS_WORK_ITEM_PREFIXES`).

### Writes (only with `AZURE_DEVOPS_WRITE_ENABLED=true` **and** an approval in the UI)

| Action | REST API | Duplicate prevention |
|---|---|---|
| Create test plan `US <id> - <title>` (unless a plan id is given or configured) | `POST _apis/testplan/plans` | reuses a plan with the same name |
| Create requirement-based suite for the story | `POST _apis/testplan/Plans/{plan}/suites` (`requirementTestSuite`) | reuses the story's suite in that plan |
| Create test case with steps, priority, tags `AQA; AI-Generated; US<id>; <type>` and a **Tests** link to the story | `POST _apis/wit/workitems/$Test Case` (JSON Patch) | never re-created once it has an Azure id; an existing test case with the same title linked to the story is reused |
| Add test cases to the suite (explicitly — creating a test case does not add it to a plan) | `POST …/Suites/{suite}/TestCase` | skips cases already in the suite |
| Associate automation | `PATCH` work item: `AutomatedTestName`, `AutomatedTestStorage`, `AutomatedTestId` (GUID), `AutomatedTestType=Playwright` | GUID kept per test case |
| Publish results | `POST _apis/test/runs` (plan + test points, automated) → `PATCH …/Runs/{id}/results` → screenshots `POST …/Results/{id}/attachments` → `PATCH …/runs/{id}` Completed | one Azure run per execution |
| Create bug with repro steps, expected/actual, severity, priority, environment, **Related** link to the story, **Tested By** link to the test case, evidence as attachments | `POST _apis/wit/attachments` + `POST _apis/wit/workitems/$Bug` | local de-duplication key per story/test case/error; an open bug with the same title is reused |

Associating automation is separate from publishing results: the first fills the test case's *Associated Automation* tab, the second records run outcomes. The platform never closes, resolves or deletes existing work items.

## Traceability

```
User Story ──Tested By──► Test Case ◄── in ── Requirement suite ◄── Test Plan
                              │
                              ├─ AutomatedTestName = <spec path> › <test title>   (Playwright)
                              ├─ Test Run results (per execution, with screenshots)
                              └─ Bug ──Tested By──► Test Case,  Bug ──Related──► User Story
```

The platform's mapping registry (Automation Management → Mapping registry) shows the same chain locally.

## Process template notes

Field names used: `System.*`, `Microsoft.VSTS.Common.AcceptanceCriteria`, `Microsoft.VSTS.Common.Priority`, `Microsoft.VSTS.Common.Severity`, `Microsoft.VSTS.TCM.Steps`, `Microsoft.VSTS.TCM.ReproSteps`, `Microsoft.VSTS.TCM.Automated*`. These exist in the Agile, Scrum and CMMI templates. If the project uses a custom inherited process with renamed or required fields, publishing returns the Azure DevOps validation message — see TROUBLESHOOTING.md.
