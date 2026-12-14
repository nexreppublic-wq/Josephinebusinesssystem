# Dashboard Empty State Rules

- Text or status without a confirmed company value: `pending_update`.
- Numeric metric without real data: `pending_update`, never zero unless zero is confirmed.
- Metric names, definitions, formulas, units, and primary outcomes come from the learner company's Company Brain or authorized measurement plan; the master does not preselect them.
- No current Campaign: `pending_update`, not a reference Campaign.
- No Pending Approval items: empty list.
- No integration: `not_configured`.
- Stale or failed data connection: keep last confirmed data only when its period and stale status are explicit; otherwise `pending_update`.
- The master Dashboard Schema contains no sample business values.
