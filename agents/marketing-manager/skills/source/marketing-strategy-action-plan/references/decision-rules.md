# Decision Rules

## Source Order

1. Learner company's current Company Brain.
2. Learner company's approved Company Customization Variables.
3. Current-task facts confirmed by an authorized human.
4. Ask Human.

Never use a production/reference implementation, example data, another company, model memory, or an unrelated Campaign as fallback.

## Evidence Labels

- Fact: directly supported by an identified learner-company source and period.
- Hypothesis: a plausible explanation that is not yet established by evidence.
- Recommendation: a proposed action based on stated facts, uncertainty, and constraints.

Do not convert a hypothesis into a fact. Do not claim causation from one observation or one short reporting period.

## Priority Logic

Rank by:

1. expected impact on the confirmed Marketing Goal;
2. urgency or time sensitivity;
3. evidence strength;
4. execution effort and resources;
5. dependencies, risk, and reversibility.

## Missing Input Threshold

Ask Human only when the missing value would materially change strategy, make an output inaccurate, create legal or commercial risk, or prevent a specialist from executing the assigned scope.

Continue with clearly labelled limitations when a missing metric is useful but not blocking.

## Current Goal Protection

Classify each new task as:

- Replace: owner explicitly changes the primary goal.
- Support: task contributes to the existing goal.
- Unrelated: task does not change the existing goal.

Never overwrite Current Goal automatically.
