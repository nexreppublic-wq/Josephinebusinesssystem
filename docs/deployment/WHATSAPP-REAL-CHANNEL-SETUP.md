# WhatsApp Real Channel Setup

The Final Student Master ships the WhatsApp Production Channel software core but no account, phone number, token or secret. A clean installation must truthfully remain `NOT_CONFIGURED / NOT_CONNECTED` until the deployment owner completes this guide.

## Safety boundary

The intended production path is same-number coexistence with the owner's WhatsApp Business App when Meta shows that the exact number is eligible. Do not deregister, migrate, reassign or replace an existing number merely to make setup pass. If Meta does not show a coexistence path for the selected number, stop and obtain a Human decision.

Never paste passwords, access tokens, app secrets or webhook verify tokens into a chat, Git repository, evidence report or Dashboard form. Store secrets only in the deployment platform's server-side secret manager.

## Required server configuration

| Variable | Value source | Secret |
|---|---|---|
| `META_APP_ID` | Selected Meta App | No |
| `META_APP_SECRET` | Meta App settings | Yes |
| `META_BUSINESS_ID` | Selected Student-owned Business portfolio | No |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | Selected WABA | No |
| `WHATSAPP_PHONE_NUMBER_ID` | Exact selected phone number | No |
| `WHATSAPP_ACCESS_TOKEN` | System-user/server token bound to the selected assets | Yes |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Unique deployment-generated value, at least 16 characters | Yes |
| `WHATSAPP_WEBHOOK_PUBLIC_URL` | Stable public HTTPS callback, no query/fragment/credentials | No |
| `WHATSAPP_GRAPH_API_VERSION` | Supported version confirmed during setup, for example `v26.0` | No |

The callback URL must be the stable HTTPS origin plus `/webhooks/whatsapp`. The runtime validator rejects non-HTTPS URLs, URLs containing credentials, query strings or fragments, malformed IDs, missing values and short secret values.

## Human login and discovery

1. The deployment owner signs in to Meta directly and selects the exact Student-owned Business portfolio and Meta App. Confirm the App has the WhatsApp product.
2. Select the intended WABA and exact phone number. Record identifiers directly into the deployment environment, not in evidence.
3. If the number is already used by WhatsApp Business App, choose Meta's coexistence/onboarding path only when it is explicitly offered for that number. Capture a screenshot or Meta status proving eligibility. If the UI offers only migration/deregistration, stop.
4. Create or select a server-side token whose actual principal, asset assignments and granted permissions cover the selected Business/WABA/phone. The acceptance preflight must verify these values; a label alone is not proof.
5. Configure the public HTTPS callback and a unique verify-token secret in the deployment secret manager.

## Required permission/readiness checks

Before mutation or message send, a READ-only preflight must verify:

- authenticated principal/system user;
- selected Business, App, WABA and phone bindings;
- granted `whatsapp_business_management` and `whatsapp_business_messaging` permissions (`business_management` is not needed);
- phone display number, registration/readiness and quality state returned by Meta;
- existing App-to-WABA webhook subscription state;
- coexistence eligibility/state when Meta exposes it;
- Dashboard reports configuration without revealing secret values.

Meta's official WhatsApp Business Platform collection documents WABA phone discovery with `GET /{WABA-ID}/phone_numbers`, webhook subscription reads, and the explicit subscription endpoint. It also states that the webhook receiver must be reachable over HTTPS with a valid certificate.

## Webhook acceptance

The fixed callback route is `/webhooks/whatsapp`.

1. GET verification must compare `hub.verify_token` without logging it and return `hub.challenge` only on an exact match.
2. POST handling must verify `X-Hub-Signature-256` against the unmodified raw request body using `META_APP_SECRET` before JSON processing.
3. Reject invalid signatures fail-closed.
4. WAMID deduplication must prevent duplicate business execution.
5. Persist conversation, ownership and outbox state before acknowledging business completion.

Meta requires an App to be explicitly subscribed to the selected WABA. The mutation is `POST /{WABA-ID}/subscribed_apps`; it is a separate Human-authorized step and must not be run during discovery. One WABA subscription covers the phone numbers under that WABA.

## Bounded real-channel acceptance

After READ preflight and subscription both pass, separately authorize exactly one controlled conversation:

1. Real WhatsApp message reaches the selected WABA/phone and signed webhook.
2. WAMID dedupe and durable conversation persistence pass.
3. Sales Consultant reads the ACTIVE Company Brain and generates a grounded reply.
4. Customer receives the reply; outbox/delivery status is persisted.
5. Human takeover changes ownership `AI → WAITING_HUMAN → HUMAN`.
6. While Human owns the conversation, provider calls and automated replies both remain `0`.
7. Explicit Return-to-AI restores AI ownership and processing.
8. Restart/reload preserves conversation, ownership and outbox state.

Until every step passes, Dashboard must show `REAL CHANNEL NOT_CONNECTED` or the exact external blocker. Software Core PASS is not Real Channel PASS.

## Official references

- Meta WhatsApp Business Platform — Webhook Subscriptions: https://www.postman.com/meta/whatsapp-business-platform/folder/ypn8q0n/webhook-subscriptions
- Meta WhatsApp Cloud API collection: https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api
- Meta WhatsApp Business Platform — Webhook Payload Reference: https://www.postman.com/meta/whatsapp-business-platform/folder/tduohwq/webhook-payload-reference
