# Railway Cloud License V1 — offline implementation candidate

This candidate implements the approved architecture. It has not been deployed, activated with a real entitlement, published or frozen. Linux container execution, Railway TLS/proxy behavior, mounted-Volume permissions and classroom Authority capacity require real UAT.

## Ownership and approval

Every student owns the project, environment, service, Volume, business database, Company Brain, provider credentials and billing. The existing License Authority verifies entitlements; it does not operate student infrastructure. No Authority backend, signing key, OTP pepper, mail credential or administrative login ships in the student export.

The student's Owner login protects their workspace. The Authority administrator separately approves FULL payment and ACTIVE entitlement. Email OTP proves access to the registered email; it cannot bypass administrative approval.

## Identity and persistence

The runtime creates /data/license/cloud-installation.json once, with a random Ed25519 installation key and an immutable binding to Railway project/environment/service IDs. A versioned SHA-256 derivation over those IDs and the installation public-key fingerprint produces UUIDv8. Deployment/replica IDs, hostname and domain do not participate. A rebuild or restart with the same identity and Volume reuses the same device slot.

The profile directory must be owner-only (0700) and private files must be 0600 on Linux. The private key uses owner-only filesystem protection, not Windows DPAPI or hardware protection. A cloud profile is separate from desktop installation.json; desktop profiles are refused. Missing key plus retained state requires recovery and is never silently replaced.

license.json atomically stores the signed token, blocked state and matching versioned cloud binding. The existing Authority payloads and signed claim set stay unchanged. A copied profile or edited plain binding fails when its UUID does not match the actual Railway IDs and public key.

This protects the approved runtime against ordinary copying. A privileged operator can copy keys, spoof environment variables or alter source. This limitation was explicitly accepted; the candidate does not claim platform attestation or tamper-proof DRM.

## Restricted HTTPS onboarding

The guarded entrypoint checks Linux, a physical mounted Volume, configuration, the clean-export marker and pinned public trust policy. Before authorization it opens only health, Owner login and cloud licensing routes. It does not initialize the business database or start employees/workers.

The public origin must be the exact configured HTTPS origin. Railway terminates public TLS; the Node listener uses internal HTTP. The gateway checks Host and exact Origin on every mutation, rejects absent/null/cross origins, and uses session CSRF tokens for login, logout and license operations. Cookies are Secure, HttpOnly, SameSite=Strict and host-only. Request sizes, session registries and request rates are bounded. No CORS permission is granted.

The browser explicitly requests an OTP. The gateway stores the challenge only in its authenticated Owner session. Activation accepts only the entered code; the browser cannot provide an installation identity, public key or challenge ID. Installation proof and Authority responses stay server-side. OTPs are transient; they are never placed in URLs, browser storage, logs or evidence. There is no automatic OTP resend or activation retry.

## License and execution policy

Cloud and desktop are separate installations. The existing two-ACTIVE-device limit has no reserved device types; the usual classroom allocation is one desktop plus one cloud. Device release remains the existing Authority-admin action with an audit reason. A RELEASED identity cannot be reused; replacement requires a new identity. The reviewed Authority enforces OTP cooldown, not a separate device-release cooldown.

Running START again on the same Windows/Mac installation reuses its valid persistent identity and license; it does not repeat activation. Restarting or rebuilding the same Railway project with unchanged environment/service binding and Volume reuses its cloud slot. Phones and other computers that only open that cloud Dashboard in a browser do not create installations or consume slots. An independently installed desktop system or a separate cloud deployment does consume a slot. A three-slot or two-desktop-plus-one-cloud policy is not implemented.

Cloud startup requires one successful online verification of an existing token, or successful activation. Scheduled verification occurs every 45 minutes. A monotonic clock limits business operation to less than 60 minutes after the last successful verification. Temporary transport/429/5xx failure never moves that deadline. A definitive rejection blocks immediately and persists a local block. Restart cannot reset freshness: it requires another online verification.

The business gateway, worker cycles, queued result delivery, OpenAI employee dispatch and provider connection tests enforce authorization. A separate execution pause prevents subsequent calls during shutdown, even if a human obtains a fresh token while the old runtime drains. Already-dispatched requests can have an uncertain outcome; existing reconciliation and Human Retry rules remain in force. They are not replayed automatically.

Desktop loopback activation, random desktop installation UUID, DPAPI behavior, 30-day renewal and seven-day signed outage grace remain unchanged.

## Health and failure states

GET /healthz returns a minimal JSON state:

- RESTRICTED_LICENSE_ONBOARDING: healthy activation screen; business operations unavailable.
- STARTING_LICENSED_BUSINESS: authorization succeeded; storage/runtime startup is in progress.
- LICENSED_BUSINESS_READY: authorized runtime with working database.
- FATAL_RUNTIME_OR_STORAGE: HTTP 503; controlled recovery required.

Health must not be interpreted as proof of an active license. Fatal startup configuration, missing mount, unsafe profile or invalid Volume ownership never produces healthy business readiness.

## Migration and rollback

No business-schema or Authority-schema migration is added. New Volume markers are version 2 and include environment identity. Version-1 markers and unbound/desktop license profiles are refused; there is no automatic adoption or private-profile conversion.

Stop the service and back up the complete private Volume before an upgrade. Preserve database, Brain/assets, usage outbox, provider vault key and cloud license identity together. Do not erase state to obtain another slot or copy credentials into Variables.

Only roll back to a release that honors this cloud identity, freshness and execution gating. The old f5b4268 candidate is a stopped recovery baseline, not an authorized operating rollback. Never use the legacy owner/source preview as a bypass.

## Integration impact

Shared changes are confined to the Student License client/declarations, production-server integration, Owner Strategy worker and common OpenAI dispatch/connection boundaries. Desktop defaults remain unchanged. Do not cherry-pick only the gateway: the client, runtime guards, environment-aware Volume marker and exporter exclusions must travel together.

The synthetic cloud tests reference the Authority implementation and are therefore excluded from the student export, alongside the existing Authority tests. The production Authority itself remains excluded. No B+C, Codex E, Final Master, RC6 or Frozen Contract is modified.

## Real UAT still required

Use explicitly approved disposable student-owned projects and a designated UAT entitlement. Verify Linux build/UID permissions, real Volume mount and identity reuse, Railway HTTPS/Host/Origin/cookies, health states, cold migration, restart/rebuild, two-device allocation, suspended/released/expired entitlement, outage/deadline, SIGTERM drain and full-volume recovery.

Measure the existing Authority's socket-IP rate limiting through its actual proxy path. Shared proxy/egress addresses can aggregate classroom traffic. Do not modify Authority production settings under this offline approval.

No final Template URL exists. Publishing/uploading source or images, creating Railway resources, real OTP/activation/device release, provider-cost tests and DNS changes each require their own explicit scope approval.
