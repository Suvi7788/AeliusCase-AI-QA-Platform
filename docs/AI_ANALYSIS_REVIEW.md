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
