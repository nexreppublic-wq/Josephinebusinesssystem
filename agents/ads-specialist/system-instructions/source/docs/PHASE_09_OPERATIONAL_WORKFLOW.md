# Phase 09 Operational Workflow System

## Status

`ACCEPTED — HUMAN REVIEW PASS`

This additive implementation preserves AI Ads Specialist Job Architecture v0.2 and treats the Phase 08 closure evidence as immutable capability truth.

## End-to-end flow

```text
Approved Company Brain context + Approved Marketing Brief
→ Authority and conflict validation
→ Advertising objective and plan assessment
→ Creative requirements handoff
→ Approved Creative intake
→ Ads readiness
→ Universal Build Package manifest
→ Gate F setup review
→ Exact capability, environment, and authorization gate
→ Separate verified adapter execution control, if eligible
→ Exact read-back and receipt, inside the existing executor
→ Phase 07 diagnosis and reporting
→ Prepared employee handoffs and Gate I learning review
```

The workflow coordinator itself performs no platform request and no WRITE. It can only determine eligibility and route an already exact, separately authorized request to an injected verified adapter executor.

## Authority and role boundaries

- Company Brain supplies authoritative business facts. Workflow output never writes back automatically.
- The Marketing Manager or authorized Business Owner owns the Business KPI, success definition, Campaign direction, Offer, Audience Strategy, Channel Strategy, and Core Message.
- AI Ads Specialist owns platform planning, readiness, Build Package coordination, diagnostic metrics, diagnosis, recommendations, and prepared advertising actions.
- Brand Ambassador owns finished Creative. The Ads Specialist may prepare requirements and refresh requests only.
- Sales Consultant owns lead follow-up and conversion. The workflow only prepares a consented, approved reference handoff; it never performs follow-up.

## Approval and execution separation

Gate F approves an exact universal configuration manifest. It does not authorize execution. A later execution gate separately requires:

- an approved object configuration and exact version;
- an immutable Phase 08 capability marked runtime verified;
- the exact Sandbox/Test target with verified identity;
- a current, action-matched, single-use Human authorization;
- an unclaimed idempotency state;
- no activation, production target, or real-spend permission.

Passing the operational gate means only `ELIGIBLE_FOR_VERIFIED_ADAPTER_EXECUTION`. It does not mean executed. The adapter still owns its established exact safety, idempotency, POST, read-back, and receipt controls.

## Immutable Phase 08 capability boundary

| Object | Phase 09 handling |
|---|---|
| Campaign CREATE | May become adapter-eligible only for separately Human-authorized PAUSED Sandbox execution |
| Ad Set CREATE | May become adapter-eligible only for separately Human-authorized PAUSED Sandbox execution |
| Creative CREATE | `PREPARE_ONLY / RUNTIME_NOT_VERIFIED` |
| PAUSED Ad CREATE | `PREPARE_ONLY / RUNTIME_NOT_VERIFIED` |
| Production WRITE | Prohibited |
| Activation / live delivery | Prohibited |
| Real spend | Prohibited |

## Prepared employee handoffs

The handoff router prepares, but does not send:

- Marketing Manager reporting and strategic escalation context;
- Brand Ambassador Creative requirements and evidence-backed refresh requests;
- Sales Consultant context only when both approval and consent are confirmed;
- learning candidates for Gate I Human review.

No handoff mutates another system, performs Sales follow-up, produces finished Creative, or writes to Company Brain.

## Classroom experience

Students interact with plain questions: what is ready, what is missing, what needs approval, what can only be prepared, what happened, why it may have happened, and what to do next. Internal version hashes, idempotency mechanics, credential boundaries, and state-machine details remain inside the AI Employee.

## Offline-only implementation boundary

- No Meta origin, access-token environment variable, or HTTP method exists in the universal workflow coordinator.
- The Meta workflow bridge derives capability profiles from the frozen Phase 08 matrix and accepts only injected existing executors.
- Offline tests use synthetic inputs and injected fakes only.
- This phase adds no credential, Meta request, Build Package execution authorization, production action, activation, delivery, spend, retry, or cleanup.
