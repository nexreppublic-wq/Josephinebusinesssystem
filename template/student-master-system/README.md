# Independent Student Master System — V1 Packaging Boundary

This directory defines the deterministic cross-platform Student Master V1 post-RC6 license-integration candidate. It is a Human-test candidate, not Final Freeze.

Each copy owns its Dashboard, database, Company Brain, configuration, credentials, API accounts, and eventual domain. No central tenant database, publisher billing, student admin, or shared Meta account is required.

## Clean local copy preparation

1. Run `npm run student:export -- --output <student-clean-export-directory>`. The exporter reads `packaging-boundary.v1.json`, applies its allowlist, exclusions, overrides, sanitization, leakage scan, and deterministic content manifest.
2. Run `npm run student:export:validate -- <student-clean-export-directory>` whenever the package is transferred.
3. Install pinned dependencies with Node 24 LTS and `npm ci`, or use the operating-system setup helper.
4. Start `npm run dashboard:dev`, or use the operating-system start helper. This creates a new independent PostgreSQL-compatible PGlite local database and applies migrations and the portable Agent Registry seed. Hosting/domain setup is Lesson 09 and is not required for Lesson 01.
5. In Dashboard → Settings → Connections, enter the deployment owner's OpenAI API key, save it to the server-side encrypted local vault, and explicitly run the one-call minimal connection test. The full credential is never returned to the browser. A manual `.env` credential is an optional server deployment override, not the Student Lesson 01 path.
6. Set names, logo/photos, language, ISO currency, and USD AI budget in Settings. No Core/Agent/Workflow/schema edit is needed.
7. Import an Official Portable Company Brain V1 package in the Dashboard, validate it, preview it, complete Human Review, explicitly activate it, and use Verify before running AI tasks. No active production or synthetic Brain is bundled.
8. Run `npm run check`; use isolated Development Test databases. Live API tests need the owner's credentials, explicit consent, and a bounded budget.

## Included boundaries

Core Dashboard and assets; Chinese/English i18n; migrations and empty portable seed; Runtime/Provider/Context Builder; four installed AI Employee packages; discussion and approval boundaries; CRM; Sales integration contracts; WhatsApp Production Channel Core; safe disconnected defaults; tests; environment examples; Windows/macOS helpers; student runbooks.

## Development cleanup

Settings → System displays Campaign inventory and related counts. Name suggestions are not authoritative classification. Human selects and confirms a category. Only `DEVELOPMENT_TEST` can be quarantined after fresh preview and separate confirmation. No permanent DELETE is implemented. Quarantine removes test workflows from business lists, preserving approval states, outputs, traces, and billed usage. Restore returns the same records without rerunning or approving. Brain, packages, configuration, registry, migrations, and Production/System-classified data are protected.

## Sales plug-in readiness

The frozen Sales v0.3.4 package, runtime rehydration, approval-gated Human Handoff, AI STOP, Human Takeover, Return-to-AI, Follow-up, CRM, Usage/Cost, individual Employee Chat, Sales Center, and WhatsApp Production Channel Core are bundled. Student first run has an empty CRM and no configured sales channel. Real WABA/coexistence and provider connectivity are not inferred.
