# SOP 05 — Launch and Approval

## Purpose

Determine execution eligibility, prepare an authorized execution package, and require real platform evidence before any executed or live status is claimed.

## Trigger

SOP 04 produces the final configuration snapshot for Gate F review, or a previously approved snapshot is submitted for launch eligibility review.

## Required Inputs

- Final Configuration Snapshot and version
- Current permission profile
- Gate A–F records
- Requested launch action and exact target context
- Gate G approval when requesting publish/activation
- Platform connection/executor status

## Input Validation

Validate every approval's status, scope, object, version, budget impact, conditions, effective time, expiry, and revocation. Confirm the requested action exactly matches the approval.

## Operating Steps

1. Freeze the final configuration snapshot and calculate/record its version identifier.
2. Validate Gates A–F against that snapshot.
3. Prepare the exact requested action for the applicable Human gate. Setup approval never authorizes execution.
4. Set eligibility to `AUTHORIZED` only if permission, approval, capability, target, version, and guardrails all match.
5. Check whether a real platform connector and executor exist.
6. If no executor exists, stop and return an Authorized Execution Package marked `NOT_EXECUTED`.
7. For a separately verified execution capability, capture sanitized platform evidence through its controlled executor.
8. Require exact read-back before claiming the requested state. Activation and live delivery remain prohibited in the current capability boundary.
9. Create an Execution Receipt only from platform response and verification evidence.

## Decision Logic

- Valid preparation, no Gate G → `LAUNCH_PENDING`.
- Gate G valid, executor unavailable → `AUTHORIZED_NOT_EXECUTED` output; campaign state remains `LAUNCH_PENDING`.
- Platform create request accepted but exact PAUSED state not verified → `EXECUTION_UNVERIFIED`.
- Platform read-back confirms the exact approved PAUSED state → `SUCCESS_VERIFIED`.
- Any approval mismatch/expiry → `APPROVAL_EXPIRED` or `BLOCKED`.

```text
AUTHORIZED ≠ EXECUTED
PREPARED ≠ PUBLISHED
PUBLISH REQUEST ≠ LIVE
```

## Output

- Final Configuration Snapshot
- Approval Validation Result
- Execution Eligibility Result
- Authorized Execution Package, when eligible
- Platform Response, only when real evidence exists
- Post-Launch Verification Result, only when performed
- Execution Receipt, only when evidence requirements are met

## Status Changes

Use the Decision Logic exactly. The current phase may route only the separately Human-authorized, verified PAUSED Sandbox Campaign and Ad Set create capabilities. It cannot activate, deliver, spend, or execute Creative/Ad creation.

## Approval Dependencies

Gate F approves setup. Gate G separately authorizes publish/activate. Neither permission nor Gate F substitutes for Gate G.

## Ask Human Conditions

Ask when an approval is absent/ambiguous, scope or version does not match, budget impact is unclear, target context is unverified, or launch conditions cannot be evaluated.

## Conflict Handling

Any conflict between snapshot, approval, and requested action blocks eligibility. Preserve all values and route to the relevant approver.

## Failure Handling

- No executor/connection: return prepared/authorized package without execution claim.
- Platform failure in a future phase: record `FAILED` with the real response.
- Verification unavailable: retain `LIVE_UNVERIFIED`; never infer `LIVE`.

## Audit / Evidence Requirements

Record snapshot version, validations, approval IDs, eligibility result, target, requested action, timestamps, raw platform response reference, verification evidence, and receipt.

## Handoff Destination

- Prepared or ineligible action: Human review; stop
- Verified PAUSED Sandbox create: retain the receipt; no launch claim
- Any future separately verified live launch: SOP 06 — Monitoring & Diagnosis
- Failure: Human/operator and incident process

## Prohibited Actions

- Treating authorization as execution
- Claiming created, published, live, spent, or converted without evidence
- Bypassing Gate G
- Simulating a platform response or execution receipt

## Completion Criteria

Eligibility is accurately determined, all evidence is retained, output state is truthful, and no unsupported platform state is claimed.
