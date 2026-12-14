# Master Template Candidate Architecture

## Objective

The Candidate provides one portable runtime facade over the Frozen AI Brand Ambassador System. It preserves the 8 Layers / 26 Modules, while presenting only identity, company readiness, current work, blockers and the next action to the Student in natural language.

## File Structure

```text
master-template-candidate/v1.0/
├── README.md
├── MASTER_TEMPLATE_ARCHITECTURE.md
├── template.manifest.json
├── internal/
│   ├── architecture/       8-Layer / 26-Module map and runtime sequence
│   ├── config/             empty defaults and optional Adapter catalog
│   ├── contracts/          Company Brain and Student configuration contracts
│   ├── evidence/           Candidate validation evidence and known limitations
│   ├── governance/         capability-claim boundaries
│   └── runtime/            assembly, startup/resume, presentation and guards
└── student-facing/
    ├── START_HERE.md
    ├── COMPANY_BRAIN_SETUP.md
    ├── FIRST_TASK.md
    ├── company-setup.template.json
    ├── adapter-preferences.template.json
    └── start.mjs
```

The existing `system/` directory remains the authoritative source for Baseline Core, Skills, Schemas, Rules, Interfaces and Adapters. Phase 10 imports and assembles those files but does not rewrite them.

## Runtime Assembly

1. Verify the Frozen SOP and governance baseline.
2. Validate the portable Student configuration and reject secret-shaped values or machine-specific paths.
3. Probe the configured Company Brain through a read-only, Namespace-scoped connection, then validate the Company, Brand, Audience, Product/Offer, Platform, Language, Brand Tone, CTA and Restrictions required by Runtime. An `APPROVED` snapshot alone is not Ready.
4. Restore the current Task session when one exists.
5. load the AI Brand Ambassador role and evaluate the Role Boundary.
6. Classify explicit task signals and execute the existing Phase 3 layered Marketing Handoff and traceability contract.
7. Ask only for Core or applicable Conditional input that is genuinely missing.
8. Resume from the saved checkpoint after Human supplementation.
9. Route eligible work through the internal workflow dispatcher to the existing Creative, Identity, Production, Editing, QA and Delivery services.
10. Execute Approval authority, Rights usage and Disclosure checks before each applicable component; keep Production, resource use and Release as separate gates.

## Company Configuration Strategy

The Candidate ships with an empty company setup. Company information is supplied after import through either an approved snapshot import or a read-only Company Brain connector. A connector that returns another Namespace, an unapproved snapshot, no matching version or an incomplete required Runtime context does not become Ready.

The Template has no Company Brain write method. Authorized Task Fact Overrides remain governed by the existing Baseline resolver and do not mutate Company Brain.

## Adapter Separation

Production and Editing registries accept replaceable interface implementations. Named tools appear only in the optional Adapter catalog or capability-evidence references; the runtime assembly does not import a Jimeng, Remotion or whisper-specific implementation.

- Jimeng: optional Guided Manual Production Adapter; Human performs login, Generate and actual credit consumption.
- Remotion + whisper.cpp: optional Editing Adapter environment with `LEVEL_3` only inside the Phase 8 verified evidence scope.
- Automated Production API: disabled.
- Third-party visual fidelity: tool/model dependent and not guaranteed by Core.

## Student-facing Flow

`Create New Project → Import Master Template → Connect / Import Company Brain → Initialization → Startup Check → Ready for First Task`

The Student-facing runtime exposes one natural-language `send` surface for Company Brain import, Initialization, Startup Check, first Task, Ask Human and Resume. Compatibility methods `startup`, `beginTask` and `resumeTask` remain available to the host, while the stage dispatcher stays internal. Students do not call connectors, interfaces, schemas or Runtime status codes directly.

The 10–15 minute setup goal remains a target until a later authorized Student Deployment Test uses a fresh project and real Student workflow.
