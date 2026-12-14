# Meta Preflight Extension

## Purpose

Extend Universal Preflight with Meta-specific readiness evidence without changing the Universal readiness rules.

## Checks

| Check | PASS requirement in a future connected mode | Current `NOT_CONNECTED` result |
|---|---|---|
| Meta account context | Platform evidence identifies context | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Correct Ad Account | Human-approved target matches platform evidence | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Account currency | Platform evidence exists and matches approved currency | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Account timezone | Platform evidence exists and schedule is compatible | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Required permissions | Actual permission evidence supports intended operation | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Destination | Supplied destination is available and Meta-compatible | `UNVERIFIED_PLATFORM_DEPENDENCY` when platform verification is required |
| Tracking context | Required dataset/pixel/event exists and is accessible | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Creative format | Current placement requirements verify compatibility | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| CTA | Current platform capability supports approved CTA | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Objective mapping | Current capability supports the prepared mapping | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Audience translation | Current targeting/policy capability supports exact intent | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Budget structure | Account currency and selected budget level validate | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Schedule | Current account/platform rules validate it | `UNVERIFIED_PLATFORM_DEPENDENCY` |
| Rights/disclosure | Human evidence is present; adapter does not make a legal ruling | Use Universal evidence status; platform acceptance remains unverified |
| Special category | Applicability and restrictions verified by platform/Human evidence | `UNVERIFIED_PLATFORM_DEPENDENCY` when applicable |
| Capability version | Version/source/checked-at evidence is current | `UNVERIFIED_PLATFORM_DEPENDENCY` |

## Rules

- Never fabricate `PASS` from a conceptual mapping.
- `UNVERIFIED_PLATFORM_DEPENDENCY` is a Meta check result, not a sixth Universal readiness status.
- Meta check results feed the Universal Preflight decision, which still returns only the five approved statuses.
- Any dependency required for the next controlled action blocks that action until verified.
- Unknown account, currency, timezone, permission, tracking asset, or capability must produce an Ask Human / Platform Verification requirement.

The structured extension contract is `schemas/meta-preflight-extension.schema.json`.
