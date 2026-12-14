# Dashboard Update Check

After every marketing task:

0. If the optional Dashboard is not configured, state `Dashboard: not_configured` and continue the core workflow.
1. Decide whether the task replaces, supports, or is unrelated to Current Goal.
2. Never overwrite Current Goal automatically.
3. Update only affected fields when new company-confirmed information exists.
4. Preserve unaffected values.
5. Keep unavailable metrics as `pending_update`; never insert examples or estimates.
6. Keep unapproved items in Pending Approval.
7. Move an item to Approved only after explicit human approval.
8. Move an item to Published only after a confirmed publishing event.
9. Record source and data period for metrics.
10. If nothing changes, state `No Dashboard update required`.
