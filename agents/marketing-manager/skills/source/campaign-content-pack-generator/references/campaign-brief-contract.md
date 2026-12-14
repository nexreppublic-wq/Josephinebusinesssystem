# Confirmed Campaign Brief Contract

Required source checks:

- `company_brain`: checked for the learner company.
- `operating_sop`: checked.
- `current_campaign`: checked for the learner company.
- `company_identity`: the non-empty learner-company identifier.
- `reference_fallback_used`: must be `false`.

Required brief fields:

- Campaign name, type, goal, and relationship to Current Goal;
- target audience and customer journey stage;
- content angle, core message, CTA text, and CTA destination;
- product or service, price or explicit no-public-price instruction, availability or explicit no-limit instruction, and commercial terms or explicit not-applicable instruction;
- schedule or explicit not-applicable values;
- channels, formats, and language;
- explicit claims confirmation plus confirmed and prohibited claim lists, which may be empty only when that empty state is confirmed;
- asset authorization and brand guidelines;
- KPI status and at least one KPI definition for the Campaign;
- dependencies, Approval Owner, Draft status, and external execution set to Not authorized.

Every value must come from the learner company's approved sources. A syntactically complete brief still fails if it contains unresolved placeholders or reference-implementation data.
