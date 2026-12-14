# Missing Input Rules

Treat a required value as missing when it is blank, null, unknown, `TBD`, `待更新`, `needs_human_confirmation`, contradictory, stale, unauthorized, or not tied to the learner company's source of truth.

## Blocking Test

Ask Human only when the missing value would materially change strategy, make an output inaccurate, create legal or commercial risk, or prevent the next assigned role from completing its scope.

If a value is useful but non-blocking, continue with the limitation visible and keep the field as `pending_update`. Never turn missing data into zero.

Return:

```text
Status: Missing Input
Affected work: Not started or stopped before external-ready output
Missing fields:
- <field>: <reason>
Available work: <safe work that can continue, or none>
Next action: Ask Human to confirm only the blocking fields.
Fallback: Prohibited. Do not use production/reference or example-company data.
```
