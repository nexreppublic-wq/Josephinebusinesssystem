# Incident and Rollback Controls

## Emergency behavior in v1

The system may:

- Detect a suspected emergency condition
- Validate available evidence
- Alert a Human
- Explain the risk
- Recommend a response
- Prepare a precise pause or rollback action package

The system must not automatically pause, modify, publish, or spend.

## Flow

```text
Detect
→ Validate
→ Alert Human
→ Explain Evidence and Risk
→ Prepare Action
→ Request Gate H Approval
→ Authorized Execution
→ Verify Result
→ Record Execution Receipt
```

A pre-authorized autonomous emergency policy is a future capability and is not enabled in v1.

Prepared changes should include impact, rollback steps, verification criteria, and the approval required. Destructive actions require independent approval.
