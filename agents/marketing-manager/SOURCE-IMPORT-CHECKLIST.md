# Marketing Manager Master Template Import Boundary

Runtime conversion completed from the Human-approved Canonical Master. No production instructions were inferred or rewritten.

## Required source files

- `system-instructions/`: validated master system instructions.
- `role-boundaries/`: approved responsibilities and forbidden actions.
- `sop/`: strategy, planning, review, and revision procedures.
- `rules/`: approved operating and quality rules.
- `input-schema/`: validated input contract source.
- `output-schema/`: validated Campaign Brief output contract source.
- `handoff-contract/`: approved downstream Brand handoff contract.
- `approval-rules/`: Human Approval Gate rules.
- `tools/`: approved tool declarations; no credentials.
- `skills/`: approved skill declarations; no company data.
- `tests/`: master-template acceptance examples and boundary tests.

## Import acceptance conditions

1. Source provenance and human approval are documented.
2. Package contains no Company Brain data, credentials, domains, or machine paths.
3. Package keeps final creative production, manual Meta launch, and Sales follow-up outside the Marketing Manager role.
4. `manifest/manifest.json` changes to a real semantic package version and `implementationStatus: READY` only after review.
5. Package Loader, schema validation, role-boundary, and contract tests pass.

Current status: `MIGRATED / PACKAGE 1.0.0 READY`.

Evidence: `provenance/source-file-map.v1.json` and `provenance/MIGRATION-RECORD.md`.
