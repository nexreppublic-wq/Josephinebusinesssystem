# Optional Tools Registry

The AI Marketing Manager core workflow does not depend on any tool. Enable a tool only in a learner-company instance after its inputs, permissions, owner, and Approval boundary are confirmed.

## Campaign Content Pack Generator

- Purpose: produce and standardize a complete draft Marketing Content Pack.
- Trigger: Campaign Brief is complete and confirmed by the Marketing Manager.
- Input: learner-company Campaign Brief and approved brand, claim, CTA, channel, language, and asset rules.
- Output: draft Copywriting Pack, Poster Creative Brief, image prompt, short-video concept and script, video prompt, Self-Check, Pending Approval handoff.
- Boundary: no strategy choice, no business-fact completion, no approval, no publishing.

## Advertising Analyzer

- Status: optional capability contract; implementation is company-specific.
- Purpose: read and summarize real advertising data for Review Mode.
- Trigger: advertising evidence is relevant and the learner-company connection is configured.
- Input: provider response, exact data period, Campaign objective, action or result types, and confirmed business-result mapping when available.
- Output: source-labelled facts, diagnosis, hypotheses, and recommendations.
- Boundary: read-only; no Campaign, budget, audience, creative, bid, placement, schedule, or status change.

## Dashboard Interface

- Status: optional information surface, not a decision maker.
- Purpose: present Current Goal, Current Campaign, priorities, metrics, status, approvals, risks, and recommendations.
- Boundary: no invented data and no external action. Dashboard updates do not equal approval.

## Tool Invocation Rule

`Marketing Manager confirms logic and inputs → Tool produces, formats, validates, or reads → Marketing Manager reviews → Human Approval Gate → separately authorized execution`
