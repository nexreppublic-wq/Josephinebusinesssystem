# WhatsApp Business App Coexistence Onboarding

Status: `PARTIAL — CODE READY / EXTERNAL META CONFIGURATION REQUIRED`

This boundary preserves the existing WhatsApp Business App while preparing a
separate, Human-gated Cloud API coexistence onboarding. It does not implement a
Cloud-API-only migration and never treats an ordinary Embedded Signup finish as
coexistence success.

## Implemented local boundary

- Launcher selector: `featureType = whatsapp_business_app_onboarding`
- Required completion event: `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`
- Exact HTTPS origin allowlist for Meta message events
- Transient authorization-code capture; no token or secret is retained in the browser
- Server-side code-exchange/provider port and secure credential-store port
- WABA → phone-number discovery with exact target aliases and Business binding
- Explicit rejection of prohibited legacy WABA IDs and ambiguous phone matches
- No retry after an uncertain external result
- `smb_message_echoes` normalization and durable Human phone-message evidence
- Ownership wall: a phone-side Human echo stops AI; takeover is confirmed through
  the existing Sales production-channel port; Return-to-AI remains explicit

## Production activation sequence — not executed

| Stage | Current state |
|---|---|
| Student deployment and Sales v0.3.4 channel port | `IMPLEMENTED` |
| Embedded Signup launcher/contract | `READY` |
| Meta Embedded Signup configuration ID for coexistence | `EXTERNAL_ACTION_REQUIRED` |
| Exact student Business ID confirmation | `EXTERNAL_ACTION_REQUIRED` |
| Human-run onboarding for the approved target number | `EXTERNAL_ACTION_REQUIRED` |
| WABA and Phone Number ID discovery/read-back | `READY / NOT_EXECUTED` |
| Secure server token exchange/store adapter | `PARTIAL / EXTERNAL_CONFIGURATION_REQUIRED` |
| Production webhook subscription, including `smb_message_echoes` | `NOT_READY / SEPARATE HUMAN GATE` |
| Real customer message → AI reply | `NOT_READY / SEPARATE HUMAN GATE` |
| Human phone takeover → AI STOP → explicit Return-to-AI | `READY OFFLINE / REAL ACCEPTANCE PENDING` |

## Human gate

Before production onboarding, Human must confirm the exact Meta App, Business,
Embedded Signup configuration ID, target phone representation and secure
credential-store destination. No production WABA, token, subscription,
registration, migration or message is created by this readiness layer.

Official contract references reviewed for this implementation:

- <https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users/>
- <https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation/>
- <https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/smb_message_echoes/>
