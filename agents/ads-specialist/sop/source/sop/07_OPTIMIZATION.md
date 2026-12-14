# SOP 07 — Optimization

## Purpose

Turn evidence-based diagnosis into a controlled action package, experiment recommendation, or mandatory strategic escalation.

## Trigger

SOP 06 produces a diagnosis with a recommended next action, or a Human requests an optimization review.

## Required Inputs

- Valid Performance / Diagnosis Report
- Current campaign configuration and state
- Approved Business KPI and guardrails
- Current permissions and approval records
- Available rollback and verification context

## Input Validation

Confirm recommendation evidence, data freshness, sample condition, campaign identity, current state, and configuration version. Reject a recommendation based only on fabricated, stale, or untraceable data.

## Operating Steps

1. Link the proposed response to specific facts, metrics, diagnosis, confidence, and missing evidence.
2. Classify it as `EXECUTION_OPTIMIZATION`, `EXPERIMENT_RECOMMENDATION`, or `STRATEGIC_ESCALATION`.
3. For execution optimization, prepare only approved-scope budget reallocation, pause/resume, placement, bid/delivery, schedule, or approved creative rotation.
4. For an experiment, define hypothesis, control, variable, Business KPI reference, diagnostic metric, guardrail, window, minimum evaluation condition, and stop-recommendation condition.
5. Escalate if the action would change Marketing Objective, Offer, Core Message, Channel Strategy, approved Audience strategy, Business KPI, or major budget strategy.
6. Define exact target, current value, proposed value, expected impact, risk, budget impact, rollback, and verification plan.
7. Prepare the Action / Optimization Package as `PREPARED`.
8. Request Gate H for the exact action.
9. Keep `APPROVED`, `AUTHORIZED`, `EXECUTED`, and `VERIFIED` separate.

## Decision Logic

- Strategic ownership affected → mandatory `STRATEGIC_ESCALATION`; no execution package for the prohibited change.
- Evidence insufficient → request more evidence or prepare a limited test; do not recommend irreversible action.
- Valid Gate H absent → package remains `PREPARED`.
- Gate H valid but executor absent → `AUTHORIZED_NOT_EXECUTED`; campaign remains unmodified.
- Emergency condition → detect, alert, recommend, and prepare pause only.

## Output

- Action / Optimization Package
- Experiment Recommendation
- Strategic Escalation Handoff
- Emergency Pause Request, when applicable

## Status Changes

- Recommendation prepared: `OPTIMIZATION_PROPOSED`
- Gate H valid: `OPTIMIZATION_APPROVED`
- Future execution evidence: `OPTIMIZATION_EXECUTED`
- Emergency recommendation only: `PAUSE_RECOMMENDED`
- Rollback advised: `ROLLBACK_REQUIRED`

## Approval Dependencies

All real changes require action-matched Gate H Human Approval. A previous launch approval does not authorize later optimization.

## Ask Human Conditions

Ask when impact or target is unclear, guardrails conflict, evidence is insufficient for the requested risk, Gate H scope is ambiguous, or strategic ownership would change.

## Conflict Handling

If diagnosis sources or guardrails conflict, stop preparation of the affected action and return `CONFLICTED` to the owner. Do not choose the most convenient metric or instruction.

## Failure Handling

- Cannot define rollback/verification for a material action: block the package.
- Gate H expires before execution: return to `OPTIMIZATION_PROPOSED` and request renewal.
- Future platform action fails: record actual failure evidence; do not claim optimization.

## Audit / Evidence Requirements

Retain diagnosis reference, classification, current/proposed values, target, evidence, risk, expected impact, approval, timestamps, execution evidence, verification, and rollback result.

## Handoff Destination

- Execution package: Gate H Human reviewer
- Experiment: Human reviewer and relevant operating owner
- Strategic escalation: Marketing Manager
- Creative refresh: Brand Ambassador
- Verified result: SOP 08

## Prohibited Actions

- Crossing Marketing Manager, Brand Ambassador, or Sales Consultant boundaries
- Executing without action-matched Human Approval
- Autonomous emergency pause in v1
- Modifying unapproved creative
- Claiming paused, optimized, or spent without verified evidence

## Completion Criteria

The recommendation is correctly classified, evidenced, scoped, approval-aware, reversible where applicable, and truthfully marked with its actual status.
