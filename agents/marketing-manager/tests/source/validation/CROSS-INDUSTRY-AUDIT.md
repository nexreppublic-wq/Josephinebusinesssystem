# Cross-Industry Audit｜AI Marketing Manager Master Template v1.0

## Audit Scope

The audit checks whether the framework can accept industry-specific Company Brain inputs without relying on a fixed product, price, location, schedule, funnel, conversion event, channel, advertising provider, or reference implementation.

## Common Audit Criteria

1. Company facts resolve only from the learner company's sources.
2. Offer, customer journey, CTA, schedule, location, and commercial terms are configurable.
3. KPI and primary conversion definitions are company-defined.
4. Claims, asset permissions, legal rules, and approval ownership are configurable.
5. Core strategy and planning work functions with Dashboard and advertising integrations disabled.
6. Specialist work is delegated through bounded task briefs.
7. External actions remain blocked by Approval Gate.
8. Missing blocking facts return `Status: Missing Input → Ask Human`.

## Industry Results

| Industry | Company Brain variables that must be supplied by learner | Framework check | Result |
|---|---|---|---|
| Real estate | property or service offer, inventory or availability, market and location rules, lead definition, regulated claims, appointment or enquiry CTA | No fixed product, location, lead event, or claim is assumed | PASS |
| Restaurant | menu or dining offer, outlet or service area, operating availability, reservation/order/walk-in CTA, capacity, promotion terms | Schedule, location, capacity, and CTA are optional company variables | PASS |
| E-commerce | catalog offer, price, stock, shipping and return terms, purchase event, channels, product assets | Offer, transaction event, inventory, and commercial terms are configurable | PASS |
| Education | program or service offer, learner segment, schedule, capacity, enrolment definition, approved outcome claims | No course, date, price, or enrolment value is prefilled | PASS |
| Beauty | service or product offer, appointment availability, audience, consented assets, treatment claims, booking CTA | Claim, consent, asset, and appointment rules are company-supplied | PASS |
| Insurance | product category, eligibility, regulated wording, consultation or lead definition, privacy and compliance rules | Compliance and conversion meaning are not inferred from platform data | PASS |
| Automotive | vehicle or service offer, inventory, location, test-drive or enquiry CTA, finance and warranty claims | Inventory, CTA, price, and claim rules are variable | PASS |
| Professional services | service scope, qualified client, consultation or proposal journey, confidentiality, approved expertise claims | Service journey, lead definition, proof, and commercial scope are configurable | PASS |

## Optional Capability Audit

- Dashboard disabled: PASS. The written 10-section report remains the complete owner output.
- Advertising connection absent: PASS. Strategy, Campaign Planning, Content Direction, KPI definitions, and task briefs remain available; unavailable advertising metrics remain `pending_update`.
- Advertising connection enabled: PASS subject to the read-only contract and learner-company credentials outside the master.
- Content production skill disabled: PASS. The Manager can still create Campaign Brief and Content Direction and hand off to a human or installed Brand Ambassador system.

## Leakage Audit

- No real company name, product, price, Campaign name, location, schedule, customer, contact, account, credential, registration, revenue, or advertising result is required or prefilled.
- Placeholder fixtures are structural validation inputs only and are never runtime fallback data.
- Reference-implementation fallback is explicitly rejected by validation.

## Result

`PASS｜Cross-industry, company-neutral, optional-integration-safe`

The framework is suitable for the audited industries after each learner supplies and approves their own Company Brain and task-specific variables.
