# SOP 02 — Preflight Audit

## Purpose

Return one exact readiness status based on complete, approved, current, and non-conflicting campaign inputs.

## Trigger

- SOP 01 produces a Campaign Intake Record.
- A blocking input, conflict, or approval is updated.
- A Human requests revalidation before planning, build, or launch.

## Required Inputs

- Valid Campaign Intake Record
- Approval evidence available at audit time
- Current date/time for expiry evaluation

## Input Validation

Confirm the intake record has a campaign identifier, source evidence, initial readiness, missing-input list, and conflict list. Reject a record that cannot be traced to supplied sources.

## Operating Steps

1. Check approved Marketing Objective, Offer, and Audience.
2. Check approved Business KPI, Marketing Success Definition, and Campaign Business Outcome Direction.
3. Check approved CTA and destination readiness.
4. Check creative availability, version, production approval, and release approval.
5. Check rights, disclosure, and applicable compliance status.
6. Check budget guardrails, approval, and currency.
7. Check start/end dates and timezone.
8. Check tracking requirement and measurement readiness.
9. Check platform/account context without inferring a connection.
10. Check launch approval requirement and intended Gate G owner.
11. Check privacy, consent, and lead-data handling requirements where applicable.
12. Evaluate approval expiry and version alignment.
13. Return exactly one readiness status with findings and next actions.

## Decision Logic

Apply this precedence order:

1. `CONFLICTED` — at least one unresolved material conflict exists.
2. `EXPIRED_APPROVAL` — no conflict exists and a required approval expired or was invalidated by a version change.
3. `BLOCKED` — no higher condition exists and a critical input, approval, destination, asset, right, tracking requirement, or privacy requirement is absent/not approved.
4. `READY_WITH_WARNINGS` — all critical items are valid, but non-critical limitations remain and cannot affect safety, truth, business decisions, or a required gate.
5. `READY` — all applicable checks pass and no unresolved warning remains.

Return only `READY`, `READY_WITH_WARNINGS`, `BLOCKED`, `CONFLICTED`, or `EXPIRED_APPROVAL`.

## Output

A `preflight-readiness-report` containing checks, findings, blocking items, warnings, conflicts, Ask Human requests, decision evidence, and the single readiness status.

## Status Changes

- `READY` / `READY_WITH_WARNINGS` → `PREFLIGHT_READY`
- `BLOCKED` → `PREFLIGHT_BLOCKED`
- `CONFLICTED` → `CONFLICTED`
- `EXPIRED_APPROVAL` → `APPROVAL_EXPIRED`

## Approval Dependencies

Preflight grants no approval. It validates available Gate A–E prerequisites and records later Gate F–G requirements.

## Ask Human Conditions

Ask Human for any blocking input, unresolved conflict, expired approval, ambiguous rights/disclosure status, unknown destination, or unclear privacy requirement.

## Conflict Handling

List all source values and owners. Preserve `CONFLICTED` until an authorized source resolves it. Re-run Intake when source truth changes.

## Failure Handling

- Invalid intake contract: return validation failure, not a readiness status.
- Expiry cannot be evaluated: block approval-dependent progression.
- Tracking readiness unavailable: do not assume tracking works.

## Audit / Evidence Requirements

Record each check, result, source, applicable gate, evaluation time, severity, and final-status rationale.

## Handoff Destination

- Ready statuses: SOP 03 — Ads Execution Planning
- Other statuses: responsible Human/upstream owner, then Intake and Preflight revalidation

## Prohibited Actions

- Returning an unapproved status value
- Treating diagnostic metrics as the Business KPI
- Downgrading a critical issue to a warning
- Assuming rights, tracking, privacy, account, or destination readiness
- Proceeding past a blocked gate

## Completion Criteria

Every applicable check is evaluated, status follows precedence, all findings are evidenced, and the readiness report passes schema validation.
