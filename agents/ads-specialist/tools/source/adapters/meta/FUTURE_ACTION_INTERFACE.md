# Future Meta Action Interface

## Current status

```text
META_READ_CAPABILITY = HUMAN_VERIFIED
LIVE_WRITE_TRANSPORT = NOT_IMPLEMENTED
PRODUCTION_EXECUTION = DISABLED
PHASE_08_SANDBOX_HARNESS = MOCK_ONLY
```

READ capability exists through the separate GET-only connector. Phase 08 adds a controlled Sandbox WRITE boundary and injected mock transport for offline verification; it is not a callable Meta WRITE integration.

## READ — future connected capability

- Read Account Context
- Read Campaign
- Read Ad Set
- Read Ad
- Read Insights
- Read Delivery / Status
- Read available platform metadata and capability evidence

Each read must return source, checked-at time, platform/API version when known, object scope, raw evidence reference, unavailable fields, and normalization warnings.

## PREPARE — specification capability

- Prepare Campaign Create
- Prepare Ad Set Create
- Prepare Ad Create
- Prepare Creative Mapping
- Prepare Update
- Prepare Pause / Resume
- Prepare Budget Change
- Prepare Optimization Action

Preparation outputs a reviewable Action Package. It cannot return platform object IDs or executed states without real evidence.

## CONTROLLED EXECUTE — offline architecture only

- Create a Sandbox Campaign in PAUSED/non-delivering state
- Create a Sandbox Ad Set in PAUSED/non-delivering state after Campaign PASS
- Create a Sandbox Ad in PAUSED/non-delivering state after Ad Set PASS
- Read back and verify each created object
- Produce a credential-free execution receipt

The architecture and mock harness implement these controls without a Meta transport. Publish/activate, production create, pause/resume, update, budget or targeting change, optimization, delete, and real spend are denied.

## Future execution preconditions

Every future controlled Sandbox request must validate immediately before execution:

1. EXECUTE permission is enabled for the operation.
2. Explicit Human Approval exists.
3. Approval action exactly matches the requested action.
4. Object and Ad Account scopes match.
5. Budget impact is known and within the approved amount/currency.
6. Configuration version matches the approved version.
7. Approval is effective, unexpired, and unrevoked.
8. Duplicate-execution protection finds no completed equivalent request.
9. Current platform capability is verified.
10. Required rollback and post-execution verification are prepared.

## Future result requirements

An execution attempt must produce:

- Unmodified platform response reference
- Request and response timestamps
- Actual action and target
- Approval and version references
- Execution status
- Actual budget impact where applicable
- Execution Receipt
- Post-execution verification status/evidence
- Errors and partial-result detail

`AUTHORIZED_NOT_EXECUTED` is the maximum state outside the injected offline harness. No Phase 08 result is evidence of a real Meta object.

The structured future request contract is `schemas/meta-action-request.schema.json`.
