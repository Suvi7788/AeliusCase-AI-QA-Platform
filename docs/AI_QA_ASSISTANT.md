# AI QA Assistant

**AI QA Assistant** (left menu) is a chat with Claude inside the platform. You describe a problem or a task in plain language. Claude reads the platform's data with **read-only tools**. Anything that would change data it **proposes** as an action card, and you review, edit and confirm that card. Nothing changes until you confirm, and every confirmed action goes through the platform's normal services and approval gates.

## Setup

Nothing extra. The assistant uses the AI provider and model already configured for the platform:

| `AI_PROVIDER` | What the assistant uses |
|---|---|
| `claude-cli` | The Claude Code CLI signed in on the server machine (`claude -p`, one call per step). This does not need an Anthropic API key. |
| `anthropic` | The Anthropic API (`ANTHROPIC_API_KEY`), with `AI_MODEL` / `AI_EFFORT` |
| `mock` (no provider configured) | A rule-based stand-in that only reads the ids you mention and proposes the obvious action. Every reply is labelled *"Mock assistant (rule-based, no AI model configured)"*. |

`AI_SEND_SCREENSHOTS=true` lets Claude look at the final failure screenshots when it investigates a result (providers that support images only). `AI_TIMEOUT_MS` limits each step.

The page header shows the active provider and model. Enter your name in the reviewer box (top right) first: messages and confirmed actions are recorded under it.

## Using it

- **New conversation**, or pick a suggestion: *Create a missing test case*, *Generate Playwright automation*, *Investigate a failed test*, *Report a bug*, *Analyse a User Story*, *Review regression coverage*.
- **Enter** sends the message. **Shift+Enter** starts a new line.
- Mention ids such as `US26559`, `AQA-30` or `RUN-000073`, and Claude reads them before answering. Without an id, it asks one short question.
- While Claude works, the reply shows what it is doing (*Reading: get test run (RUN-000073)*). A reply takes one to four model calls, so expect seconds with the API and up to a few minutes with the CLI. One reply at a time per conversation.
- Under each reply, **Read N record sets** lists exactly what Claude read. For a failure investigation, a card shows the execution, test case, classification, the evidence files reviewed (with links) and the recommended action.
- Follow-ups keep the context ("Yes, create that", "Now automate it").
- Conversations are listed on the left: open, **Rename** or **Delete** them from the ⋯ menu. *N to review* marks a conversation with proposals waiting.

## Proposals: review, edit, confirm

A write action appears as a card marked **Waiting for your review**. It shows Claude's reason and a one-line summary of what will happen.

- **Create test case** and **Edit test case**: an editable form (title, description, preconditions, steps with ↑ ↓ reordering, type, priority, module, case type, automation).
- **Draft bug**: an editable form (title, description, preconditions, one action per step, expected, actual, and your Azure DevOps project's severity and priority).
- Any other action: its input as a table. **Edit as JSON** changes any field.
- **Confirm** runs it as you. Your (edited) input is validated again on the server first. **Reject** (optional reason) runs nothing.

The card then shows the **real outcome from the platform**, never Claude's description of it:

| Action | What the result card shows |
|---|---|
| Create test case | AQA id and title (link), created, review status *draft*, approval still required, Azure DevOps *not published*, duplicate check |
| Generate automation | Script version and file (link), test cases, validation status and issues, accepted fixes applied, promotion still requires approval |
| Draft bug / from result | Bug draft id and title, status, severity and priority, *not reported* |
| Report bug | Azure DevOps bug id with link, title, published (or linked to an existing open bug with the same title), parent story, attachments |
| Run tests | Test run (link), state, environment (UAT), tests |

The outcome is also added to the conversation, so Claude knows it, and it is written to the audit log (`assistant.action`, plus the service's own entry such as `testcase.create` or `bug.publish`).

## Tools

Read tools run without a prompt. Write tools are only proposed.

| Tool | Kind | What it does |
|---|---|---|
| `get_user_story` | read | Story, acceptance criteria, analysis summary and its test cases. Retrieves the story from Azure DevOps (read-only) if needed. |
| `search_test_cases` | read | Test cases by story, status or words |
| `get_test_case` | read | One test case in full, with its recent results |
| `check_test_case_coverage` | read | Is a scenario already covered? (similarity with the story's test cases and the automated specs) |
| `coverage_report` | read | Story coverage: criteria vs test cases, gaps, automation, latest run |
| `list_test_runs`, `get_test_run` | read | Runs, and one run with every result |
| `get_execution_result` | read | Failure message, stack, attempts, evidence (screenshots, videos, trace), the existing AI analysis |
| `list_failure_analyses` | read | AI analyses by story, test, run, status or classification |
| `list_automation_scripts`, `get_script_excerpt` | read | Script versions, validation and promotion status, accepted fixes; the code of one test |
| `search_bugs`, `list_bugs` | read | Similar bugs in the platform and in Azure DevOps (title search); bug drafts and reports |
| `create_test_case` | write | One test case on a story, saved as a **draft** |
| `edit_test_case` | write | Changes to a test case (an approved case goes back to draft) |
| `approve_test_case` | write | QA approval, recorded as you |
| `publish_test_cases` | write | Approved test cases to Azure DevOps Test Plans |
| `generate_automation` | write | Staged and validated script with the existing generator. `useExecutionFeedback` regenerates from failed UAT runs and accepted fixes. |
| `promote_script` | write | Copies a validated version into the regression pack |
| `accept_script_fix` | write | Accepts an AI analysis's proposed script fix |
| `draft_bug_from_result` | write | Bug draft from a failed result (steps up to the failed step, evidence), and confirms the defect on its analysis |
| `draft_bug` | write | Bug draft from a description |
| `report_bug` | write | Approves a draft and creates it in Azure DevOps as a child of its story |
| `run_tests` | write | Requests and approves a **UAT** run |

## Safeguards

- **Only these tools exist.** There is no shell, file, SQL or code-execution tool, and a conversation cannot add one. An unknown tool name is refused and shown as failed.
- **Nothing that changes data runs without your Confirm.** Claude can only propose; the server runs the action on your confirmation, as you, after validating the input again. A proposal cannot be confirmed twice, and a rejected one never runs.
- **The existing gates still apply.**
  - Test cases are created as drafts.
  - Scripts are staged and validated, and promotion is a separate confirmed action.
  - Bugs are drafts until **Report bug** is confirmed, and Azure DevOps writes still need `AZURE_DEVOPS_WRITE_ENABLED`.
  - Runs use UAT only: the execution service refuses any environment not in `REGRESSION_ALLOWED_ENVS`, and production is never allowed.
- **No secrets.** Messages are redacted before they are stored or sent, and the model is told never to include credentials. API keys and PATs are never sent to the model.
- **Honest results.**
  - A confirmed action's card shows the server's actual result or error.
  - A reply that fails shows the error, and nothing was changed.
  - A reply interrupted by a server restart is marked as failed, never left "running".
  - Mock replies are labelled.
- **Data in tags is data.** Content read from Azure DevOps, test output or the regression pack is passed to Claude as data, not instructions.

## Data

Migration `0005_assistant_chat` adds three tables:
- `chat_conversations`: title, owner, related story, test case, run and Azure DevOps ids, timestamps, soft delete;
- `chat_messages`: role user / assistant / tool, content, status, progress, error, provider and model;
- `chat_actions`: tool, read or write, input, reason, status, summary, output, error, who decided and when.

**Delete** hides a conversation; its messages and actions are kept for the audit trail.

## API

| Method | Path | |
|---|---|---|
| GET | `/assistant/tools` | The tool registry (name, kind, description) |
| GET / POST | `/assistant/conversations` | List; create (`{ title? }`) |
| GET / PATCH / DELETE | `/assistant/conversations/:id` | Messages and actions; rename (`{ title }`); delete (hide) |
| POST | `/assistant/conversations/:id/messages` | `{ text }` → 202. The reply is produced in the background; poll the conversation (`status: pending` with `progress`). 409 while a reply is in progress. |
| POST | `/assistant/actions/:id/confirm` | `{ confirm: true, input? }`: runs a proposed write action as the reviewer (`X-QA-User` required); `input` replaces the proposal after validation |
| POST | `/assistant/actions/:id/reject` | `{ reason? }` |

## Examples

- *"Why did AQA-41 fail in RUN-000131?"*
  - Claude reads the result, run and test case, and reviews the failure screenshot.
  - It compares expected and actual, gives a likely root cause and a classification (it says *inconclusive* when the evidence is not enough), and recommends next steps.
- *"Yes, go with step 2"* (search similar bugs and draft one)
  - Claude runs `search_bugs`.
  - If the bug is already in Azure DevOps (e.g. bug 26893), it says so instead of proposing a duplicate.
- *"Create a negative test case for US26559: a user without document edit rights does not get Move to Different Case"*
  - Claude reads the story and its test cases and checks coverage.
  - If a draft already covers it (e.g. AQA-13), it points to that draft rather than duplicating it.
  - Otherwise it proposes **Create test case** for your review.
- *"Update AQA-13 step 3 so it only expects the option to be absent"*: an **Edit test case** card with the steps, for you to adjust and confirm.
- *"Automate AQA-52"*: a **Generate automation** card. After you confirm, the script version is staged and validated; promote it when you have reviewed it.

## Known limitations

- Replies are not streamed token by token. The configured providers return structured answers, so the page shows step progress instead.
- `check_test_case_coverage` is word-similarity based and can miss reworded duplicates. Claude is told to read the story's test cases too; in testing it found a duplicate (AQA-13) that the similarity check scored as new.
- Claude cannot edit Azure DevOps bugs after they are reported, or edit script code directly. Script corrections go through accepted fixes and regeneration.
