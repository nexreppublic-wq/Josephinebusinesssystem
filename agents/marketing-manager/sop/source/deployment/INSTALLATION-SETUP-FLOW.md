# Installation / Setup Flow

`Master Template → Learner Company Brain → Company Customization → Configure Optional Capabilities → Quick Test → Employee Ready`

## Step 1｜Create a Company Instance

- Copy this master into a separate learner-company workspace.
- Record the master version used.
- Keep the original master read-only.

## Step 2｜Connect the Learner Company Brain

- Identify the learner company's approved source of truth.
- Confirm access to company, offer, customer, brand, channel, claim, asset, goal, metric, and approval information.
- Do not copy any reference company data.

## Step 3｜Complete Minimum Variables

- Confirm company identity and Approval Owner.
- Confirm the current Marketing Goal.
- Confirm the relevant offer and target customer.
- Confirm CTA, channels, brand and claim rules, and asset permissions when the active task needs them.
- Leave non-blocking unavailable metrics as `pending_update`.

## Step 4｜Configure the Manager

- Install or expose the company-neutral skills in `.agents/skills/`.
- Confirm the Operating Manual, Missing Input rule, Self-Check, Approval Gate, and employee handoff boundaries.
- Do not enable external execution permissions.

## Step 5｜Configure Optional Capabilities

- Dashboard: configure only if wanted; initialize from the empty company-neutral schema.
- Advertising data: configure only if wanted; use the learner company's read-only credentials in an approved secret store.
- Content production: enable only when the learner needs standardized draft production.

## Step 6｜Run Quick Test

- Use one real, low-risk learner-company marketing goal.
- Confirm Company Brain First and Missing Input behavior.
- Confirm the 10-section Strategy & Action Plan output.
- Confirm one specialist handoff brief.
- Confirm Self-Check, Approval Gate, and Dashboard Update Check.
- Confirm no external action occurred.

## Step 7｜Employee Ready

Mark `EMPLOYEE READY` only when the owner confirms company facts, role boundaries, output quality, approval behavior, optional connection boundaries, and Quick Test results.
