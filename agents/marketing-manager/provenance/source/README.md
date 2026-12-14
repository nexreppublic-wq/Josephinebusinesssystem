# AI Marketing Manager Master Template v1.0

## Version

- Version: AI Marketing Manager Master Template v1.0
- Status: STABLE MASTER
- Date: 2026-08-13
- Framework consolidation: 2026-08-14
- Data State: COMPANY-NEUTRAL

This package contains only reusable AI Marketing Manager structure, governance, workflows, schemas, skills, optional tool contracts, safety rules, and deployment logic. It contains no company facts, credentials, Campaign results, contact details, or production data.

The AI Marketing Manager is the Marketing Commander for strategy, Campaign planning, priorities, KPI, specialist task allocation, analysis, and recommendations. This package includes handoff interfaces for AI Brand Ambassador, AI Ads Specialist, and AI Sales Consultant, but does not install their complete systems.

## Data Resolution Rule

Resolve every company-specific value in this order:

`Learner Company Brain → Approved Company Customization Variables → Current human-confirmed task facts → Ask Human`

Reference implementations, example companies, model memory, and unrelated campaigns are prohibited fallback sources.

## Package Map

- `core/`: role, SOP, Company Brain reading, Self-Check, Approval Gate, and safety rules.
- `customization/`: company-specific variable schema and Missing Input rules.
- `campaign/`: generic Campaign Brief schema and empty template.
- `templates/`: empty Strategy Plan, Content Direction, KPI, and employee handoff templates.
- `.agents/skills/`: deployable company-neutral Strategy and Content Pack skills.
- `tools/`: Tool ownership and execution boundaries.
- `dashboard/`: company-neutral Dashboard Schema, empty state, and update logic.
- `integrations/`: optional read-only marketing data contract.
- `deployment/`: minimum deployment and Quick Test sequence.
- `validation/`: company-data leakage guard, acceptance fixtures, and Cross-Industry Audit.

See `MASTER-TEMPLATE-ARCHITECTURE.md` for the full component map.

## Protection

Do not edit this v1.0 package in place after release. Create v1.1, v1.2, or v2.0 for changes. Company deployment data belongs in a separate learner-company instance, never in this master directory.
