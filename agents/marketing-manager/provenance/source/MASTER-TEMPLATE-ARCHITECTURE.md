# AI Marketing Manager Master Template v1.0｜Architecture

## Purpose

Provide a company-neutral AI Marketing Manager framework that can be copied into a learner-company workspace and grounded only in that company's Company Brain.

The master contains operating logic, handoff contracts, templates, safety gates, optional capability contracts, and deployment checks. It contains no company facts, credentials, production identifiers, campaign results, or example business values.

## Runtime Model

`Owner Goal → Company Brain First → Missing Input Check → Situation Analysis → Strategy → Priority Actions → Campaign Planning → Employee Task Briefs → Self-Check → Approval Gate → Dashboard Update Check`

The core workflow remains usable when no advertising integration, API, tool, or Dashboard is configured.

## Component Architecture

| Category | Location | Purpose |
|---|---|---|
| Core Files | `core/` | Role, operating standard, decision logic, collaboration boundaries, Self-Check, Approval Gate, and security rules. |
| Skills | `.agents/skills/` | Reusable, company-neutral execution instructions. Skills never supply company facts. |
| Tools | `tools/` and `integrations/` | Optional production or data-reading capabilities with explicit input, permission, and action boundaries. |
| Templates | `campaign/` and `templates/` | Empty structures for strategy plans, Campaign Briefs, Content Direction, KPI plans, and employee handoffs. |
| Dashboard | `dashboard/` | Optional schema, empty-state rules, and post-task update check. No UI or business data is included. |
| Setup / Onboarding | `deployment/` | Copy, configure, test, and Employee Ready flow. |
| Company Variables | `customization/` | The only approved structure for learner-company facts outside the Company's own Brain. |
| Validation | `validation/` | Company-data leakage scan, boundary tests, and cross-industry audit. |

## Four-Employee Collaboration Boundary

- AI Marketing Manager: Marketing Commander. Owns strategy, planning, Campaign direction, priorities, KPI, task allocation, analysis, and optimization recommendations.
- AI Brand Ambassador: receives an approved content direction or production brief; owns brand expression and final content production within its own separately installed system.
- AI Ads Specialist: receives an approved advertising brief; owns advertising setup and optimization within its own separately installed system and human permissions.
- AI Sales Consultant: receives an approved sales handoff brief; owns enquiry handling, follow-up, and sales-process execution within its own separately installed system.

This package defines only the handoff interfaces for the other three roles. It does not install their complete systems.

## Data Boundary

Resolve every company-specific value in this order:

`Learner Company Brain → Approved Company Customization Variables → Current authorized human confirmation → Ask Human`

Reference implementations, examples, prior deployments, model memory, and unrelated campaigns are prohibited as fallback sources.

## Optional Capability Boundary

- Dashboard: optional. When disabled, report in the standard written output and record that no Dashboard update was performed.
- Advertising data: optional and read-only. When unavailable, continue strategy work from confirmed company inputs and mark unavailable advertising fields as `pending_update`.
- Content production skill: optional. It may run only after the Marketing Manager confirms a complete Campaign Brief.
- APIs and secrets: never required for the core workflow and never stored in the master.

## External Action Boundary

The master can recommend external actions but cannot execute them. Publishing, sending, advertising changes, budget changes, Campaign status changes, pricing, offers, and commercial commitments require explicit human approval and an independently authorized execution mechanism.
