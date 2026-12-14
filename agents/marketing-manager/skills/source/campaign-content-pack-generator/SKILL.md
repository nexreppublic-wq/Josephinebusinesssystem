---
name: campaign-content-pack-generator
description: Generate and standardize a complete Draft Marketing Content Pack from a Campaign Brief already confirmed from the learner company's own Company Brain. Use after the AI Marketing Manager has confirmed the current goal, campaign, target audience, content angle, core message, CTA, offer, claims, channels, language, and asset permissions. Stop with Missing Input when any required company fact is absent. Never use a production/reference company, example, prior deployment, or unrelated business as fallback data.
---

# Campaign Content Pack Generator

Produce and format only. Do not choose strategy or execute publishing.

## Workflow

1. Read `references/company-data-resolution.md` and resolve every company fact from the learner company's own Company Brain.
2. Read `references/campaign-brief-contract.md` and prepare the brief using `references/campaign-brief-template.json`.
3. Run `scripts/validate_campaign_brief.py <brief.json>`.
4. If a required field is absent, unresolved, contradictory, a placeholder, or drawn from reference implementation data, stop with Missing Input. Ask Human only for blocking fields.
5. Read `references/content-pack-template.md` and create every required section in order.
6. Keep Campaign Strategy, Target Audience, Content Angle, Core Message, CTA, price, offer, availability, claims, channels, language, and permissions exactly as confirmed.
7. Run the Self-Check in the template.
8. Run `scripts/validate_content_pack.py <pack.md>`.
9. End every new pack with the exact default status lines:

```text
Content Status: Draft Completed
Approval Status: Pending Approval
Publishing: Not authorized
```

10. Return control to the AI Marketing Manager for Dashboard Update Check.

## Boundaries

- Marketing Manager owns THINK, PLAN, REVIEW, REPORT, and Approval Flow.
- This skill owns PRODUCE, FORMAT, and STANDARDIZE only.
- Never choose or change strategy, audience, angle, message, CTA, price, discount, deadline, availability, claim, budget, or commercial promise.
- Never fabricate facts, testimonials, results, urgency, scarcity, social proof, or asset permissions.
- Never copy values from a production/reference implementation or another company.
- Never publish, schedule, send, upload, modify ads, adjust budgets, update the Dashboard, or mark an item Approved or Published.

## Missing Input Response

Return only:

```text
Status: Missing Input
Production: Not started
Missing fields:
- <field>: <why it blocks accurate production>
Next action: Ask Human to confirm only the listed fields from this company's source of truth.
Fallback: Prohibited. Do not use reference implementation or example-company data.
```

