# Meta Permission Matrix

## Default

```text
AI_PERMISSION = READ + PREPARE
EXECUTE = DISABLED
```

Platform Permission, AI Employee Permission, Human Approval, and Action Scope are evaluated separately.

| Action | Platform Permission | Default AI Permission | Human Approval | Action Scope | Notes |
|---|---|---|---|---|---|
| Read account | Required read access | READ | Connection consent/setup approval | Exact deployment/account context | Return only authorized context |
| Read campaign | Required read access | READ | No action approval; authorized data scope required | Account + Campaign | No writes |
| Read insights | Required insights access | READ | No action approval; authorized data scope required | Account/object + window + metrics | Preserve attribution/freshness |
| Create draft | Required write capability | PREPARE only | Separate execution authorization | Account + object type + version | Future execution action |
| Create campaign | Required write capability | PREPARE only | Gate F/G-compatible exact approval | Account + configuration version | Cannot activate by implication |
| Create Ad Set | Required write capability | PREPARE only | Exact approval | Account + Campaign + Ad Set version | Parent must match |
| Create Ad | Required write capability | PREPARE only | Exact approval | Account + Ad Set + Ad version | Approved creative only |
| Publish / Activate | Required write capability | PREPARE only | Gate G | Account + exact objects + version + budget | Publish request is not live evidence |
| Pause | Required write capability | PREPARE only | Gate H | Account + exact object | Emergency pause is not autonomous |
| Resume | Required write capability | PREPARE only | Gate H | Account + exact object | Revalidate budget/dates |
| Change budget | Required write capability | PREPARE only | Gate H + Budget Owner | Account + object + amount + currency + maximum impact | Cannot exceed approved variance |
| Change schedule | Required write capability | PREPARE only | Gate H | Account + object + current/new schedule + timezone | No timezone inference |
| Change targeting | Required write capability | PREPARE only | Gate H; Gate B if strategy changes | Account + Ad Set + approved audience translation | No silent broadening/narrowing |
| Rotate approved creative | Required write capability | PREPARE only | Gate C + Gate H | Account + Ad + approved Creative version | No creative rewrite |
| Change destination | Required write capability | PREPARE only | Gate B/C/F/H as applicable | Account + Ad + approved destination/version | Tracking/policy revalidation required |
| Delete / destructive | Required destructive write capability | PREPARE only | Separate destructive-action approval | Account + exact objects + recovery impact | Normal optimization approval is insufficient |

## Authorization rule

A future action is eligible only when:

```text
Platform Permission = SUFFICIENT
AND AI Permission = ENABLED_FOR_EXACT_ACTION
AND Human Approval = VALID
AND Action Scope = EXACT_MATCH
```

Connection state `CONNECTED_EXECUTE_CAPABLE` indicates platform capability only. It does not change the default AI permission or create Human Approval.
