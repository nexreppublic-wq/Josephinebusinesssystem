# SOP 04 — Campaign Build

## Purpose

Convert the current approved Ads Execution Plan into a reviewable build package while preserving preparation versus execution.

## Trigger

A current Ads Execution Plan is approved for build preparation.

## Required Inputs

- Versioned Ads Execution Plan
- Applicable approvals and current permission profile
- Selected build mode
- Platform context, if available

## Input Validation

Confirm plan completeness, version alignment, applicable gates, budget guardrails, creative approvals, and destination/tracking requirements.

## Operating Steps

1. Select the mode explicitly; default to `PLATFORM_AGNOSTIC`.
2. Validate plan version and approvals.
3. Transform the plan into ordered Campaign, Ad Group / Ad Set, Ad, asset, destination, tracking, budget, schedule, placement, and delivery entries.
4. Mark platform identifiers as placeholders unless backed by verified evidence.
5. If an adapter is selected, request validation and conceptual mapping only.
6. Record unsupported mappings, warnings, and required Human decisions.
7. Generate a final configuration preview.
8. Mark it `BUILD_PREPARED — NOT EXECUTED`.
9. Route the exact configuration version to Gate F.

## Decision Logic

### Mode A — `PLATFORM_AGNOSTIC`

Available now. Produces a Platform-Ready Build Package without claiming platform objects exist.

### Mode B — `PLATFORM_CONNECTED`

Available only through a verified adapter capability. It requires verified account identity, valid permission, valid action-matched approval, exact scope, current approved version, and an implemented connector/executor. Current verified WRITE capability is limited to separately Human-authorized PAUSED Sandbox Campaign and Ad Set creation. Creative and Ad remain prepare-only; production WRITE, activation, live delivery, and real spend remain prohibited.

- Mode B prerequisites not verified → fall back to Mode A or `BLOCKED`; never simulate connection.
- Approval version differs → `APPROVAL_EXPIRED` or reapproval.
- Mapping changes an upstream decision → stop and escalate.
- Configuration complete → `BUILD_PREPARED`.

## Output

A Platform-Ready Build Package containing mode, version, ordered objects, placeholders, adapter findings, warnings, approval requirements, and non-execution status.

## Status Changes

- Entry: `PLAN_APPROVED`
- Preparation: `BUILD_PREPARED`
- After Gate F: `SETUP_APPROVED`
- Invalid approval: `APPROVAL_EXPIRED`
- Mapping conflict: `CONFLICTED`

## Approval Dependencies

Build preparation requires an approved plan. Gate F approves the exact configuration snapshot; it does not authorize publishing.

## Ask Human Conditions

Ask when mode is unclear, target context is required but missing, mapping is unsupported/ambiguous, a guardrail would be exceeded, an asset/destination is unapproved, or versions differ.

## Conflict Handling

Preserve plan intent and platform limitation separately. Do not silently substitute a supported value that changes intent.

## Failure Handling

- Adapter unavailable: produce Mode A package if safe.
- Mapping validation fails: return findings and keep `PLAN_APPROVED`.
- Unexpected error: preserve the plan and do not emit `BUILD_PREPARED`.

## Audit / Evidence Requirements

Record mode, plan version, approvals checked, transformations, adapter findings, placeholders, warnings, and final configuration version.

## Handoff Destination

Gate F Human reviewer, then SOP 05 — Launch & Approval.

## Prohibited Actions

- Claiming an object was created without a verified execution receipt and read-back
- Requesting/storing credentials or calling a platform API
- Using real account IDs in reusable content
- Publishing, spending, or modifying live objects

## Completion Criteria

The package is consistent, linked to the approved plan, reviewable, and unmistakably marked as prepared rather than executed.
