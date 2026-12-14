# No Company Data Check

Before release:

- Run `check_company_neutral.py` against the master root.
- Run `run_acceptance_tests.py`.
- Confirm no Company Brain content, product, offer, price, schedule, customer, Campaign, contact, account, credential, registration, revenue, or real marketing data exists.
- Confirm no production project ID, URL, account ID, Token, API Key, or `.env` exists.
- Confirm Missing Input stops production.
- Confirm `reference_fallback_used: true` fails validation.
- Confirm all new packs default to Pending Approval and Not authorized.
- Confirm the production/reference implementation remains outside the master and unchanged.

