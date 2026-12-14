# Campaign State Model

## Main states

```text
INTAKE_RECEIVED
→ PREFLIGHT_BLOCKED / PREFLIGHT_READY
→ PLAN_DRAFTED
→ PLAN_APPROVED
→ BUILD_PREPARED
→ SETUP_APPROVED
→ LAUNCH_PENDING
→ LIVE_UNVERIFIED
→ LIVE_VERIFIED
→ MONITORING
→ OPTIMIZATION_PROPOSED
→ OPTIMIZATION_APPROVED
→ OPTIMIZATION_EXECUTED
→ COMPLETED
→ LEARNING_REVIEW
→ CLOSED
```

## Exception states

```text
CONFLICTED
APPROVAL_EXPIRED
TRACKING_DEGRADED
DELIVERY_DEGRADED
SPEND_ALERT
COMPLIANCE_HOLD
PAUSE_RECOMMENDED
FAILED
ROLLBACK_REQUIRED
```

## Evidence rule

Every transition requires evidence appropriate to the destination state. Examples:

- `PLAN_APPROVED` requires a valid approval of the current plan version.
- `LIVE_UNVERIFIED` requires a platform response indicating launch submission or activation.
- `LIVE_VERIFIED` requires post-launch verification from the platform.
- `OPTIMIZATION_EXECUTED` requires an execution receipt and result verification.
- `PAUSE_RECOMMENDED` requires an observed emergency condition; it does not mean the campaign is paused.

Intent, preparation, recommendation, approval, execution, and verified result must never be represented as the same state.
