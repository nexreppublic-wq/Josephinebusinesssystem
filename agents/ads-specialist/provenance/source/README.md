# AI Ads Specialist Master Template

Portable, student-owned Release Candidate for the third AI Employee in the AI Business System course.

This template implements the frozen **AI Ads Specialist Job Architecture v0.2**. It separates a platform-agnostic operating core from platform adapters, beginning with Meta Ads Adapter v1. Each student initializes and operates an independent deployment; no publisher-managed centralized service is required.

## Current phase

- Phase: `11 — Minimum V1 Assembly & Clean-Room Acceptance`
- Phase 02 foundation: `HUMAN REVIEW PASS`
- Phase 03 core SOP & schemas: `HUMAN REVIEW PASS`
- Phase 04 Meta Adapter specification: `HUMAN REVIEW PASS`
- Phase 05 connection and permission architecture: `HUMAN REVIEW PASS`
- Phase 06 Meta READ-only capability verification: `HUMAN REVIEW PASS`
- Phase 07 diagnosis and reporting: `FINAL HUMAN REVIEW PASS — FROZEN`
- Phase 08 controlled WRITE and Sandbox execution: `COMPLETE_WITH_DOCUMENTED_META_SANDBOX_LIMITATION`
- Phase 09 operational workflow: `ACCEPTED — HUMAN REVIEW PASS`
- Phase 10 release boundary and portability: `ACCEPTED — HUMAN REVIEW PASS`
- Phase 11 minimum V1 assembly: `ACCEPTED — HUMAN REVIEW PASS`
- Architecture: `v0.2 — FROZEN`
- Release Candidate: `ASSEMBLED AND ACCEPTED — MASTER TEMPLATE NOT YET FROZEN`
- Default permission: `READ + PREPARE`
- Production WRITE permission: `PROHIBITED`
- Activation and live delivery: `PROHIBITED`
- Real spending: `PROHIBITED`

## Capability truth

Implementation evidence and student deployment readiness are separate:

| Capability | Accepted implementation evidence | New student deployment default |
|---|---|---|
| Meta read connector | READ-only capability verified during development | `NOT_CONNECTED / UNVERIFIED_THIS_DEPLOYMENT` |
| Campaign Build Package | PAUSED Sandbox creation verified under separate Human Authorization | `PREPARE_ONLY` until the student's own environment is configured and approved |
| Ad Set Build Package | PAUSED Sandbox creation verified under separate Human Authorization | `PREPARE_ONLY` until the student's own environment is configured and approved |
| Creative Build Package | Offline-testable contract | `PREPARE_ONLY / RUNTIME_NOT_VERIFIED` |
| Ad Build Package | Offline-testable contract | `PREPARE_ONLY / RUNTIME_NOT_VERIFIED` |
| Production WRITE, activation, delivery, or spend | Not authorized | `PROHIBITED` |

Development acceptance tests, Sandbox execution evidence, issued authorizations, execution receipts, real platform identifiers, and controlled WRITE executors are not part of this student Release Candidate. Their absence does not transfer or imply runtime capability for a student's account.

## Repository map

| Area | Purpose |
|---|---|
| `core/` | Universal AI Ads Specialist operating model and platform-neutral rules |
| `sop/` | Foundation SOPs for the eight approved operating systems |
| `governance/` | Permission, approval, state, measurement, privacy, incident, and rollback controls |
| `schemas/` | Portable machine-readable operating and handoff contracts |
| `adapters/` | Platform-specific translation boundary |
| `adapters/meta/` | Meta Ads Adapter v1 specification, GET-only connector, student capability profile, and prepare-only contracts |
| `student/` | Simplified student-facing operating experience |
| `docs/` | Frozen architecture and accepted operational-workflow references |
| `deployment/` | Independent student-owned deployment configuration and readiness boundary |
| `release/` | Student-template source allowlist and read-only release validator; no archive output |

## Student offline start

```text
node ./student/start.mjs check
node ./student/start.mjs setup --workspace ./my-ads-workspace
node ./student/start.mjs run --workspace ./my-ads-workspace
```

The single student entrypoint creates an independent local workspace, checks the three starter inputs, prepares recommendations and Build Packages offline, and stops at Human review. It does not access credentials or Meta. Starter inputs are unapproved placeholders until the student replaces and explicitly approves them for their own company.

## Operating flow

```text
Approved Marketing Brief + Approved Creative
                    ↓
        Platform-Agnostic Core
                    ↓
         Human Approval Controls
                    ↓
      Platform Adapter (Meta v1 first)
```

The universal core owns readiness, planning, monitoring, diagnosis, recommendation, reporting, and handoff logic. A platform adapter may normalize verified platform evidence, but it may not change business decisions or bypass governance.

## Fixed operating rules

- Preserve the frozen architecture. Material changes require an Architecture Change Request.
- Keep business KPI ownership with the Marketing Manager or authorized Business Owner.
- Keep platform diagnostic metrics with the AI Ads Specialist.
- Keep permissions and approvals as separate controls.
- Never represent a prepared action as an executed action.
- Never add credentials, reusable real account data, client data, or machine-specific paths.
- Keep backend governance complexity out of the normal student workflow.

See [`docs/ARCHITECTURE_BASELINE.md`](docs/ARCHITECTURE_BASELINE.md) for the frozen decisions.
