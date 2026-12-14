# Pre-Execution Check

## Status

No executor consumes this checklist in Phase 05. It specifies the mandatory future fail-closed decision.

## Checks

1. Connection is healthy and current.
2. Business/account and target account identity are verified.
3. Platform permission is sufficient for the exact action.
4. AI Employee permission enables the exact action.
5. Human Approval is valid.
6. Account, object, and action scopes match exactly.
7. Object/configuration version matches the approved version.
8. Budget impact and currency are within the approved limit.
9. Destination and tracking dependencies are valid.
10. Required policy, rights, and disclosure checks are resolved.
11. Duplicate-execution protection passes.
12. Rollback/recovery path exists where applicable.

## Decision logic

```text
IF every critical check = PASS
THEN ELIGIBLE_FOR_CONTROLLED_EXECUTION
ELSE DO_NOT_EXECUTE
```

No warning may override a failed critical check. Unknown is not PASS.

## Blocking result

Return:

- Check identifier
- Expected versus observed context
- Blocking reason
- Evidence reference and checked-at time
- Human owner
- Required remediation
- Recheck requirement
- Overall result `DO_NOT_EXECUTE`

## Duplicate protection

A future duplicate check must use an environment-bound, account-bound, action-bound, object-bound, configuration-version-bound request key. If an equivalent action is already completed or in uncertain processing state, block repeat execution until reconciled.

The structured result is `schemas/meta-pre-execution-check.schema.json`.
