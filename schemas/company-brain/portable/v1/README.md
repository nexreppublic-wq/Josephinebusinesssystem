# Portable Company Brain Package V1

Contract status: `FROZEN`  
Contract version: `1.0.0`

This directory defines the portable, Human-confirmed package accepted by the Student Master boundary. It contains no company-specific business payload. A package is evidence for creating a draft; it never grants runtime readiness, provider connectivity, external-tool connectivity, or activation authority.

## Normative artifacts

- `portable-company-brain-package.schema.json`: language-neutral JSON Schema.
- `portable-company-brain-package.schema.ts`: executable Zod schema and duplicate-key checks.
- `canonical-json.ts`: RFC 8785 canonicalization and SHA-256 digest verification.
- `mapping-spec.v1.json`: complete 178-question mapping identity catalog.
- `role-projection-spec.v1.json`: deterministic four-employee allowlists and restricted boundaries.
- `sales-fact-mapping-spec.v1.json`: all 18 Sales Master fact mappings.
- `lifecycle-contract.v1.json`: identity, review, freshness, activation and idempotency rules.
- `contract-manifest.v1.json`: immutable SHA-256 provenance for the frozen artifacts.

## Frozen boundaries

1. `companyId` identifies the business. `packageId` identifies one immutable confirmed snapshot.
2. `contractVersion`, `producerSchemaVersion`, `brainRevision`, and Student `runtimeVersion` are separate concepts. A package cannot set `runtimeVersion`.
3. Integrity is SHA-256 over RFC 8785 canonical JSON after removing the complete top-level `integrity` object.
4. The only lifecycle is `PACKAGE → VALIDATE → DRAFT → HUMAN_REVIEW → ACTIVATE → VERSION_ARCHIVE → ROLE_PROJECTION`.
5. Activation is never automatic. Review evidence binds package ID, package digest, exact draft digest, reviewer, decision, and review time.
6. Mapping uses `moduleId + questionId`, never the displayed question text.
7. Conflicts are surfaced for Human Review and are never silently overwritten.
8. Role projection is deterministic. Vector search, embeddings and semantic RAG are outside V1.
9. Producer `enabledEmployees` and `employeeReadiness` never imply Student runtime `LIVE` or external connectivity.
10. Operating knowledge requires freshness review before activation.

## Runtime relationship

This contract does not create an importer or a second Company Brain runtime. The existing `company_brain_versions` store remains the sole Student Active Runtime authority. Import, review and activation implementations are intentionally outside this freeze.
