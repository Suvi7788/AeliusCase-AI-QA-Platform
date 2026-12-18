# AeliusCase AI QA Platform – User Manual

**Version 1.0** · Prepared 17 December 2026

For QA engineers, QA leads, testers and new team members.

This manual describes the platform as it is implemented today. Every screenshot was captured from the running application. Where a feature is only partly available, or exists in Azure DevOps rather than in the platform, the manual says so.

**Contents**

1. [Introduction](#1-introduction)
2. [Accessing the platform and the Dashboard](#2-accessing-the-platform-and-the-dashboard)
3. [User Story Testing](#3-user-story-testing)
4. [AI User Story Analysis and Impact Analysis](#4-ai-user-story-analysis-and-impact-analysis)
5. [AI Test Case Generation](#5-ai-test-case-generation)
6. [Test Case Management](#6-test-case-management)
7. [Azure DevOps Test Plan Integration](#7-azure-devops-test-plan-integration)
8. [Automation Management](#8-automation-management)
9. [Test Execution](#9-test-execution)
10. [Execution Centre and Historical Results](#10-execution-centre-and-historical-results)
11. [Execution Evidence](#11-execution-evidence)
12. [AI Analysis and Review Queue](#12-ai-analysis-and-review-queue)
13. [AI Script Healing and Regeneration](#13-ai-script-healing-and-regeneration)
14. [Bug Creation and Azure DevOps Integration](#14-bug-creation-and-azure-devops-integration)
15. [Regression Retesting and Bug Closure](#15-regression-retesting-and-bug-closure)
16. [Reports and QA Dashboard](#16-reports-and-qa-dashboard)
17. [Settings and Status](#17-settings-and-status)
18. [Troubleshooting](#18-troubleshooting)
19. [Recommended QA Workflow](#19-recommended-qa-workflow)
20. [Glossary and FAQs](#20-glossary-and-faqs)
- [Appendix A – Screenshot checklist](#appendix-a--screenshot-checklist)

<!-- body -->

# 1 Introduction

## 1.1 What the platform is

The AeliusCase AI QA Platform is a web application that supports the whole QA lifecycle of an AeliusCase User Story in one place:

1. It retrieves the User Story from Azure DevOps.
2. AI analyses the requirement and its regression impact.
3. AI generates regression test cases, which QA reviews and approves.
4. Approved test cases can be published to Azure DevOps Test Plans.
5. AI generates Playwright automation scripts for the approved test cases. QA reviews them and promotes them into the regression automation framework.
6. QA runs the automated tests against UAT after approving the run.
7. The platform records every result with its evidence: screenshots, video, Playwright trace and logs.
8. AI analyses every failed test and proposes a classification, a root cause and, where relevant, a script correction or a bug draft. QA decides what happens next.
9. QA reports on the results.

The platform never acts on its own when the action changes something outside the platform. Publishing to Azure DevOps, promoting a script into the regression framework, running tests and creating bugs all need a person to confirm them. Each of these actions is recorded in an audit log under that person's name.

## 1.2 Why it was developed and the problems it solves

| Problem | How the platform helps |
|---|---|
| Writing regression test cases for each User Story takes a lot of time and coverage depends on the individual tester | AI drafts test cases from the story and its acceptance criteria, and checks them against existing Azure DevOps test cases for duplicates and gaps |
| It is hard to see what else a change can break | AI impact analysis lists impacted modules, case types, a prioritised regression scope and risks |
| Automation scripts lag behind the manual test cases | Scripts are generated from the approved test cases, using the page objects and utilities that already exist in the regression framework |
| Investigating automated test failures is slow | Each failure is stored with its screenshots, video, trace, console and network logs, and gets an AI explanation |
| Flaky or broken scripts are reported as application bugs | AI classifies each failure (application, automation, test data, environment or inconclusive). QA confirms the classification before any bug is drafted |
| Earlier results get lost when a test is re-run | Every execution is kept. Latest results and historical statistics are shown separately |

## 1.3 How AI supports the process

The platform uses AI agents at four points. All of them produce **proposals**; QA makes the decisions.

| Agent | When it runs | What it produces |
|---|---|---|
| Story analyser (Agent 1) | **Analyse User Story** or **Re-analyse** | Summary, acceptance criteria, functional requirements, impacted modules and case types, regression scope, risks, questions, existing coverage and coverage gaps |
| Test case generator (Agent 2) | **Generate test cases** | Draft regression test cases with steps, test data and a duplicate check |
| Script generator | **Generate Playwright script** or **Regenerate with UAT feedback** | A staged Playwright spec file that is validated automatically |
| Failure analyser | Automatically after each execution for failed tests, or on demand (**Analyse**, **Re-analyse**, **Run AI failure analysis**) | Classification, confidence, root cause, recommended action, investigation steps and, where useful, a proposed script fix |

The AI provider in use is shown in the header (for example *AI: claude-cli · claude-opus-5-5*). If the header shows **AI: MOCK** in orange, no AI model is configured. Results marked **MOCK** come from simple rules, not from AI, and must not be relied on.

## 1.4 How Azure DevOps and Playwright are integrated

**Azure DevOps** is the source of User Stories and existing test cases. It is also the optional destination for:

- approved test cases (published into Test Plans),
- execution results (published as an Azure DevOps test run),
- the automation association of a test case (the *Associated Automation* fields),
- bugs that QA has approved.

Reading from Azure DevOps happens automatically. **Every write needs a confirmation** and is only possible when writes are enabled. The header badge then reads *Azure DevOps: read+write*.

**Playwright** is the test automation tool used by the AeliusCase regression framework (the "regression pack"). The platform does not keep its own copy of the tests:

- Generated scripts are first **staged** inside the platform.
- After QA approval they are **promoted** (copied) into the regression framework under `tests/regression/generated/US<id>/`.
- Test runs execute that framework's Playwright tests against UAT only. Production is refused.

## 1.5 How the platform supports regression testing

- AI impact analysis gives every story a prioritised **regression scope**, not just tests for the new behaviour.
- Generated test cases include cross-module and cross-case-type regression cases.
- Promoted scripts join the regression pack, so they can be re-run later for the story (**User Story regression**) or as part of a wider run (**Broader regression (grep)**, using Playwright tags such as `@smoke`).
- Execution history shows whether a test that failed before now passes (**resolved by retest**) and which tests fail most often.

## 1.6 Key concepts

| Term | Meaning in this platform |
|---|---|
| User Story | An Azure DevOps work item describing a change, for example *US 26511*. It is the starting point of every workflow |
| Requirement | What the story asks for. The AI splits it into **acceptance criteria** (AC1, AC2 …) and **functional requirements** (FR1 …) |
| Test case | A set of steps and expected results that checks part of a requirement. Platform test cases have IDs like **AQA-23**. Azure DevOps test cases have IDs like **TC 12345** |
| Test suite | A group of test cases in an Azure DevOps Test Plan. When you publish, the platform adds the test cases to the story's requirement-based suite |
| Automation script | A Playwright spec file that automates one or more approved test cases. Each generated version has a script number (**Script #10**) |
| Test run | One requested and approved execution, identified by a Run ID such as **RUN-000094** |
| Execution result | The outcome of one test in one run (a **record**, for example *Record #189*). A record can contain several **attempts** when retries are on |
| AI analysis | The AI explanation of one failed execution result, with a review status of Pending, Approved or Dismissed |
| Bug | An application defect. The platform creates a **bug draft**. After QA approval it can be published as an Azure DevOps Bug |

![Figure 1-1 – End-to-end QA workflow from User Story to bug closure](diagrams/end_to_end_workflow.png)

Figure 1-1 summarises the complete lifecycle described in this manual. Steps tagged *HUMAN APPROVAL* do nothing until a person confirms them.

# 2 Accessing the platform and the Dashboard

## 2.1 Accessing the application

The platform runs in a web browser. There is **no username and password login page**. Access works like this:

1. Open the platform URL in a current browser. Ask the instance owner for the URL. On the machine that runs the platform it is `http://127.0.0.1:5173` (development mode) or `http://127.0.0.1:4100` (production mode).
2. Type your name in the **Your name (reviewer)** box at the top right of every page. The box is outlined in red while it is empty.
3. If the instance requires an API token, an **API token** box appears next to your name. Paste the token that the instance owner gave you through the team's password manager.

> **Important:** Your reviewer name is how the platform records who approved, dismissed, published or promoted something. It is not verified by the server, so always use your real, full name, spelled the same way every time.

> **Note:** The name is stored in your browser and stays after you close it. The API token is kept only for the current browser tab session, so you have to enter it again in a new session.

> **Warning:** Never share the API token by chat or e-mail, and never include it in screenshots.

> **Current limitation:** At the time of writing, the only running instance is on the original author's workstation and listens only on that machine. Team members can use the platform once a shared instance has been set up. See *TEAM_SETUP_GUIDE.md*.

## 2.2 Header, navigation and connection indicators

![Figure 2-1 – Header with connection indicators, reviewer name and navigation sidebar](screenshots/02_header_and_navigation.png)

The header (Figure 2-1) contains:

| Element | What it tells you |
|---|---|
| **Azure DevOps** badge | *not configured* (grey): the connection settings are missing. *read-only* (blue): stories can be read but nothing can be published. *read+write* (indigo): publishing is possible after your confirmation. Hover over the badge for details |
| **AI** badge | The AI provider and model, for example *claude-cli · claude-opus-5-5*. **AI: MOCK** in orange means no AI model is configured |
| **Your name (reviewer)** | The name your actions are recorded under. This is how you see who is "logged in" in this browser |
| **API token** | Only shown when the instance requires a token |

The navigation sidebar on the left opens the nine main areas: **Dashboard**, **User Story Testing**, **Test Case Management**, **Automation Management**, **Run Tests**, **Execution Centre**, **AI Analysis**, **Reports** and **Settings & Status**. The page you are on is highlighted.

## 2.3 The Dashboard

![Figure 2-2 – Dashboard: summary tiles and the two execution perspectives](screenshots/01_dashboard_overview.png)

The Dashboard (Figure 2-2) refreshes itself every 15 seconds. From top to bottom:

1. **Integrations needing attention** (yellow box, shown only when needed). Lists integrations that are not configured or failed their last check, with a link to *Settings & Status*.
2. **Summary tiles**:

| Tile | Meaning |
|---|---|
| User stories analysed | Stories with an AI analysis. The hint shows how many were retrieved |
| Generated test cases | Test cases created by the platform. The hint shows how many are still awaiting review (draft) |
| Approved test cases | Test cases that QA approved |
| Automated test cases | Test cases whose script has been promoted. The hint shows how many script versions exist |
| Open QA issues | Unreviewed AI analyses plus bug drafts that are not yet published |
| Bugs published | Bugs created in Azure DevOps through the platform |

3. **Test execution**, with buttons that open the three views of the Execution Centre: **Latest Results**, **All Executions** and **Test Runs**.
4. **Current QA status** (latest result per test) and **Historical execution statistics** (every execution record). These two panels are explained in Chapter 16.
5. Below the panels (see Figure 16-1):
   - **Excluded results**, **Exclusions made**, **Failing now** and **Awaiting investigation** tiles,
   - **Failing now** and **Most frequently failing** lists,
   - **Recent test runs**,
   - **AI failure analysis reviews** (Pending / Approved / Dismissed),
   - **Waiting for approval** (test cases, executions and bug drafts),
   - **Recent testing activity**.

> **Tip:** Almost everything on the Dashboard is clickable. Click a failing test to open its latest result, a test run to open its details, or an AI review tile to open the review queue already filtered.

# 3 User Story Testing

User Story Testing is where every QA cycle starts. Open it from the sidebar.

![Figure 3-1 – User Story Testing start page](screenshots/04_user_story_testing_start.png)

## 3.1 Fields and buttons

| Control | Purpose |
|---|---|
| **User Story ID** | Accepts a number (`26511`), `US26511`, `AB#26511` or an Azure DevOps work item link |
| **Retrieve** | Reads the story, its links and its existing test cases from Azure DevOps. Pressing *Enter* in the ID box does the same |
| **Analyse User Story** | One click for the whole first stage: retrieves the story (if needed), runs the AI analysis, then generates test cases. A progress line shows which agent is working |
| **Manual entry (offline)** | Opens a form to type a story in when Azure DevOps cannot be reached |
| **Recent** | Links to the eight most recently retrieved stories (shown when no story is open) |

## 3.2 Retrieving a User Story from Azure DevOps

1. Type the story ID in **User Story ID**.
2. Click **Retrieve**. The message *Retrieving from Azure DevOps…* appears.
3. The story details open below the search box, and the page address changes to `/stories/<id>`, which you can bookmark.

If you want the analysis and test cases straight away, click **Analyse User Story** instead of **Retrieve**. Allow some time: each AI agent can take a minute or more.

## 3.3 Entering a story manually (offline)

![Figure 3-2 – Manual user story entry](screenshots/05_manual_story_entry_dialog.png)

Use this only while Azure DevOps is unavailable.

1. Click **Manual entry (offline)**.
2. Fill in **Work item ID**, **Title**, **Description** and **Acceptance criteria (one per line)**.
3. Click **Save story**.

> **Warning:** A manually entered story is marked *manual entry — not from Azure DevOps*. Its test cases **cannot be published to Azure DevOps** until the story has been retrieved from Azure DevOps.

## 3.4 Viewing User Story details

![Figure 3-3 – User Story details with the analysis tabs](screenshots/06_story_details.png)

The story panel (Figure 3-3) shows:

- **Title line**: *US 26511: Change Last Viewed Case Content Color to Green*.
- **Metadata**: work item type, state, priority, assignee, area path, when it was retrieved, and an **open in Azure DevOps** link.
- **Tags** from Azure DevOps.
- **Description** and **Acceptance criteria** as they are written in Azure DevOps.
- **Parent**, number of **Children** and **Related** items, **Linked bugs** and **Linked test cases**.
- **Re-analyse** runs the AI analysis again and saves it as a new version. Earlier versions are kept.
- **Generate test cases** is only enabled once an analysis exists.

> **Note:** In Figure 3-3 the *Acceptance criteria* field is empty ("—") because the author put the criteria inside the description. The AI still finds them and numbers them AC1–AC3 in the analysis (Figure 4-1). Always check that the criteria the AI found match what the Product Owner meant.

Below the story are three tabs, described in Chapters 4 and 5:

- **Impact analysis**
- **Existing & missing coverage**
- **Generated test cases (n)**

# 4 AI User Story Analysis and Impact Analysis

## 4.1 Starting the analysis

- For a new story, click **Analyse User Story** (it also generates test cases), or click **Retrieve** and then **Re-analyse**.
- To refresh an existing analysis after the story changed in Azure DevOps, click **Retrieve** first, then **Re-analyse**.

The progress line reads *Agent 1 is analysing the story and existing coverage…*.

## 4.2 Reading the Impact analysis tab

![Figure 4-1 – Impact analysis tab](screenshots/07_impact_analysis.png)

The line at the top shows the analysis version, the AI provider and model, the date, and how many versions are kept. The sections are:

| Section | What to look for |
|---|---|
| **Summary** | A plain-language restatement of the change. If it does not match your understanding, stop and clarify the story first |
| **Acceptance criteria** | Each criterion with a key (AC1 …). A yellow **not testable as written** badge means the criterion is too vague to test as written. Raise it with the Product Owner |
| **Functional requirements** | Requirements found in the story (FR1 …), with a badge showing where each came from |
| **Impacted modules** | Each affected AeliusCase module with an impact level and the reason. **Case types** lists the impacted case types (for example WCAB, Personal Injury, Civil, Employment Law, All) |
| **Regression scope** | Areas to retest, with priority (P1 = highest) and rationale |
| **Risks** | Risks rated High, Medium or Low |
| **Questions & assumptions** | ❓ open questions for the Product Owner, ⚠ assumptions the AI made. Every assumption must be confirmed or corrected |

> **Note:** The platform has no separate "dependencies" section. Dependencies on other modules appear under **Impacted modules**, **Regression scope** and **Risks**.

## 4.3 Existing and missing coverage

![Figure 4-2 – Existing & missing coverage tab](screenshots/08_coverage_matrix.png)

This tab answers "which acceptance criteria are already tested, and which are not?"

- **Coverage matrix (acceptance criteria × test cases)**: for each criterion, the generated test cases (✓ = approved), the existing coverage, and **Covered** yes/no. A criterion counts as covered once an *approved* generated case or existing coverage covers it. Hover over a criterion key to read its text.
- **Existing coverage found**: existing tests the AI matched to criteria. These are the "affected existing test cases".
- **Coverage gaps**: criteria or behaviour without coverage.
- **Existing Azure DevOps test cases (n)**: test cases linked to the story in Azure DevOps or found by title. Click one to read its steps.

## 4.4 How QA should review the analysis

1. Read the **Summary** against the story. Is the intent right?
2. Check every acceptance criterion. Is anything missing, merged or invented?
3. Resolve each **question** and **assumption** with the Product Owner or developer.
4. Check that **Impacted modules** and **Case types** are complete from your product knowledge.
5. Confirm the **Regression scope** priorities.
6. If the story was corrected in Azure DevOps, **Retrieve** it and **Re-analyse** before generating test cases.

> **Important:** The analysis is not approved as such. Its quality directly determines the quality of the generated test cases, so review it before you click **Generate test cases**.

# 5 AI Test Case Generation

## 5.1 Starting test generation

1. Open the story (Chapter 3).
2. Click **Generate test cases** (or **Analyse User Story** for analysis and generation in one go).
3. The message *Agent 2 is generating regression test cases and checking duplicates…* appears. When it finishes, a notification shows how many cases were generated for review.
4. Open the **Generated test cases (n)** tab.

New test cases always start in **draft**.

## 5.2 Test types

Each generated case has one test type. The AI chooses the types that fit the story; not every story gets every type.

| Test type | Purpose |
|---|---|
| Positive | The expected behaviour with valid input |
| Negative | Invalid input or actions are rejected correctly |
| Boundary | Limits such as minimum, maximum, empty and very long values |
| Validation | Field and form validation messages |
| Permission | Role- and permission-based behaviour |
| Integration | Behaviour across connected features or services |
| UI | Layout, styling and visual behaviour |
| Data Integrity | Data is saved, moved or deleted correctly |
| Cross-Module Regression | Related modules are not broken by the change |
| Cross-Case-Type | The behaviour is correct for every affected case type |

## 5.3 The Generated test cases tab

![Figure 5-1 – Generated test cases for review](screenshots/09_generated_test_cases.png)

Columns:

| Column | Meaning |
|---|---|
| ID | Platform ID **AQA-n**. Once published, the Azure DevOps ID appears underneath as **TC n** |
| Title | Click the title to show the full case. Below the title: module and case type |
| Type | Test type |
| P | Priority, 1 (highest) to 4 |
| Covers | The acceptance criteria the case covers |
| Duplicate check | **NEW**, **SIMILAR** or **DUPLICATE**. Hover over the badge to see which existing test case it resembles and why |
| Review | **DRAFT**, **APPROVED** or **REJECTED** |
| Automation | Not Automated, Planned, Script Generated, Script Validated or Automated |
| Last run | The latest execution result |

Toolbar buttons:

- **Select all** / **Clear selection**
- **Approve selected** approves the ticked cases.
- **Approve all (non-duplicates)** approves every draft that is not marked DUPLICATE.
- **Publish to Azure DevOps (n)** opens the publish dialog for the ticked cases that are **approved** (Chapter 7).
- **Generate Playwright script (n)** generates one script for the ticked approved cases (Chapter 8).

> **Note:** Only approved test cases can be published, automated or executed. Editing an approved case returns it to draft.

## 5.4 Duplicate detection

The generator compares every new case with the story's existing Azure DevOps test cases and with other generated cases:

- **NEW**: no similar test exists.
- **SIMILAR**: overlaps with an existing test. Read the tooltip and decide whether the new case adds value.
- **DUPLICATE**: the same test already exists. To approve a duplicate anyway, the platform asks *why it is still needed*. Your answer is recorded. Duplicates are skipped by **Approve all (non-duplicates)**.

## 5.5 Reviewing steps

![Figure 5-2 – A test case expanded to show its steps](screenshots/10_test_case_steps_expanded.png)

Click a test case title to expand it (Figure 5-2). Check:

- the **description**, **preconditions** and **test data**,
- each **step** (action) and its **expected result**,
- the **automation feasibility** (High, Medium, Low or Not Feasible) and its reason.

Click the title again to collapse it.

## 5.6 Editing a test case

![Figure 5-3 – Edit test case dialog](screenshots/11_edit_test_case_dialog.png)

1. Click **⋯** at the end of the row, then **Edit**.
2. Change any of: **Title**, **Description**, **Test type**, **Case type**, **Priority**, **Automation feasibility**, **Module**, **Preconditions (one per line)**, **Test data (one per line)**.
3. Under **Steps and expected results**:
   - type in the **Action** and **Expected result** boxes,
   - use the ↑ arrow to move a step up,
   - use the bin icon to remove a step,
   - click **Add step** to add one.
4. Click **Save** (or **Cancel**).

If the case was approved, saving returns it to draft and the notification asks you to approve it again.

## 5.7 Approving or rejecting test cases

![Figure 5-4 – Row actions menu](screenshots/12_test_case_row_menu.png)

- **Approve one case**: click the green ✓ in its row.
- **Approve several**: tick them and click **Approve selected**.
- **Approve every non-duplicate draft**: click **Approve all (non-duplicates)**.
- **Reject**: **⋯ › Reject**, then give an optional reason. This option is not available once the case is published to Azure DevOps.
- **Back to draft**: **⋯ › Back to draft** for an approved or rejected case.
- **Delete**: **⋯ › Delete** removes an unpublished case after confirmation. Its history is kept.

![Figure 5-5 – Two approved cases selected: the Publish and Generate buttons show the count](screenshots/13_case_selection_actions.png)

## 5.8 Telling generated cases from existing ones

- Platform-generated cases have **AQA-** IDs and are listed on the **Generated test cases** tab and in **Test Case Management**.
- Existing Azure DevOps test cases have **TC** IDs and are listed under **Existing & missing coverage › Existing Azure DevOps test cases**. The platform never edits them.
- After a generated case is published it has both IDs (**AQA-n** and **TC n**).

# 6 Test Case Management

Test Case Management lists every platform-generated test case across all stories.

![Figure 6-1 – Test Case Management](screenshots/15_test_case_management.png)

## 6.1 Searching and filtering

The filters can be combined:

- **User story**: a story number.
- **Review status**: draft, approved or rejected.
- **Automation status**: Not Automated, Planned, Script Generated, Script Validated or Automated.
- **Search title, module, Azure id**: free text.

The count of matching test cases is shown on the right.

## 6.2 Columns and statuses

| Column | Meaning |
|---|---|
| Test Case ID | AQA-n |
| Azure TC | Azure DevOps test case ID once published, otherwise "—" |
| Title, Module, Priority, Test Type | As generated or edited |
| User Story | Link to the story page |
| Duplicate | NEW / SIMILAR / DUPLICATE |
| Review | DRAFT / APPROVED / REJECTED |
| Automation Status | Not Automated → Planned → Script Generated → Script Validated → **Automated** (script promoted) |
| Execution Status | Latest result: Passed, Failed, Timed Out, Skipped, Blocked or Not Run |

## 6.3 Viewing, editing and approving

This page is an overview and is read-only. To view details, edit steps or approve:

1. Click the **User Story** link in the row (for example *US26511*).
2. Open the **Generated test cases** tab and use the actions in Chapter 5.

## 6.4 Suites and links to User Stories

- Every generated test case belongs to the story it was generated from. That link is automatic and cannot be changed.
- The platform does **not** have its own test suite editor. Suites exist in Azure DevOps. When you publish, the platform adds the test cases to the story's **requirement-based suite** in the chosen Test Plan (Chapter 7).
- Existing Azure DevOps test cases are shown per story under **User Story Testing › Existing & missing coverage**.

# 7 Azure DevOps Test Plan Integration

The platform has three separate Azure DevOps write features. Do not confuse them:

| Feature | Where | What it writes |
|---|---|---|
| **Publishing test cases** | User Story Testing › Generated test cases › **Publish to Azure DevOps** | Creates Azure DevOps Test Cases, links them to the story and adds them to the requirement-based suite of a Test Plan |
| **Publishing execution results** | Run Tests › execution detail › **Publish results to Azure DevOps** | Creates an Azure DevOps test run with the results and attachments |
| **Automation association** | Automation Management › Review › **Associate with Azure test cases** | Sets the *Associated Automation* fields on published Azure DevOps test cases for a promoted script |

There is no automatic two-way synchronisation. Each action is a one-off write that you start and confirm.

> **Current status:** Azure DevOps writes are enabled on this instance, but at the time of writing **no test cases, test runs or bugs have been published from it yet**. The features below are implemented and described from the application. Perform the first publish together with a QA lead and check the result in Azure DevOps.

## 7.1 Publishing approved test cases to a Test Plan

![Figure 7-1 – Publish approved test cases to Azure DevOps Test Plans](screenshots/14_publish_test_plan_dialog.png)

1. Open the story and the **Generated test cases** tab.
2. Tick the **approved** cases to publish. The button shows the number, for example **Publish to Azure DevOps (2)**.
3. Click **Publish to Azure DevOps**.
4. Choose the Test Plan in one of two ways:
   - **Existing test plan ID (optional)**: an Azure DevOps plan number.
   - **…or plan name to find/create**: the platform finds a plan with this name or creates it.
5. Read the yellow warning: *This writes to Azure DevOps. It is recorded in the audit log under your name.*
6. Click **Publish**, or **Cancel**.

On success, a notification shows the plan ID (and *(created)* if it is new), the suite ID and each test case ID with what was done. Each published case then shows **TC n** under its AQA ID.

## 7.2 How test cases are represented in Azure DevOps

- Each AQA test case becomes **one** Azure DevOps Test Case, with its steps and expected results.
- It is linked to the User Story (the story shows it as *Tested By*).
- It is added to the story's **requirement-based suite** in the chosen plan.
- Publishing is done once per case. Existing published cases are **reused**, not duplicated, so publishing again is safe.

## 7.3 Work item IDs and traceability

| ID | Example | Where it comes from |
|---|---|---|
| User Story | 26511 | Azure DevOps |
| Platform test case | AQA-23 | The platform |
| Azure DevOps test case | TC 12345 | Created on publish |
| Test plan / suite | plan · suite numbers | Azure DevOps (shown on test runs) |
| Test run | RUN-000094 | The platform |
| Azure DevOps test run | Azure test run n | Created when results are published |
| Bug | Azure Bug n | Created when a bug is published |

The **Mapping registry** in Automation Management (Figure 8-2) connects these: Azure Test Case ID, User Story ID, test case, script, Playwright test, automation status, and whether the automation is associated in Azure.

## 7.4 Automation mapping versus Test Plans

Promoted scripts are **not automatically linked** to Azure DevOps Test Plans. The *Associated Automation* fields are set only when you click **Associate with Azure test cases** on a promoted script (Chapter 8), and only for test cases that have already been published. The **Associated in Azure** column of the Mapping registry shows *yes* or *no* for each case.

## 7.5 When publishing fails

- A red **Action failed** notification shows the reason returned by Azure DevOps or the platform.
- Common causes:
  - writes are disabled (header shows *read-only*),
  - the story was entered manually,
  - the test cases are not approved,
  - the access token has expired or lacks permission,
  - the plan ID does not exist.
- Fix the cause and publish again. Cases that were already created are reused, not duplicated.
- Check **Settings & Status › Audit log** to see what was done.

# 8 Automation Management

![Figure 8-1 – Automation Management](screenshots/16_automation_management.png)

## 8.1 The page

**Regression Automation Framework** panel:

- The framework location, Playwright version, whether the test runner was found, the configured environments, and where generated scripts are placed (`tests/regression/generated/US<id>/`).
- A badge shows whether promotion is enabled (*promotion enabled (approval-gated)*).
- Tiles count the framework's **Page objects**, **Test utilities**, **Spec files**, **Existing tests** and **Generated specs promoted**.

The **Generated scripts & history (n)** tab lists every script version:

| Column | Meaning |
|---|---|
| # | Script number. Each generation or revision creates a new number. This is the script **version** |
| Story | The User Story |
| Target file | Where the script goes in the regression framework |
| Test cases | The AQA test cases it automates |
| Validation | Number of errors and warnings found by automatic validation |
| Status | **staged**, **validated**, **validation failed**, **promoted** or **rejected** |
| Generated | Date and AI provider |
| Review | Opens the script |

![Figure 8-2 – Mapping registry](screenshots/17_mapping_registry.png)

The **Mapping registry (n)** tab links each test case to its Azure test case, story, script, Playwright test name and automation status.

## 8.2 Script statuses and versions

| Status | Meaning |
|---|---|
| staged | Generated and stored in the platform's staging area. Not in the regression framework |
| validated | Passed automatic validation and can be promoted |
| validation failed | Validation found errors. It cannot be promoted |
| promoted | Copied into the regression framework. This is the **active** version that test runs use |
| rejected | Rejected by QA, **or superseded** by a newer version for the same file. It is kept for history |

When a newer version is generated, older staged or validated versions for the same file are marked **rejected** automatically. Only one version is promoted (active) at a time. A newer staged or validated version is a candidate until it is promoted.

## 8.3 Generating a script

1. On the story's **Generated test cases** tab, tick the **approved** cases.
2. Click **Generate Playwright script (n)**.
3. The platform generates the script, validates it and opens **Automation Management**. The notification reads *Playwright script generated and staged*.
4. The test cases' automation status becomes *Script Generated* or *Script Validated*.

The generator reuses the regression framework's existing page objects, utilities and test data. Steps it could not automate are left as TODO comments and are listed as validation warnings.

## 8.4 Reviewing a script

![Figure 8-3 – Script review dialog (a promoted script)](screenshots/18_script_review_dialog.png)

Click **Review** on a row. The dialog shows:

- the **status**, the staging path and the target path,
- **Validation: passed / FAILED**, with each issue (level, rule, line and message) and how many tests Playwright lists in the file,
- the full **code**.

Buttons appear depending on the status:

| Button | Shown when | What it does |
|---|---|---|
| **Edit code** | Always | Switches to an editor (Figure 8-4) |
| **Re-validate** | Always | Runs validation again |
| **Reject** | Not promoted or rejected | Rejects this version, with an optional reason |
| **Approve & promote to framework** | Status *validated* | After confirmation, copies the script into the regression framework. This changes the regression repository |
| **Regenerate with UAT feedback** | Status *validated* or *promoted* | Generates a new version using the latest UAT failures and accepted script fixes (Chapter 13) |
| **Associate with Azure test cases** | Status *promoted* | After confirmation, sets the Associated Automation fields on the published Azure DevOps test cases |

> **Note:** No script is *validated* at the moment, so the **Approve & promote to framework** button does not appear in the screenshots. It appears next to **Regenerate with UAT feedback** as soon as a validated version exists.

![Figure 8-4 – Editing a script by hand](screenshots/19_script_edit_mode.png)

To change code yourself:

1. Click **Edit code**.
2. Change the code.
3. Describe the change in **What did you change and why?**
4. Click **Save as new version**.

Your revision is saved as a **new staged version** under your name and validated. It reaches the regression framework only through **Approve & promote**. Click **Cancel edit** to discard your changes.

![Figure 8-5 – A superseded version (status rejected) kept for history](screenshots/20_script_superseded_version.png)

## 8.5 Approving and promoting

1. Open the **validated** version with **Review**.
2. Read the validation result and the code, especially changes since the previous version.
3. Click **Approve & promote to framework** and confirm the message *Copy this script into the regression framework at … ?*
4. The script is copied into the regression framework. Its test cases become **Automated** and can now be selected on **Run Tests**.

## 8.6 Accepting a script fix versus approving and promoting

| | Accept script fix (AI Analysis) | Approve & promote (Automation Management) |
|---|---|---|
| What you approve | An AI *proposal* for a correction, based on one failure | A complete, validated script version |
| Does it change the active script? | **No.** It is stored as input for the next regeneration | **Yes.** It replaces the active script in the regression framework |
| What comes next | **Regenerate with UAT feedback** creates a new staged version that includes the fix | The next test run uses this version |

## 8.7 UAT feedback and failed generation

- **UAT feedback** means the error messages of the latest failed UAT results of the script's test cases, plus the script fixes QA accepted (Chapter 13). If none of the test cases has failed yet, regeneration is refused: *There are no failed UAT results for these test cases to learn from.*
- If generation fails, an **Action failed** notification shows the reason. See **AI Analysis › AI activity log** for the agent's error. The previous versions stay unchanged.
- If validation fails, fix the issues with **Edit code** or regenerate. A version with failed validation cannot be promoted.

# 9 Test Execution

![Figure 9-1 – Run Tests page](screenshots/21_run_tests_page.png)

**Run Tests** is where you request a test run, approve it, follow its progress and see its log. Executions run against **UAT only**; production is refused.

## 9.1 Requesting a User Story regression run

![Figure 9-2 – Request an execution: story selected and all automated test cases ticked](screenshots/22_request_execution_configured.png)

1. Keep **User Story regression** selected.
2. **Environment**: choose the environment. Only the allowed environments are offered; currently that is *uat*.
3. **User story**: type the story number. The story's approved test cases appear as check boxes. Cases that are not automated yet are greyed out with *(promote its script first)*.
4. Tick the test cases, or click **Select all automated (n)**.
5. Optional settings:
   - **Run name**: a meaningful name, for example *US26559 retest after script v10*. If left empty, the name is built from the story, cases and environment.
   - **Execution type**:
     - **Automated**: a normal run.
     - **Retest**: re-running earlier failures.
     - Left empty: the platform chooses **Retest** if every selected test's last valid execution failed or timed out, otherwise **Automated**.
   - **Headed (show the browser)**: runs with a visible browser on the platform machine. Use it for troubleshooting only.
   - **One execution per test case**: creates a separate run for each case. They run one after another, each with its own result and evidence.
6. Click **Request execution**.

The run is created in the state **pending approval** and its detail opens. Nothing runs yet.

## 9.2 Requesting a broader regression run

![Figure 9-3 – Broader regression (grep)](screenshots/23_request_broader_regression.png)

Select **Broader regression (grep)** and type a Playwright tag or text in **Playwright --grep** (default `@smoke`). All tests in the regression framework that match are run. Use this for smoke runs or wider regression.

## 9.3 Approving and starting a run

Every run must be approved before it starts.

- **On the run detail**: click **Approve & run on UAT** and confirm.
- **Several runs at once**: when runs are waiting, a yellow **Waiting for your approval (n)** panel appears at the top of Run Tests. You can:
  - **Approve & run** or **Cancel** each run,
  - tick several runs and use **Approve & run selected** / **Cancel selected**,
  - use **Approve & run all** / **Cancel all**.
- Approved runs are **queued and run one at a time, in order**. Whether tests *within* one run execute in parallel is set by the regression framework's Playwright configuration, not on this screen.

> **Note:** No run was waiting for approval when the screenshots were taken, so the *Waiting for your approval* panel is not shown.

## 9.4 Following progress and the run detail

![Figure 9-4 – Execution detail of RUN-000094 (completed)](screenshots/24_execution_detail.png)

The detail (Figure 9-4) shows:

- **Run ID and name**, a **Test run details** link, the **state** badge, and *headed* if applicable.
- **Buttons**:
  - **Approve & run on UAT** (pending approval),
  - **Cancel** (pending, queued or running),
  - **Publish results to Azure DevOps** (completed, not yet published). After publishing, the badge *Azure test run n* is shown.
- **Scope, environment, spec files, start and finish time, exit code**, and an alert if the run had an error.
- A **result bar** (passed / failed / other).
- A line naming the **regression framework's own analyzer**. In Figure 9-4 it reads *provider mock (mock rules)*. This is the regression pack's built-in analyzer, **not** the platform's AI analysis, which is shown in the *AI analysis* column.
- **Results table**:
  - **Test** (click to open the result, Chapter 11),
  - **Status**,
  - **Duration**,
  - **Error**,
  - **Evidence** links,
  - **AI analysis**: classification, confidence and a **review** link, or an **Analyse** button for a failed test that has no analysis yet.
- **Log**: the latest output of the test runner.

While a run is queued or running, the detail refreshes every two seconds and shows a spinner.

| Run state | Meaning |
|---|---|
| pending approval | Requested, waiting for approval |
| queued | Approved, waiting for the runner |
| running | Executing |
| completed | Finished. Individual tests may still have failed |
| failed | The run itself could not complete |
| cancelled | Cancelled before it ran |
| blocked | Could not start, for example because of a safety rule |

The **Executions** table at the bottom of Run Tests lists all runs with their name and type, environment, state, results, who requested them and when, who **approved** them, and the runner identity that **executed** them.

## 9.5 IDs used in execution

- **RUN-000094**: the Test Run ID. The same number appears in the address (`/executions/94`, `/runs/94`).
- **Record #189**: one test's result in one run.
- **Attempt 1, Attempt 2 (retry)**: tries of the same test within a record.
- **AQA-39**: the test case.
- **Test #16**: the platform's identity for a test across all runs. It is used for history.

## 9.6 Retries

The administrator sets the number of automatic retries (currently **1**). If a test fails, Playwright runs it again in the same run, and the record shows each attempt separately. A test that fails and then passes on retry is marked **Flaky**: the final status is Passed, and the failed attempt and its evidence are kept.

## 9.7 After the run completes

1. Results appear in the run detail, the **Execution Centre** and the **Dashboard**.
2. Failed tests are **analysed by AI automatically**. The analyses appear in **AI Analysis › Review queue** as *Pending*.
3. Review the evidence (Chapter 11) and the analyses (Chapter 12).
4. Optionally, publish the results to Azure DevOps.

# 10 Execution Centre and Historical Results

The Execution Centre shows the execution history in three views with shared filters.

## 10.1 The three views

![Figure 10-1 – Latest Results: one row per test](screenshots/25_execution_centre_latest.png)

**Latest Results** is the current QA position, with one row per test:

- **Latest execution**: the most recent result, with its run.
- **Last valid execution**: the most recent *Passed*, *Failed* or *Timed Out* result. It differs from the latest execution when the latest was Blocked, Skipped or Not Run.
- **History**: number of executions, failures and excluded records, and the badge **failure resolved by retest** when a test that failed later passed.

![Figure 10-2 – All Executions: every execution record](screenshots/26_execution_centre_all_executions.png)

**All Executions** is the complete history, newest first. Nothing is ever removed. Each row shows:

- the record and run,
- the test and its failure reason,
- the status, with the badges **flaky**, **excluded** and **✓ resolved in RUN-x**,
- when it was executed and by whom (and who requested it),
- the type and environment,
- the duration,
- the AI classification, or *not analysed*.

![Figure 10-3 – Test Runs](screenshots/27_execution_centre_test_runs.png)

**Test Runs** lists the runs with:

- status and result counts,
- type and environment,
- executed by, requested by and approved by,
- start and end times.

Runs marked *recorded* contain results recorded through the API, for example from manual testing or a CI/CD pipeline. The platform did not execute those runs.

## 10.2 Filters

![Figure 10-4 – Filtered view: failed executions of US 26559](screenshots/28_execution_centre_filtered.png)

These filters can be combined:

- **From** / **To**: date range.
- **Status**: *Latest status* in Latest Results, *Status* in All Executions, *Run status* in Test Runs.
- **Executed by**: the runner, tester or pipeline.
- **Requested by**.
- **Test run ID**.
- **Execution type**: Manual, Automated, CI/CD or Retest.
- **Environment**.
- **User story**.
- **Test suite (Azure)**.
- **Test case (AQA-)**.
- All Executions only:
  - **AI classification**,
  - **Excluded records**: *Show (flagged)*, *Only excluded* or *Hide*.

**Reset filters (n)** clears them. The filters are part of the page address, so you can bookmark a filtered view or send it to a colleague.

## 10.3 Statuses

| Test result status | Meaning |
|---|---|
| Passed | The test met all expectations |
| Failed | An expectation was not met, or the test errored |
| Timed Out | The test exceeded its time limit |
| Skipped | The test was skipped by the framework |
| Blocked | The test could not run, for example because a precondition failed |
| Not Run | The test was selected but did not execute |

| Test run status | Meaning |
|---|---|
| Passed / Failed | All tests passed / at least one failed |
| Blocked / Incomplete / Error | The run could not complete normally |
| Running / Queued / Pending approval / Cancelled | The run's processing state |

## 10.4 Test run details

![Figure 10-5 – Test run details](screenshots/29_test_run_details.png)

Click a run to see its **Run summary**:

- environment, user story, test plan and suite, and result counts,
- requested by, approved by and executed by,
- external reference, start, end and duration,
- the selection (test cases or grep).

Below the summary is the list of **Results**, one per record. Each shows the record, test, status (with *✓ resolved in RUN-x*), duration, failure reason and AI classification, plus **execution history** links and the reporting controls (see 10.6). The link *Approval, log and Azure DevOps publishing for this run* opens the run in Run Tests.

## 10.5 Test history and comparing executions

![Figure 10-6 – Execution history of one test](screenshots/38_test_execution_history.png)

Click a test in Latest Results, or an **execution history** link, to open the test's history (Figure 10-6):

- **Latest execution**, **Last valid execution** and **History** counts.
- **Executions, oldest first**: run and record, when, by whom, status, duration and attempts, the failure reason with the AI analysis, evidence thumbnails and links (video, trace, viewer, log), and reporting controls.
- **Test identity**: how results are matched to this test. A QA lead can use **Merge into earlier identity…** when a renamed test started a new history.

![Figure 10-7 – Comparing a failed execution with a later passing one](screenshots/39_compare_executions.png)

To compare two executions:

1. Tick **Compare** on two rows.
2. The **Compare executions** panel shows both side by side: status, run, when, who, type, duration, attempts, failure reason, AI analysis, screenshot and video.
3. Click **Close comparison** when you have finished.

## 10.6 Excluding a result from reporting (QA leads)

A QA lead can click **Exclude from reporting** on a record, for example a run spoiled by a UAT outage.

- A reason of at least 10 characters is required, and it is audited.
- The record stays in every history view, flagged **excluded**, with its evidence and analysis.
- It no longer counts in the latest status or the statistics.
- **Restore to reporting** reverses the exclusion.

Other users see these buttons greyed out.

## 10.7 Why earlier failed executions are kept

A later pass does **not** delete or overwrite an earlier failure. The failure, its evidence and its AI analysis are kept and marked *resolved in RUN-x*. This:

- keeps a complete audit trail,
- shows flaky behaviour and trends (**Most frequently failing**),
- keeps the evidence that supports a bug report,
- lets you compare before and after a fix.

Use **Latest Results** for "where are we now?" and **All Executions** for "what happened?"

# 11 Execution Evidence

Open a result by clicking a test in a run, in All Executions or in the Dashboard's *Failing now* list.

![Figure 11-1 – Result details: history context, execution summary and AI analysis](screenshots/30_result_details_top.png)

## 11.1 Top of the page

- **Breadcrumb**: *Execution Centre › Test run RUN-… › Record #…*
- **Title**: the test case and its status. A **Flaky** badge appears if the test failed and then passed on retry.
- **History context**:
  - whether this is the latest execution of the test, or which run is,
  - the last valid execution,
  - a green *Resolved in a later execution* note if it later passed,
  - an *Excluded from reporting* note if applicable,
  - links to every execution of the test (oldest first) and to the full execution history.
- **Execution summary**:
  - test case and Azure TC, user story, module, case type,
  - environment, status, duration, attempts,
  - started and completed times,
  - requested by, approved by, executed by,
  - run type and evidence folder,
  - the script file and Playwright test name.

## 11.2 Attempts

Each attempt has its own tab, for example *Attempt 1 · Failed* and *Attempt 2 (retry) · Failed*. The last failed attempt opens first. The line under the tabs shows the attempt's status, start time, duration and the code location where it failed.

## 11.3 Screenshots, video and other files

![Figure 11-2 – Evidence gallery](screenshots/32_evidence_gallery.png)

The **Evidence gallery** contains:

- **Screenshots**: the full-page failure screenshot and the viewport frame at the moment of failure. Click a screenshot to enlarge it (Figure 11-3). In the enlarged view, use **Open original** or **Download**.
- **Screen recording**: a video of the attempt. Play it in the page, or use **Download video**.
- **Playwright trace**:
  - **Open in Playwright Trace Viewer** opens the trace in a new tab (Figure 11-4),
  - **Download trace.zip** saves it. Offline, open it with `npx playwright show-trace trace.zip`.
- **Other files**: logs and the page snapshot, as buttons.

![Figure 11-3 – Enlarged failure screenshot](screenshots/36_screenshot_zoom.png)

![Figure 11-4 – Playwright Trace Viewer opened from the result](screenshots/37_playwright_trace_viewer.png)

The trace (Figure 11-4) is the richest evidence:

- every action with its duration and locator,
- *Before* and *After* snapshots of the page,
- console, network, errors and source.

Click an action in the left list to see the page at that moment.

> **Note:** Evidence files are removed after a retention period, sooner for clean passed results than for failures. Removed files are shown as *Removed by retention*. The result record, its error and its AI analysis always remain.

## 11.4 Execution timeline

![Figure 11-5 – Execution timeline](screenshots/33_execution_timeline.png)

The **Execution timeline** lists each step from the trace:

- the step category and when it started,
- how long it took and the selector used,
- the error, shown in red, on the failing step.

If no trace was recorded, the test case steps are shown instead.

## 11.5 Technical logs

![Figure 11-6 – Technical logs: stack trace, browser console and network failures](screenshots/34_technical_logs.png)

**Technical logs** has five expandable sections:

| Section | Contents |
|---|---|
| **Assertion details** | The error message and code location (open by default for failures) |
| **Stack trace** | The full stack trace |
| **Playwright / test output** | Standard output and error of the test |
| **Browser console** | All console messages with time and type. The heading shows the number of errors and warnings. Uncaught page errors are highlighted |
| **Network failures** | Failed requests (method, URL, status) out of the total number of requests |

## 11.6 Using evidence to find the source of a failure

| The evidence shows… | Likely source |
|---|---|
| The screenshot or trace shows the application doing the wrong thing (wrong value, missing data, an error message or a 500 response for a valid action) | **Application defect** |
| The application looks correct, but a locator found nothing or the wrong element, or an assertion is stricter than the test case | **Automation defect** (script or locator) |
| The data the test needs is missing, already used, or in an unexpected state | **Test data issue** |
| Login fails, the page does not load, or there are time-outs or network errors on unrelated requests | **Environment issue** |
| The evidence is incomplete or contradictory | **Inconclusive**. Investigate manually (re-run headed, read the trace) |

Background console errors and failed requests that are not on the failing step are often noise. The AI analysis says explicitly when it considers them unrelated.

# 12 AI Analysis and Review Queue

The **AI Analysis** page has three tabs:

- **Review queue (n pending)**
- **Defects (n)**
- **AI activity log**

![Figure 12-1 – AI Analysis review queue (Pending)](screenshots/40_ai_analysis_review_queue.png)

## 12.1 How analyses are created

After each execution, every **failed** test is analysed automatically. The AI receives:

- the error and stack trace,
- the test case,
- the trace, the page snapshot and the screenshots (if enabled),
- every attempt.

An analysis can also be started with **Analyse** (run detail), **Run AI failure analysis** or **Re-analyse** (result page). Re-analysing creates a new analysis. The older one is then marked *newer analysis #n exists*.

## 12.2 Reading an analysis card

![Figure 12-2 – An analysis card with a proposed automation fix](screenshots/41_analysis_card_with_fix.png)

Each card shows:

| Element | Meaning |
|---|---|
| **#62** | The analysis number |
| Priority (**Critical / High / Medium / Low**) | How urgent the review is. Hover for the reason |
| Category and classification | For example *Automation Script Failure* and *Automation defect* (see 12.3) |
| **% confidence** | The AI's own confidence estimate. Treat a low value as "investigate", not "ignore" |
| **MOCK** | Produced by rules, not by an AI model |
| Review status | **PENDING**, **APPROVED** or **DISMISSED** |
| Result line | The test status, the test (link to evidence), the run (link) and the story |
| **Root cause** / **Recommended action** | The AI's explanation and the advice |
| Evidence bullets | The key facts the AI used |
| **Proposed automation fix** | Only for automation problems: the file, a description and suggested code |
| Review line | After a review: the decision, who made it, when, and the comment |

The **AI failure analysis** panel on a result page (Figure 12-3) shows the same analysis in more detail:

- **What happened**,
- **Failed step**, **Expected** and **Actual**,
- **What to investigate next**,
- which evidence was sent to the AI.

![Figure 12-3 – AI failure analysis on the result page](screenshots/35_ai_failure_analysis_panel.png)

## 12.3 Failure classifications

| Category (detailed) | Classification (broad) |
|---|---|
| Application Defect | Application defect |
| Automation Script Failure, Locator Failure | Automation defect |
| Environment Failure, Authentication Failure | Environment issue |
| Test Data Failure | Test data issue |
| Timeout, Unknown Failure, or any analysis the AI marks inconclusive | Inconclusive |

## 12.4 Review statuses and views

The selector at the top switches between **Pending**, **Approved**, **Dismissed** and **All**, each with a count:

- **Pending** is sorted Critical and High first, then oldest first.
- For the other views, **Sort** offers *Most recently reviewed* or *Analysis date (newest first)*.

Reviewed analyses stay in the Approved or Dismissed view permanently.

> **Important:** Approving or dismissing changes only the **review status**. The AI classification, the analysis, the execution result and the evidence are never changed. Nothing is published without a further confirmation.

## 12.5 Actions on a pending analysis

Each pending card has up to four buttons. Every button opens a confirmation dialog with a comment field.

![Figure 12-4 – Approve dialog](screenshots/44_approve_analysis_dialog.png)

**A. Approve.** Records that you agree with the analysis. It is a review decision only. The proposed script fix is **not** used for regeneration. Use it when the analysis is correct and no script fix needs to be carried forward, for example an environment issue that has been noted.

![Figure 12-5 – Accept script fix dialog](screenshots/42_accept_script_fix_dialog.png)

**B. Accept script fix** (only shown when there is a proposed fix). Approves the analysis **and** accepts its proposed correction as input for the next script regeneration. **The script is not changed now.** The fix is applied the next time the script is regenerated with UAT feedback, provided this is still the test's latest failure. The new version is staged and still needs your approval before promotion (Chapter 13).

![Figure 12-6 – Confirm defect dialog](screenshots/43_confirm_defect_dialog.png)

**C. Confirm defect → bug draft.** Approves the analysis as an **application defect** and creates a **bug draft**. Enter a **Verification note (how was it reproduced?)**. Nothing is sent to Azure DevOps until the draft is approved and published (Chapter 14). The card then shows *Bug draft #n*.

**D. Dismiss.** Records that the analysis is not useful or not relevant, for example a known environment outage or a wrong analysis. Add a comment saying why.

| Action | Review status | Decision recorded | Side effect |
|---|---|---|---|
| Approve | Approved | approved | None |
| Accept script fix | Approved | script fix accepted | The fix is used at the next **Regenerate with UAT feedback** |
| Confirm defect | Approved | defect confirmed → bug draft | A bug draft is created (not published) |
| Dismiss | Dismissed | dismissed | None |

## 12.6 Bulk selection and bulk actions

![Figure 12-7 – All visible pending analyses selected](screenshots/45_bulk_selection.png)

- **Select all visible pending (n)** ticks every pending card on screen. You can also tick individual cards. **Clear selection** clears them.
- **Approve selected** / **Dismiss selected** act on the ticked cards.
- **Approve all (n)** / **Dismiss all (n)** act on **every pending analysis that matches the current filters**, not only those on screen. Approved and dismissed analyses are never touched.

![Figure 12-8 – Approve all confirmation](screenshots/46_approve_all_dialog.png)

Safety rules:

- If the number of matching analyses has changed by the time you confirm **Approve all** or **Dismiss all**, nothing is changed and you are asked again.
- With selected items, any analysis that is no longer pending, or that someone else changed meanwhile, is skipped. A result box above the queue lists what was not updated and why.
- A double click or repeated submission is recognised and is not applied twice.

> **Warning:** Bulk actions only **approve** or **dismiss**. Accepting script fixes and confirming defects is always done one analysis at a time, because each needs individual judgement.

## 12.7 Filters, history and reopening

![Figure 12-9 – Approved view with an analysis's review history](screenshots/47_approved_view_with_history.png)

**Filters** (combinable, with **Reset filters (n)**):

- **From** / **To**,
- **User story**,
- **Test case (AQA-)**,
- **Test run ID**,
- **AI classification** (broad classification or detailed category),
- **Priority**,
- **Reviewed by**: filter by reviewer,
- **Search**: keywords.

![Figure 12-10 – Filtering all analyses of US 26559 classified as Automation defect](screenshots/48_analysis_filters.png)

**History** on any card shows each review step: previous and new status, the decision, who, when, whether it was part of a bulk batch, and the comment.

**Reopen** (QA leads only) returns an approved or dismissed analysis to Pending. A reason of at least 10 characters is required, and the earlier review stays in the history. It is not available once a bug draft exists for the analysis.

## 12.8 AI activity log

![Figure 12-11 – AI activity log](screenshots/50_ai_activity_log.png)

The **AI activity log** lists every AI call with:

- time, agent, provider and model,
- the story,
- success or error, with the output summary or the error,
- tokens used and duration.

Use it when an analysis or a generation fails.

# 13 AI Script Healing and Regeneration

"Script healing" is the controlled loop that corrects automation scripts based on real UAT failures. Each step and its screen:

| # | Step | Where | Figure |
|---|---|---|---|
| 1 | A test fails | Run Tests / Execution Centre | 9-4 |
| 2 | Evidence is captured | Result page | 11-2 to 11-6 |
| 3 | AI analyses the failure | Automatic | 12-3 |
| 4 | AI proposes an automation correction | *Proposed automation fix* on the card | 12-2 |
| 5 | QA reviews the proposal against the evidence | AI Analysis, result page, trace | 11-4, 12-2 |
| 6 | QA clicks **Accept script fix** | AI Analysis | 12-5 |
| 7 | The accepted fix waits for the next eligible regeneration | (stored, script unchanged) | – |
| 8 | QA opens **Automation Management** | Sidebar | 8-1 |
| 9 | QA clicks **Review**, then **Regenerate with UAT feedback** | Script review dialog | 8-3 |
| 10 | QA reviews the new staged version (validation, code) | Script review dialog | 8-3 |
| 11 | QA clicks **Approve & promote to framework** | Script review dialog | (see 8.5) |
| 12 | The new version is used in the next run | Run Tests | 9-2 |

After step 9, the notification reads, for example: *New version #11 generated from UAT feedback with 2 accepted script fix(es) (AQA-23, AQA-39): validated*.

## 13.1 Why accepted fixes must belong to the latest failure

A proposed fix was written for the script version and UAT behaviour of one particular run. At regeneration, the platform uses only the fixes accepted on the analysis of **each test case's latest failure**. Fixes accepted on older failures are left out, because they may no longer apply. These stale fixes are never deleted; they are simply not used.

**What this means for you:**

- After a new run, accept fixes on the **new** analyses, not on old ones.
- If an older analysis held the right fix but a newer failure exists, accept the fix on the newer analysis. A QA lead can reopen an older one if needed.

## 13.2 How accepted fixes are tracked

- The card shows *script fix accepted by <name> on <date>*, and its **History** records it.
- The regeneration notification lists the test cases whose fixes were applied.
- **Settings & Status › Audit log** records *failure.fix_accept* when you accept a fix, and *failure.fix_applied* for each fix used in a regeneration, together with the script number.

## 13.3 Shared helpers affect several tests

A story's generated script is one file containing all of the story's tests and the helper functions they share. A correction to a shared helper (for example a confirmation check used by every "move document" test) changes the behaviour of **every test that uses it**. Therefore:

- When several analyses propose the same helper fix, accept it on one or more of them. The regenerated helper serves all tests.
- After promoting, re-run **all** of the story's tests, not only the one that failed.

## 13.4 Regeneration is not promotion

**Regenerate with UAT feedback** only creates a **new staged version**, which is validated automatically. The active (promoted) version stays in use until you review the new version and click **Approve & promote to framework**. Older unpromoted versions are marked rejected (superseded) and kept for history.

> **Current limitation:** The review dialog shows the complete code of a version, but there is **no side-by-side comparison** with the previous version. To compare, open both versions with **Review**, or ask the automation engineer to compare the files in the regression repository.

# 14 Bug Creation and Azure DevOps Integration

## 14.1 Types of failure – do not raise a bug for every failure

| Type | Example | What to do |
|---|---|---|
| **Application defect** | AeliusCase saves the wrong value or shows an error for a valid action | **Confirm defect → bug draft** |
| **Automation defect** | A locator targets the wrong dialog; an assertion is stricter than the test case | **Accept script fix**, regenerate and retest. No bug |
| **Test data issue** | The automation case is missing a document that the test needs | Correct the data (or **Approve** / **Dismiss** with a comment), then retest |
| **Environment issue** | UAT login time-out, service unavailable | **Approve** or **Dismiss** with a comment and retest when UAT is healthy |
| **Inconclusive** | Evidence is contradictory | Investigate manually, then choose one of the above |

> **Important:** Confirm a defect only after you have checked the evidence and, where possible, reproduced the behaviour by hand in UAT. Record how you reproduced it in the verification note.

## 14.2 From analysis to bug draft

1. In **AI Analysis › Review queue**, open the pending analysis.
2. Check the evidence (Chapter 11).
3. Click **Confirm defect → bug draft**, write the **Verification note** and confirm (Figure 12-6).
4. A bug draft is created with these starting values:
   - **Title**: `[US<story>] <test title>`,
   - **Reproduction steps**: a generic step referring to the evidence,
   - **Expected result**: *As specified in the linked test case*,
   - **Actual result**: the error message,
   - **Severity**: 3 - Medium,
   - **Priority**: 2.

If a draft already exists for the same story, test case and error, the existing draft is reused instead of creating a duplicate.

## 14.3 Reviewing, approving and publishing the bug

![Figure 14-1 – Defects tab (no bug drafts exist yet)](screenshots/49_defects_tab.png)

Open **AI Analysis › Defects**. Each bug has a number, title, severity, priority, story, status (**draft**, **approved**, **published** or **rejected**) and its Azure Bug ID.

1. **Edit** (draft only). Rewrite the draft so a developer can act on it:
   - **Title**,
   - **Reproduction steps (one per line)**,
   - **Expected result**,
   - **Actual result**,
   - **Severity** (1 - Critical to 4 - Low),
   - **Priority** (1–4).

   Click **Save**.
2. **Approve** (draft). Marks the draft as approved.
3. **Publish** (approved). After confirming *Create this bug in Azure DevOps?*, the platform creates an Azure DevOps **Bug**:
   - with the reproduction steps, expected result, actual result and environment,
   - with severity and priority,
   - tagged **AQA; AI-Detected; Regression**,
   - with the configured area and iteration,
   - linked to the **User Story** (Related) and, if the test case was published, to the **Azure DevOps test case** (Tested By),
   - with the failure **screenshots and trace attached** when evidence attachment is enabled.

   If an open bug with the same title already exists in Azure DevOps, it is **reused** and the notification says so.
4. **Reject** (draft or approved). Discards the draft.

After publishing, the **Azure Bug** column shows the Azure DevOps bug ID. Open the bug in Azure DevOps to follow it.

> **Current status:** No bug drafts have been created on this instance yet, so the bug editor and a published bug are not shown in screenshots. See Appendix A.

## 14.4 Updating bug status and tracking the fix

The platform **never closes or changes existing Azure DevOps bugs**. Assignment, status changes (Active, Resolved, Closed), development tracking and comments are done in **Azure DevOps** according to the team's bug process. When the story is retrieved again, its **Linked bugs** field shows the linked bug IDs.

# 15 Regression Retesting and Bug Closure

> **Current limitation:** The platform has **no screen that lists resolved bugs** and does not change bug status. Bug retesting is done by combining Azure DevOps (to find and close bugs) with the platform's **Retest** runs and execution history (to prove the fix). The steps below describe this combined process.

## 15.1 Finding bugs to retest

1. In Azure DevOps, query the Bugs whose state is **Resolved**. Bugs created by the platform carry the tag **AQA**.
2. For each bug, note the User Story and the test case (the bug's *Related* and *Tested By* links, and the title `[US…] …`).

## 15.2 Retesting

1. Make sure the test environment contains the fix (ask the developer which UAT build includes it).
2. Open **Run Tests**, select **User Story regression**, enter the story and tick the affected test cases. Include related regression cases from the story's regression scope (Chapter 4).
3. Set **Execution type** to **Retest** (or leave it empty: it becomes Retest automatically when all selected tests last failed).
4. Give the run a clear name, for example *Retest Bug 12345*.
5. **Request execution**, then **Approve & run on UAT**.

## 15.3 Reviewing the outcome

- **The test passes.** The earlier failure is marked **✓ resolved in RUN-x**, and Latest Results shows **failure resolved by retest**. Open the test's history, tick the old failure and the new pass, and use **Compare** (Figure 10-7) to confirm that the same step now succeeds. Check the video or trace of the passing run.
- **The test fails again.** A new AI analysis is created. If it confirms the same defect, the bug still reproduces.

## 15.4 Recording the result and closing the bug

| Outcome | In Azure DevOps (team process) | In the platform |
|---|---|---|
| Fix verified | Add the passing Run ID (and record link) to the bug and close it according to the bug workflow | Optionally **Publish results to Azure DevOps** for the retest run. **Approve** the new analysis if one exists |
| Still reproduces | Reopen or return the bug to the developer with the new Run ID and evidence | Review the new analysis. **Confirm defect** links to the existing draft instead of creating a duplicate |
| Fails for a different reason | Keep the bug as it is. Investigate the new failure separately | Handle the new analysis as in Chapter 12 |

# 16 Reports and QA Dashboard

## 16.1 Interpreting the Dashboard

![Figure 16-1 – Dashboard, lower part: failing tests, recent runs, AI reviews and approvals](screenshots/03_dashboard_lower_section.png)

The Dashboard deliberately shows two perspectives that are **never combined**.

**Current QA status (latest result per test)** answers "where are we now?" It uses only each test's most recent execution.

| Tile | Calculation |
|---|---|
| Tests | Tests with at least one counted execution |
| Latest passed / failed / timed out / skipped | The test's latest execution has that status. The *after earlier failures* hint counts tests that pass now but failed before |
| Current pass % | latest passed ÷ tests |
| Last valid execution line | The most recent Passed / Failed / Timed Out of every test, shown when some latest results are Skipped, Blocked or Not Run |

**Historical execution statistics (every execution record)** answer "how has it gone over time?"

| Tile | Calculation |
|---|---|
| Executions | All counted execution records |
| Historical passes / failures / skips | Counts over all records |
| Historical failure rate | (failed + timed out) ÷ (passed + failed + timed out) |
| Test runs | Number of runs. The hint shows how many executions were flaky |

**Example from Figure 2-2:**

- **Current pass % 66%**: 31 of 47 tests pass on their latest run. 29 of those 31 had failed before.
- **Historical failure rate 53.8%**: over all 197 executions, more than half failed, because the scripts were corrected over several rounds.

Both numbers are correct. They answer different questions.

Other tiles:

- **Excluded results**: records excluded by a QA lead. They count in neither perspective.
- **Failing now**: latest result failed or timed out.
- **Awaiting investigation**: failing now and its analysis is not yet reviewed.
- **AI failure analysis reviews**: Pending, Approved and Dismissed counts.
- **Waiting for approval**: test cases, executions and bug drafts waiting for a decision.

> **Tip:** Before reporting a pass rate, check **Excluded results** and **Blocked / Not Run**. A low pass rate caused by blocked tests indicates an environment problem, not product quality.

## 16.2 Reports

![Figure 16-2 – Reports](screenshots/51_reports.png)

**QA report for a user story** includes:

- the story details and regression scope,
- the test cases generated and approved,
- the coverage matrix and automation coverage,
- the latest execution summary,
- failed test details with the AI root cause,
- defect references and evidence links.

To produce a report:

1. Choose the **User story**. The list shows each story with its number of executions.
2. Click **View** to open the report in a new tab, or **Generate & save (HTML, Markdown, JSON)** to save it in three formats.
3. Saved files are listed under **Saved reports**. Click one to open it.

> **Note:** The Dashboard and Execution Centre cannot be exported directly. Use the story report, or share a filtered Execution Centre link (the filters are in the address).

# 17 Settings and Status

![Figure 17-1 – Settings & Status](screenshots/52_settings_and_status.png)

## 17.1 Integrations

Settings & Status lists three integrations:

- **Azure DevOps**
- **AI provider**
- **Regression framework**

Each shows a status badge:

| Badge | Meaning |
|---|---|
| OK | The last check succeeded |
| FAILED | The last check failed (details below the badge) |
| NOT CHECKED | Configured but not checked live yet |
| NOT CONFIGURED | Settings are missing. The missing items are listed in red |

The status shown when the page opens is based on the configuration only. Click **Run live connection check** to:

- call Azure DevOps (read-only),
- call the AI provider,
- inspect the regression framework.

> **Note:** There is no separate *Database* or *Evidence storage* indicator. If the database or evidence storage were unavailable, pages would fail to load or evidence links would show errors (see Chapter 18).

## 17.2 Configuration (secrets are never shown)

This section summarises the current configuration:

- **Azure DevOps**: organisation and project, whether a token is configured, whether writes are enabled, the default plan and the accepted ID prefixes.
- **AI**: provider, model, effort, whether a key is configured, and whether screenshots are sent to the AI.
- **Regression framework**: its path, whether promotion is enabled, the allowed environments and the UAT hosts.
- **Server**: address and whether an API token is required.

Configuration is changed in the platform's `.env` file by the instance owner and takes effect after a restart. It cannot be changed from the browser.

## 17.3 Users and permissions

There are no user accounts in the platform:

- **Users** are identified by the reviewer name they type.
- **Access** is controlled by the API token when one is required.
- **QA leads** are listed in the platform configuration (`QA_LEADS`). Only QA leads can:
  - exclude results from reporting and restore them,
  - merge test identities,
  - reopen reviewed AI analyses.

## 17.4 Audit log

The **Audit log (latest 100)** lists who did what and when: requests, approvals, promotions, analyses, reviews, fix acceptance and publishing. Use it to trace any change.

# 18 Troubleshooting

For each problem: what you see, likely causes, how to check, what to do, and when to involve the development team (the platform administrators).

### Cannot access the platform or "log in"

| | |
|---|---|
| Symptoms | The page does not load; a `401 UNAUTHORIZED` error; actions fail with *requires a QA lead* |
| Possible causes | Wrong URL; the server is not running; API token missing or wrong; your name is not a QA lead |
| Verification | Check the URL with the instance owner; check whether the **API token** box is shown and filled in; check the spelling of your reviewer name |
| Solution | Use the correct URL; paste the token again (it is lost when the tab session ends); ask for QA-lead rights only if you need them |
| Escalate when | The server does not respond, or a valid token is refused |

### User Story cannot be retrieved

| | |
|---|---|
| Symptoms | **Action failed** after **Retrieve** |
| Possible causes | Wrong ID; the item is not a User Story in the configured project; Azure DevOps is unreachable or the token has expired; the badge shows *not configured* |
| Verification | Open the story in Azure DevOps; run **Settings & Status › Run live connection check** |
| Solution | Correct the ID. If Azure DevOps is down, use **Manual entry (offline)** temporarily |
| Escalate when | The live check fails for Azure DevOps |

### AI analysis fails / AI test case generation fails

| | |
|---|---|
| Symptoms | **Action failed** after **Analyse User Story**, **Re-analyse** or **Generate test cases**; no new version appears |
| Possible causes | AI provider unavailable or timed out; the story text is empty or very large |
| Verification | **AI Analysis › AI activity log**: look for a red *error* row and its message |
| Solution | Try again after a few minutes; make sure the story has a description and acceptance criteria |
| Escalate when | Errors repeat, or the header shows **AI: MOCK** unexpectedly |

### Test cases cannot be published

| | |
|---|---|
| Symptoms | The **Publish to Azure DevOps** button is disabled, or publishing fails |
| Possible causes | No **approved** case selected; manual-entry story; Azure DevOps is *read-only*; token lacks Test Plan rights; wrong plan ID |
| Verification | Check the review status, the story badge and the header badge; read the error message |
| Solution | Approve the cases; retrieve the story from Azure DevOps; use a valid plan ID or a plan name |
| Escalate when | Writes need to be enabled, or permissions are missing |

### Automation script cannot be generated / regeneration fails

| | |
|---|---|
| Symptoms | **Generate Playwright script** disabled or failing; regeneration refused |
| Possible causes | No approved case selected; AI error; for regeneration: *There are no failed UAT results for these test cases*; the regression framework path is not available |
| Verification | AI activity log; the Automation Management framework panel for problems |
| Solution | Select approved cases; run the tests before regenerating with feedback; generate without feedback by selecting the cases again on the story page |
| Escalate when | The framework panel shows problems, or the runner is missing |

### Validation failed / cannot promote

| | |
|---|---|
| Symptoms | Status **validation failed**; no **Approve & promote** button |
| Possible causes | Syntax or rule errors in the generated code; promotion disabled |
| Verification | The validation list in **Review**; the promotion badge |
| Solution | **Edit code** and **Save as new version**, or regenerate |
| Escalate when | Promotion is disabled but required |

### Test execution cannot start

| | |
|---|---|
| Symptoms | **Request execution** disabled; run stays *pending approval* or becomes *blocked* or *failed* |
| Possible causes | No automated case selected (promote the script first); the run is not approved; the environment is not allowed; the UAT host is not allow-listed |
| Verification | Run detail error alert and log; Settings: allowed environments and UAT hosts |
| Solution | Promote the script; approve the run; use *uat* |
| Escalate when | The run is blocked by configuration |

### Tests time out

| | |
|---|---|
| Symptoms | Status **Timed Out**; many tests failing at login or page load |
| Possible causes | UAT slow or down; authentication problems; a script waiting for an element that never appears |
| Verification | Trace and video at the failing step; network failures; whether many tests time out at the same step |
| Solution | If UAT is unhealthy, retest later and dismiss environment analyses with a comment; otherwise treat it as a script problem |
| Escalate when | UAT is consistently slow or unreachable |

### Screenshots, videos or traces cannot be opened

| | |
|---|---|
| Symptoms | Broken image, 401 or 404 on evidence; *Removed by retention* |
| Possible causes | API token missing in this tab; the files were removed by the retention policy; video is disabled |
| Verification | Re-enter the token and reload; check the date of the result |
| Solution | Use more recent runs; download important evidence (or attach it to the bug) before retention removes it |
| Escalate when | Recent evidence is missing |

### Azure DevOps synchronisation fails

| | |
|---|---|
| Symptoms | Publishing test cases, results, associations or bugs fails |
| Possible causes | Token expired or missing rights; writes disabled; the item was deleted in Azure DevOps |
| Verification | Live connection check; audit log; error text |
| Solution | Retry after the cause is fixed. Already created items are reused |
| Escalate when | The token needs renewal or rights |

### AI provider unavailable

| | |
|---|---|
| Symptoms | AI actions fail; the live check fails for the AI provider; **MOCK** badges appear |
| Possible causes | Provider outage, expired key or missing configuration |
| Verification | Settings live check; AI activity log |
| Solution | Wait and retry. Do not base decisions on MOCK results |
| Escalate when | It lasts longer than a short outage |

### Database connection fails

| | |
|---|---|
| Symptoms | Pages show red errors or stay empty; *database is locked* |
| Possible causes | Two server processes using the same data folder; another tool holding a lock; disk problem |
| Verification | Whether other pages load; ask the instance owner |
| Solution | Nothing to do on the user side |
| Escalate when | **Immediately**. Do not retry write actions repeatedly |

# 19 Recommended QA Workflow

The full lifecycle is shown in Figure 1-1. Use this checklist for each User Story.

## 19.1 Daily workflow

| # | Step | Screen | Human approval |
|---|---|---|---|
| 1 | Retrieve the User Story | User Story Testing › **Retrieve** | – |
| 2 | AI requirement analysis | **Analyse User Story** / **Re-analyse** | Review (no button) |
| 3 | Impact analysis review | Impact analysis, Existing & missing coverage | Review (no button) |
| 4 | Test case generation | **Generate test cases** | – |
| 5 | QA review | Edit, **Approve**, Reject | **Yes** |
| 6 | Test Plan publishing (optional) | **Publish to Azure DevOps** | **Yes** |
| 7 | Automation generation | **Generate Playwright script** | – |
| 8 | Script review and promotion | Automation Management › **Approve & promote to framework** | **Yes** |
| 9 | Execution | Run Tests › **Request execution** › **Approve & run** | **Yes** |
| 10 | Evidence review | Execution Centre › result page | Review |
| 11 | AI failure analysis review | AI Analysis › Approve / **Accept script fix** / **Confirm defect** / Dismiss | **Yes** |
| 12 | Bug creation | Defects › Edit › **Approve** › **Publish** | **Yes** |
| 13 | Development fix | Azure DevOps (developer) | – |
| 14 | Regression retesting | Run Tests › execution type **Retest** | **Yes** |
| 15 | Bug closure | Azure DevOps (QA, team process) | **Yes** |
| 16 | QA reporting | Dashboard, Reports › **Generate & save** | – |

## 19.2 Start of the day

- Check the **Dashboard**: *Failing now*, *Awaiting investigation*, *Waiting for approval*.
- Clear **AI Analysis › Pending** for yesterday's runs, Critical and High first.
- Check **Run Tests** for runs waiting for approval.

## 19.3 Final QA process checklist (per User Story)

- [ ] Story retrieved from Azure DevOps (not only manual entry)
- [ ] Analysis summary, acceptance criteria, questions and assumptions reviewed and resolved
- [ ] Impacted modules, case types and regression scope confirmed
- [ ] Every generated test case reviewed: steps, data, duplicate check
- [ ] Every acceptance criterion is **covered** in the coverage matrix
- [ ] Approved test cases published to the correct Test Plan (if the team uses Test Plans)
- [ ] Script generated, validation passed, code reviewed, promoted
- [ ] All story tests run on UAT; the run is named clearly
- [ ] Every failure investigated using its evidence
- [ ] Every AI analysis reviewed (no Pending items left for the story)
- [ ] Automation defects corrected (accepted fixes → regenerate → promote → retest)
- [ ] Application defects drafted, edited, approved and published as bugs
- [ ] Bugs retested after the fix and closed in Azure DevOps
- [ ] Latest Results for the story all passing, or the remaining failures explained
- [ ] Story QA report generated and saved

# 20 Glossary and FAQs

## 20.1 Glossary

| Term | Meaning |
|---|---|
| AQA-n | ID of a test case generated by the platform |
| TC n | ID of a test case in Azure DevOps |
| US n | ID of a User Story in Azure DevOps |
| Acceptance criterion (AC) | A condition the story must meet to be accepted |
| Impact analysis | The AI's assessment of what the change affects and what must be retested |
| Coverage matrix | Table showing which acceptance criteria are covered by approved or existing tests |
| Duplicate check | Comparison of a generated case with existing tests: NEW, SIMILAR or DUPLICATE |
| Regression framework / regression pack | The Playwright test project that holds the AeliusCase automated regression tests |
| Staged script | A generated script stored in the platform, not yet in the regression framework |
| Promote | Copy an approved, validated script into the regression framework, making it the active version |
| UAT feedback | Latest UAT failure messages and accepted script fixes, used to regenerate a script |
| Accepted script fix | An AI-proposed correction that QA accepted for the next regeneration |
| Test run (RUN-n) | One approved execution of one or more tests |
| Record | One test's result in one run |
| Attempt / retry | One try of a test within a record. Retries are further attempts after a failure |
| Flaky | Failed, then passed on retry, in the same record |
| Latest execution | The most recent result of a test |
| Last valid execution | The most recent Passed, Failed or Timed Out result of a test |
| Resolved by retest | An earlier failure followed by a later pass |
| Excluded | A result kept in history but not counted in reporting (QA lead decision) |
| Trace | Playwright file recording every action, page snapshots, console and network |
| AI analysis | The AI explanation of a failed result, with a review status |
| Confidence | The AI's own estimate of how sure it is |
| Bug draft | A proposed bug in the platform, not yet in Azure DevOps |
| QA lead | A user listed in the platform configuration with extra rights (exclude, merge, reopen) |
| MOCK | Output produced by rules, not by an AI model |

## 20.2 Frequently asked questions

**What is the difference between approving an AI analysis and accepting a script fix?**
**Approve** records that you agree with the analysis. That is all. **Accept script fix** also stores the proposed code correction so that the next **Regenerate with UAT feedback** includes it. Neither changes the active script.

**Why are previous failed runs kept when the test now passes?**
For traceability, trend and flakiness analysis, and as evidence for bugs. The failure is marked *resolved in RUN-x*, and it no longer affects the **Current QA status**.

**Why can a test fail when the application works correctly?**
The automation can be wrong:

- a locator matches the wrong element,
- an assertion expects different wording,
- the test data is missing,
- UAT is slow or unavailable.

The AI classification and the evidence help tell these apart. That is why every failure is reviewed before a bug is raised.

**Why must a script be promoted after regeneration?**
Regeneration only creates a staged candidate. Test runs use the promoted version in the regression framework. A person must review the new version before it replaces the active one.

**How do I find old execution evidence?**
Open **Execution Centre › All Executions**, filter by story, test case, run ID or date, and click the record. Alternatively, open the test's **execution history** and use its evidence links. Very old files may have been removed by retention; the record and analysis remain.

**How do I see the latest status of a test?**
Use **Execution Centre › Latest Results** (one row per test), or the **Latest execution** box on the test's history page.

**How do I distinguish an application bug from an automation issue?**
Look at the screenshot, video or trace at the failing step:

- If AeliusCase did the wrong thing, it is an application defect.
- If AeliusCase did the right thing but the test checked it wrongly or could not find the element, it is an automation issue.

When unsure, reproduce the steps manually in UAT.

**Can I approve or dismiss many analyses at once?**
Yes, with **Approve selected / Dismiss selected** or **Approve all / Dismiss all** (all pending analyses matching the filters). Accepting fixes and confirming defects is done one at a time.

**Does the platform close bugs in Azure DevOps?**
No. It only creates bugs that QA approved. Status changes and closure are done in Azure DevOps.

**Who can see what I approved?**
Everyone. Your reviewer name, the time and your comment are shown on the item and in the audit log.

# Appendix A – Screenshot checklist

## A.1 Screens captured

All 51 screenshots are in the `screenshots` folder next to this manual. They were captured on 17 December 2026 from the running platform at a desktop viewport of 1440 × 900 pixels.

The capture tool blocked every request that could change data. Dialogs were opened and then cancelled, and nothing was approved, published, promoted, requested or regenerated.

Every screenshot in the folder appears in the manual as a figure. Long pages were captured as readable sections rather than as one very long image.

## A.2 Screens that could not be captured

| Requested screen | Status | Prerequisite to capture it |
|---|---|---|
| Login page | **Does not exist** | The platform has no login page (see 2.1). The **API token** box appears only on an instance that requires a token. This instance does not |
| Execution progress (running) | Not captured | A run must be approved and running. Capture it during the next approved UAT run |
| *Waiting for your approval* panel | Not captured | At least one requested run not yet approved |
| **Approve & promote to framework** button | Not captured | A script version with status *validated*, which exists after the next generation or regeneration |
| Bug draft editor and an approved draft | Not captured | A bug draft created with **Confirm defect** on a verified application defect |
| Published Azure DevOps bug ID | Not captured | An approved bug published to Azure DevOps |
| Published test case IDs (TC n) and the publish success message | Not captured | An approved publish of test cases to a Test Plan |
| Azure DevOps test run badge after **Publish results to Azure DevOps** | Not captured | A completed run published to Azure DevOps |
| Results after a live connection check | Not captured | Click **Run live connection check** in Settings (read-only, but calls the AI provider) |
| Database and evidence storage status | **Does not exist** | The platform has no separate indicator for these |
| Resolved-bug list and bug status update | **Does not exist** | Done in Azure DevOps (Chapter 15) |
| Side-by-side script diff | **Does not exist** | See 13.4 |
