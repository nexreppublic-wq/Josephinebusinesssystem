# Advertising Data Read-only Contract

This optional contract may be implemented for a learner company after human setup.

## Allowed

- Read connection health.
- Read advertising account identity, status, currency, timezone, and read permission.
- Read Campaign-level Spend, Impressions, Reach, Clicks, CTR, CPC, CPM, Results, and Cost per Result.
- Record exact data period and attribution context when available.

## Required Security

- Use the minimum read permission supported by the provider.
- Store credentials only in an approved secret store or deployment environment.
- Keep tokens, API keys, account IDs, app IDs, and private URLs out of this master.
- Stop and report when a token expires, permission fails, or data cannot be read.

## Prohibited

- Create, edit, pause, enable, delete, or duplicate campaigns, ad groups, creatives, or ads.
- Change budgets, bids, audiences, placements, schedules, or status.
- Infer unavailable data.
- Treat platform Results as the learner company's Leads, conversions, sales, or Revenue without a confirmed mapping.

## Company Variables

Provider, account, app, credential, currency, timezone, deployment, and ownership details must come from the learner company's approved customization. Ask Human when unavailable. Never use a reference implementation as fallback.

