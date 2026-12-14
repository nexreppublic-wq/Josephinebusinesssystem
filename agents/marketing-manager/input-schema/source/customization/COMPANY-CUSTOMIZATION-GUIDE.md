# Company Customization Guide

Populate variables only in a separate learner-company instance.

## Required Sources

- learner company's Company Brain;
- authorized human confirmation;
- approved brand, product, customer, campaign, and data records.

## Rules

- Do not copy values from the master, a production/reference implementation, examples, another learner, or another company.
- Keep unresolved values as `needs_human_confirmation`.
- Do not enable a Campaign Brief until all blocking values are confirmed.
- Store credentials only in an approved secret store or deployment environment, never in this file.
- Reconfirm time-sensitive values such as price, availability, schedule, location, budget, and offers before external use.
- Use `VARIABLES-CATALOG.md` to decide which variables are always required and which are task-dependent.
- Keep Dashboard, advertising data, and content production capabilities disabled unless the learner explicitly configures them.
