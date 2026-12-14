# Railway deployment candidate — classroom HOLD

This export includes an offline Railway candidate. Read the
[student setup guide](docs/deployment/RAILWAY-STUDENT-SETUP.md) and
[configuration blueprint](deploy/railway/template-manifest.json).
Cloud License V1 is implemented as an offline candidate; Linux/Railway execution is NOT VERIFIED.
Classroom deployment remains HOLD pending real UAT and separate release approval.
No template URL is published. Desktop helpers below cannot onboard a cloud license.

# Student AI Business System Master Template V1 — Next License Candidate (not Final)

This is one cross-platform candidate for Windows and macOS. Each extracted copy is an independent local company system. It contains reusable Dashboard, workflow, persistence, and four AI Employee packages, but no active Company Brain, customer, advertising account, credential, production dataset, or developer-machine path.

## First run truth

- Company Brain: `NOT_CONFIGURED`
- OpenAI / model provider: `NOT_CONNECTED`
- Meta: `NOT_CONNECTED`
- WhatsApp: `NOT_CONNECTED`
- CRM: `EMPTY`
- Company-specific workflow: `NOT_CONFIGURED`
- All four AI Employee packages are installed. They remain `OPENAI_NOT_CONNECTED` until the Student connects and tests their own OpenAI API key, then wait for a Human-approved ACTIVE Company Brain.
- The provenance-preserved Sales Consultant wrapper uses the frozen `ai-sales-consultant-master@0.3.4` dependency. Its workflow and production channel begin unconfigured; CRM is available as a valid empty workspace.

Windows beginners can run `SETUP-WINDOWS.cmd` and then `START-WINDOWS.cmd`. On macOS, open Terminal in this folder and run `bash SETUP-MAC.command`, then `bash START-MAC.command`. Both helpers call the same `SETUP.mjs` and `START.mjs`; there is only one product source. Open `http://127.0.0.1:3000`, then use Settings → Connections to securely save and test the Student's own OpenAI API key. The key remains server-side and is never returned in full.

Lesson 01: Activate License → Setup → Start → Connect AI → Import → Validate → Human Review → Activate Company Brain → Verify. Initial license activation requires internet and the email registered for your FULL-payment entitlement; ordinary business operation uses a locally verified signed license. It does not require your own Railway, DNS, domain or cloud deployment.

On first setup, your browser opens the activation form: registered email → Send OTP → email code → Activate this device → Continue Setup. Maximum two personal installations. To refresh a license, double-click ACTIVATE-WINDOWS.cmd or ACTIVATE-MAC.command. An administrator can release a lost device before you activate its replacement. Copying a ZIP or business database does not authorize another installation.

License infrastructure stores licensing identity, payment classification and device authorization only, never Company Brain, CRM, conversations or provider keys. The installation proof key stays in your OS user profile outside this folder; it is not the authority signing key. Do not share or include that profile in business backups. Human-confirmed policy is automatic renewal every 30 days plus seven days of grace for temporary verification failure, subject to entitlement expiry. No monthly course-provider subscription is required for legitimately licensed students. Known revocation or an expired signed grace blocks authorization but never deletes your business data. Offline revocation can be delayed up to the remaining 37-day signed window; source-code modification and full OS-profile theft remain documented limitations, not impossible DRM guarantees.

This post-RC6 candidate pins the production HTTPS Authority origin/issuer and the approved Ed25519 public verification key only. No Authority signing key, OTP pepper, mail credential or administrator credential is included. The distributor must complete the controlled Human activation UAT before classroom release; source and synthetic test results are not production activation evidence. Historical RC6 is unchanged.

Before setup, preserve the ZIP and verify its published SHA-256. The validator intentionally rejects installed dependencies and runtime storage, so validate an untouched extraction before running setup. Historical package provenance may appear in source tests; active production identity and business data must not.
