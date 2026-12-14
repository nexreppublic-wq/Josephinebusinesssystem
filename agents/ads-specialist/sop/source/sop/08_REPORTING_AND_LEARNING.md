# SOP 08 — Reporting and Learning

## Purpose

Produce a truthful performance report, route role-specific handoffs, and prevent unreviewed learning from becoming Company Brain truth.

## Trigger

- A scheduled or requested reporting window closes.
- A material diagnosis, action, incident, or campaign completion requires handoff.
- A Learning Candidate is ready for Gate I review.

## Required Inputs

- Current campaign state and Business KPI status; include the approved definition and evidence only when supplied
- Performance / Diagnosis Report
- Action packages, approvals, execution receipts, and verification results where they exist
- Unresolved questions, risks, and measurement limitations

## Input Validation

Confirm data source, window, freshness, campaign identity, and status evidence. Verify every claimed action/result against an Execution Receipt. Treat absent evidence as absent execution.

## Operating Steps

1. State the reporting window, campaign status, Business KPI evaluation status, and any supplied approved business outcome data.
2. Present `ACTUAL_PLATFORM_DATA` separately from `CALCULATED_METRICS`.
3. Present diagnosis, confidence, alternatives, missing evidence, and risks.
4. Present recommended actions and their exact approval status.
5. Present executed actions only when an Execution Receipt exists.
6. Present execution results only when post-action verification exists.
7. List unresolved questions and next tests.
8. Create each Learning Candidate with evidence, scope, confidence, limitation, and proposed destination.
9. Route Learning Candidates to Gate I.
10. Only after Gate I acceptance, mark learning `ACCEPTED` and prepare it for long-term write-back; do not perform write-back unless separately authorized.
11. Produce role-specific handoffs without crossing role boundaries.

## Decision Logic

- No platform evidence → do not label data actual platform data.
- No Execution Receipt → executed action is `NONE_EVIDENCED`.
- Receipt exists but outcome unverified → result is `UNVERIFIED`.
- Gate I absent → Learning Candidate remains `PENDING_REVIEW`.
- Gate I rejected → mark `REJECTED`; do not write back.
- Gate I accepted → mark `ACCEPTED_FOR_PREPARATION`, not automatically written.

## Output

Report fields remain separate:

- Actual Platform Data
- Calculated Metrics
- Diagnosis
- Confidence
- Risks
- Recommended Action
- Approval Status
- Executed Action
- Execution Result
- Unresolved Questions
- Learning Candidate

Also emit applicable handoffs to Marketing Manager, Brand Ambassador, and Sales Consultant.

## Status Changes

- Active reporting: retain `MONITORING`
- Campaign operations complete: `COMPLETED`
- Candidate awaiting Gate I: `LEARNING_REVIEW`
- Accepted learning and all closeout complete: `CLOSED`

## Approval Dependencies

Truthful reporting itself is not blocked by approval. Gate I controls Learning Acceptance. Long-term write-back remains a separate prepared action.

## Ask Human Conditions

Ask when business outcome data ownership is unclear, execution evidence is missing/contradictory, a strategic conclusion requires review, or a Learning Candidate lacks a Gate I decision.

## Conflict Handling

Report conflicting sources separately, downgrade confidence, and request resolution. Do not average or merge incompatible values.

## Failure Handling

- Incomplete data: publish a limited report with explicit limitations if facts remain reliable.
- Invalid receipt: omit the execution claim and flag it.
- Handoff validation failure: retain the report and request corrected destination fields.

## Audit / Evidence Requirements

Retain data references, formulas, diagnosis source, approvals, receipt references, verification, unresolved questions, candidate version, Gate I result, and handoff recipients.

## Handoff Destination

- Marketing Manager: status, KPI context, performance, diagnosis, risk, recommendation, learning, escalation
- Brand Ambassador: creative problem, supporting data, suspected reason, refresh requirement, format, direction, deadline, priority
- Sales Consultant: approved campaign/lead context only; no sales scripts or qualification

## Prohibited Actions

- Fabricating actual data, executed actions, or results
- Turning a Learning Candidate into truth without Gate I
- Replacing Business KPI with proxy metrics
- Producing final creative or sales follow-up
- Claiming created, published, live, paused, optimized, spent, or converted without evidence

## Completion Criteria

The report validates, evidence classes remain separate, action/result claims are receipt-backed, all handoffs respect boundaries, and Learning Candidates reflect the actual Gate I status.
