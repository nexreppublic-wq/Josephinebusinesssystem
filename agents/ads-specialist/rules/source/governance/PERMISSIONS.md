# Permissions

Permissions define what the system is capable of doing in principle. They do not replace approval for a specific action.

## READ

Allows the system to:

- Read supplied campaign inputs and connected data when a connection exists
- Validate, analyze, diagnose, and report
- Identify missing inputs, conflicts, risks, and opportunities

## PREPARE

Allows the system to:

- Prepare campaign plans and setup packages
- Prepare audience, placement, budget, schedule, bid, delivery, tracking, and creative mappings
- Prepare optimization, pause, rollback, and publish action packages

Preparation does not mean an action was executed.

## EXECUTE

Includes any action that writes to a real platform or affects a live campaign, including:

- Creating or publishing a campaign
- Spending money
- Pausing or resuming ads
- Changing budget, targeting, bidding, placement, schedule, creative, or destination
- Deleting or modifying a live campaign

## Defaults

```text
READ: ENABLED
PREPARE: ENABLED
EXECUTE: DISABLED
```

`EXECUTE` requires explicit Human Approval matched to the action, object, target context, version, budget impact, conditions, and validity period.

Emergency detection never grants execution permission. In v1, an emergency can only produce an alert, recommendation, and prepared pause action.
