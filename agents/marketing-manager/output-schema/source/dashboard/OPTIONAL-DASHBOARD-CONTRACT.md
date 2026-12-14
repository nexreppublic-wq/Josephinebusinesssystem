# Optional Dashboard Contract

## Core Independence

The AI Marketing Manager must remain fully usable when no Dashboard exists. In that case, deliver the standard written report and state `Dashboard: not_configured`.

## Required Sections When Enabled

1. Current Goal
2. Current Campaign
3. This Week Priorities
4. Key Metrics
5. Content / Campaign Status
6. Pending Approval
7. Issues / Risks
8. AI Recommendations

## Data Rules

- Read only learner-company sources.
- Store source, period, and last confirmed time for metrics.
- Use `pending_update` for unavailable values.
- Never use a sample number, default company value, or reference implementation.
- Never turn recommendations into executed actions.
- Never treat a Dashboard refresh as approval.

## Update Rule

After each task, classify the task as replacing, supporting, or unrelated to Current Goal. Update only affected fields and preserve unresolved approvals. If the Dashboard is disabled or nothing changed, explicitly report that outcome.
