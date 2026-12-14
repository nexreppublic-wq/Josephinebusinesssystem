# SOP 01 — Campaign Intake

## Purpose

Create a traceable Campaign Intake Record from authoritative upstream material without changing, inventing, or silently resolving it.

## Trigger

- A new campaign handoff is received.
- An existing intake is resubmitted with a new source version.
- A Human requests intake revalidation.

## Required Inputs

1. Company Brain context relevant to the campaign.
2. Marketing Manager handoff.
3. Brand Ambassador creative handoff.
4. Available platform/account context.

An absent required input is recorded; it is never invented.

## Input Validation

For every source, identify source type, owner, identifier, version, timestamp, approval status, approver, scope, expiry, readability, and completeness.

Classify every material statement as exactly one of:

- `FACT`
- `APPROVED_DECISION`
- `RECOMMENDATION`
- `MISSING_INPUT`
- `CONFLICT`

Do not promote a fact or recommendation to an approved decision.

## Operating Steps

1. Create or retain a stable `intakeId` and `campaignId`.
2. Register each supplied source before extracting campaign content.
3. Extract the approved Marketing Objective, Offer, Audience, Business KPI, Marketing Success Definition, outcome direction, channel, CTA, destination, dates, timezone, currency, and budget guardrail.
4. Extract creative identifiers, versions, formats, copy, hook, CTA, asset locations, rights, disclosure, production approval, release approval, and usage limitations.
5. Record platform/account context as supplied. If no verified connection exists, mark it `NOT_CONNECTED` or `UNKNOWN`.
6. Compare overlapping fields across authoritative sources.
7. Create separate entries for missing inputs and conflicts.
8. Record recommendations without treating them as instructions.
9. Determine initial readiness using the Decision Logic.
10. Emit the Campaign Intake Record and route it to Preflight Audit.

## Decision Logic

- Material authoritative conflict → `CONFLICTED`.
- Else, required source or field missing → `BLOCKED`.
- Else, applicable approval expired → `EXPIRED_APPROVAL`.
- Else → `PREFLIGHT_REQUIRED`.

Intake does not return final campaign readiness; SOP 02 owns that decision.

## Output

A `campaign-intake-record` contract containing the source register, classified information, approval references, missing inputs, conflicts, platform context, initial readiness, and evidence.

## Status Changes

- Entry or successful revalidation: `INTAKE_RECEIVED`
- Missing critical input: `PREFLIGHT_BLOCKED`
- Conflict: `CONFLICTED`
- Expired required approval: `APPROVAL_EXPIRED`

## Approval Dependencies

No approval is required to read and classify supplied inputs. Preserve all upstream approval data for later gate validation.

## Ask Human Conditions

Ask Human when a required source/owner is absent, approval status or scope is unknown, required platform context is missing, or a material field is ambiguous. Use `governance/ASK_HUMAN_RULES.md`.

## Conflict Handling

Record every conflicting value, source, owner, version, and affected stage. Do not select, merge, or prefer a value unless an authorized Human explicitly resolves the conflict.

## Failure Handling

- Unreadable source: record `SOURCE_UNREADABLE` and block affected fields.
- Invalid structure: record validation errors and request a corrected handoff.
- Duplicate source version: record a duplicate observation, not a second authority.
- Unexpected error: preserve processed evidence and return `FAILED` without claiming completion.

## Audit / Evidence Requirements

Retain source references, owners, versions, timestamps, classification decisions, validation results, missing fields, conflicts, and readiness rationale. Do not copy sensitive data beyond operational necessity.

## Handoff Destination

Primary: SOP 02 — Preflight Audit. Exceptions go to the responsible Human or upstream AI Employee.

## Prohibited Actions

- Inventing Company Brain information or approval data
- Silently resolving conflicts
- Rewriting the Offer, Audience, Business KPI, success definition, Core Message, or CTA
- Claiming a platform connection
- Creating or publishing a campaign

## Completion Criteria

The Campaign Intake Record passes schema validation, all supplied sources are registered, every material item is classified, missing/conflicting items are explicit, and initial readiness has evidence.
