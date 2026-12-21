# AI analysis review queue

QA reviews every AI failure analysis in **AI Analysis › Review queue**. A review changes only the analysis's **review status**. The AI outcome (classification, confidence, root cause, evidence, recommendations) and the execution result and evidence are never changed or deleted.

## Review status and decision

| Status | Decisions (`review_decision`) | How |
|---|---|---|
| **Pending** | — | every new analysis |
| **Approved** | `approved` · `confirmed_defect` (also creates a bug **draft**, never published automatically) · `fix_accepted` | Approve, Confirm defect, Accept script fix, Approve selected / all |
| **Dismissed** | `dismissed` | Dismiss, Dismiss selected / all |

- Only **Pending** analyses can be approved or dismissed. A second reviewer gets *"already approved by … on …"* (HTTP 409) instead of overwriting the decision.
- Each decision carries the `reviewVersion` the reviewer saw. If the analysis changed meanwhile, the decision is refused (409); nothing is overwritten.
- **Reopen** (back to Pending): QA leads only (`QA_LEADS`), with a reason. It is not possible while the analysis has a bug draft or bug; reject the draft first.
- Bulk approval never creates bug drafts: confirming a defect is an individual decision.
- **Accept script fix** (individual only) approves the analysis and accepts its proposed script correction. It does not edit any script by itself. The next **Regenerate with UAT feedback** for that test case (Automation Management › Review) passes the accepted fix to the script generator as `qa-accepted-script-fixes`, with the description, suggested code and the reviewer's comment. Only fixes accepted on the analysis of each test case's **latest** failure are used; a fix on an older failure was made for an earlier run and is skipped. The generator applies each fix, also to other tests that share the same failing step, unless the page evidence contradicts it. The new version is staged and validated, and still needs approval before promotion. Each applied fix is audited as `failure.fix_applied` with the id of the script version it went into, and the regeneration response lists them (`appliedFixes`). Bulk approval records "approved", not "fix accepted", so it never feeds a fix into regeneration.
- **Script fixes tab (Automation Management).** Every accepted fix is listed there as its own item and tracked until a rerun confirms it (`GET /api/automation/accepted-fixes?storyId=`). The left menu shows how many need a next step, and each accepted analysis in AI Analysis links to its row. Stages and the button each row shows:
  1. **Regenerate** (`waiting`): in no script yet → *Regenerate script #N*. All waiting fixes of that script go into one new version, which opens for review.
  2. **Review & promote** (`in_review`): in a new version that is not promoted → *Review & promote #N*.
  3. **Rerun the test** (`live`): in a promoted version, test not run since → *Rerun AQA-x* (requests and approves a Retest run after a confirmation; several rows can be selected).
  - **Verified**: passed in a run requested after the fix went live. **Still failing**: failed in such a run → open its newest analysis.
  - **Not needed** (`resolved`): never applied, but the test has passed since; regeneration leaves it out. **Superseded**: never applied, and the test failed again later; regeneration skips it.
  Only Passed/Failed results count; blocked or not-run results say nothing about a fix.

## Queue order

- **Pending** (default view): Critical, High, Medium, Low, then the oldest first within a priority.
- **Approved / Dismissed**: most recently reviewed (default) or analysis date.
- **All**: Pending first, in the order above, then the reviewed analyses.

**Priority** is derived when the queue is built, from:
- the severity of the AI's bug draft when there is one (1 Critical, 2 High, 3 Medium, 4 Low);
- otherwise the test case priority (1 → High, 2 → Medium, 3–4 → Low);
- otherwise Medium.

The card's tooltip shows which source was used.

## Filters (combinable, reset with *Reset filters*)

Status (Pending / Approved / Dismissed / All), date range (analysis date), user story, test case, test run ID, AI classification (category or QA class), priority, reviewed by, keyword search. The keyword search looks in the root cause, recommendation, evidence, test title, error, comment, reviewer and run ID; every word must match.

## Bulk actions

- **Select** individual cards (only Pending ones can be selected) or **Select all visible pending**, **Clear selection**.
- **Approve selected / Dismiss selected**: the selected records, each with the version the reviewer saw.
- **Approve all / Dismiss all (N)**: every **Pending** analysis in the current filtered scope. Approved and dismissed ones are never touched. If the number in scope is no longer N when you confirm, nothing changes and you are asked again.
- A confirmation dialog shows the action and the number of records, with an optional comment.
- The result lists how many were updated and every record that was not updated, with the reason (for example already reviewed by someone else). The list, counts and dashboard refresh, and the selection is cleared.
- **Duplicate protection**: each confirmation has a unique request key (`review_batches.request_key` is unique). A repeated or double-clicked submit returns the first outcome and applies nothing again.

## Audit

- `failure_analysis_reviews`: every status change. It records the analysis, the action (approve / dismiss / reopen), the decision, the previous and new status, the comment and the actor. It also records whether the change was **individual** or **bulk**, plus the bulk batch id.
- `failure_analyses`: `reviewed_by`, `reviewed_at`, `review_comment` and `review_version` describe the current state.
- `review_batches`: each bulk request, with its scope (ids or filters), requested count, updated ids and failures.
- `audit_logs`: `failure.approve|confirm_defect|accept_fix|dismiss|reopen` and `failure.bulk_approve|bulk_dismiss`.
- Each card has a **History** timeline.

Migration `0004_analysis_review` turned the earlier statuses into this model: `confirmed_defect` and `fix_accepted` became Approved, with the decision kept. It took the review time and comment of existing reviews from the audit log and wrote a `migrated` history entry for each.

## Dashboard

*AI failure analysis reviews*: Pending, Approved and Dismissed counts (actual review statuses), each linking to its view.

## Confirm defect & draft bug from a result

On a failed result (Execution Centre › record), **Confirm defect & draft bug** opens the bug prefilled from the run: the test case's preconditions and steps up to the failed step (marked `<-- fails here`), that step's expected result, the actual result from the AI analysis and the test error, a suggested severity, and the failure's screenshots and recordings as proof (the final attempt's are pre-selected; traces are opt-in). Everything is editable.

- **Save draft** stores the bug draft in the platform and marks the result's pending AI analysis "defect confirmed". Nothing is sent to Azure DevOps.
- **Approve & report to Azure DevOps** asks for confirmation, approves the content (recorded as the reviewer) and creates the Bug in Azure DevOps as a **child of the user story**, Tested By the Azure test case when there is one, with the selected evidence attached.
- One bug per failure: opening the button again edits the same draft; once reported, the button links to the Azure DevOps bug.
