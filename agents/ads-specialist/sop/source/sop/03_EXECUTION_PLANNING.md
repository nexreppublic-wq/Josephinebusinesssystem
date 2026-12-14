# SOP 03 — Ads Execution Planning

## Purpose

Transform approved upstream decisions into a platform-neutral, reviewable Ads Execution Plan without changing marketing ownership.

## Trigger

SOP 02 returns `READY` or `READY_WITH_WARNINGS`, and all warnings permit planning.

## Required Inputs

- Campaign Intake Record and Preflight Readiness Report
- Approved Marketing Manager and Creative handoffs
- Budget, schedule, tracking, and platform context

## Input Validation

Confirm campaign identifiers agree, referenced versions are current, critical Gate A–E inputs are valid, and no unresolved conflict exists. Stop if readiness is not planning-eligible.

## Operating Steps

1. Copy Marketing Objective, Offer, Audience strategy, Business KPI, Core Message, and constraints as immutable plan context.
2. Evaluate platform feasibility within approved channel direction; escalate any new channel proposal.
3. Define universal Campaign, Ad Group / Ad Set, Ad, and asset relationships.
4. Recommend objective/conversion location that supports, but does not redefine, the approved outcome.
5. Translate the approved audience into platform-neutral implementation requirements.
6. Prepare placement, budget allocation within guardrails, schedule, and bidding/delivery recommendations.
7. Map only approved creative versions to ads and placements.
8. Define tracking events, sources, attribution context, and measurement limitations.
9. Define diagnostic metrics and thresholds; record the evidence source for every threshold.
10. Define experiment hypothesis, variable, control, diagnostic metric, Business KPI reference, guardrails, evaluation condition, and stop-recommendation condition.
11. Define a portable naming convention using placeholders.
12. Prepare rollback requirements and post-action verification criteria.
13. List required Approval Gates and unresolved non-critical warnings.
14. Version the plan and mark it `PLANNED — NOT APPROVED — NOT EXECUTED` until approval evidence exists.

## Decision Logic

- Upstream decision would change → create Strategic Escalation and stop the affected section.
- Budget guardrail would be exceeded → request a new Gate E decision.
- Approved asset is incompatible → request creative refresh; do not modify it.
- Tracking cannot support the Business KPI → disclose the gap and Ask Human.
- All sections complete → emit `PLAN_DRAFTED`.

## Output

An `ads-execution-plan` containing immutable business context, universal structure, audience translation, placements, budget, schedule, delivery, creative mapping, tracking, attribution, experiments, naming, diagnostic metrics, thresholds, rollback preparation, risks, and required gates.

## Status Changes

- Entry: `PREFLIGHT_READY`
- Completed draft: `PLAN_DRAFTED`
- After separate valid plan approval: `PLAN_APPROVED`
- New conflict: `CONFLICTED`
- Required approval expired: `APPROVAL_EXPIRED`

## Approval Dependencies

Planning uses approved Gate A–E inputs. Creating a draft requires no execution approval. The final plan/configuration requires applicable Human review before build.

## Ask Human Conditions

Ask when platform feasibility requires a channel change, audience translation is ambiguous, budget/schedule constraints conflict, tracking cannot measure the Business KPI, a threshold lacks a source, or creative/destination compatibility is unresolved.

## Conflict Handling

Stop the affected section, preserve values and sources, set `CONFLICTED` when material, and route to the owner. Do not optimize around an unresolved conflict.

## Failure Handling

- Unsupported requirement: record `NOT_SUPPORTED` and propose a Human-reviewed alternative.
- Calculation failure: do not emit allocation values.
- Invalid contract: return errors and keep the prior evidence-based state.

## Audit / Evidence Requirements

Record input versions, immutable decisions, calculations, assumptions, threshold sources, compatibility findings, plan version, and escalations.

## Handoff Destination

- Complete plan: Human plan review, then SOP 04
- Creative incompatibility: Brand Ambassador
- Strategic change: Marketing Manager
- Measurement gap: authorized tracking/marketing owner

## Prohibited Actions

- Redefining Marketing Objective, Offer, Audience strategy, Business KPI, or Core Message
- Inventing benchmarks, budget, creative, or tracking capability
- Using plan approval as launch approval
- Claiming created, published, live, or spent status

## Completion Criteria

Every required section is complete or escalated, values remain inside guardrails, business decisions remain unchanged, the plan is versioned, and its schema validates.
