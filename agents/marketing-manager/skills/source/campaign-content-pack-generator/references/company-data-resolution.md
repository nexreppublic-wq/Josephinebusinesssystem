# Company Data Resolution

Resolve every company-specific value in this order:

1. Learner company's current Company Brain.
2. Learner company's explicitly approved Company Customization Variables.
3. Learner company's current-task facts confirmed by an authorized human.
4. Ask Human.

Never resolve a missing value from:

- a production/reference implementation;
- example or test data;
- another company;
- previous campaign facts that were not confirmed for the current task;
- model memory or assumption.

Treat unresolved placeholders, blank strings, `null`, `TBD`, `待更新`, `unknown`, and `needs_human_confirmation` as Missing Input when the field is required.

