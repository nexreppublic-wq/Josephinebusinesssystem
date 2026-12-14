# Railway Student variables

All values belong to the student. Use the student's own project and account. Never place secrets in Git, class chat, screenshots, build arguments, public template defaults or evidence.

| Variable | Requirement | Source |
|---|---|---|
| NODE_ENV | Required | Fixed production |
| STUDENT_RUNTIME_MODE | Fixed cloud mode | RAILWAY_CLOUD_V1; entrypoint sets it and rejects a conflicting override |
| CLOUD_OWNER_SETUP_EMAIL | Required for new Cloud installs | Student's authorized License email. The server never returns it to the browser; it is used only to send and verify the explicit setup OTP. |
| PREVIEW_PUBLIC_ORIGIN | Required | Exact student's HTTPS origin, no path/query or embedded credentials |
| PORT | Required | Railway injected service port; match the configured networking target |
| RAILWAY_PROJECT_ID | Required | Railway's actual project ID |
| RAILWAY_ENVIRONMENT_ID | Required | Railway's actual environment ID |
| RAILWAY_SERVICE_ID | Required | Railway's actual service ID |
| RAILWAY_VOLUME_MOUNT_PATH | Required | Attached physical persistent Volume, normally /data |
| OPENAI_API_KEY / AI_PROVIDER_API_KEY | Optional | Prefer the existing authenticated Dashboard connection flow; absent at first deployment |
| OPENAI_CREDENTIAL_ENCRYPTION_KEY | Advanced optional | Existing 32-byte base64 vault option; normally absent so a private random key persists on the Volume |
| AI_MODEL_PROVIDER / AI_MODEL_NAME | Optional | Existing system routing; no new model feature |

Do not spoof Railway IDs. Project/environment/service IDs and the installation public key define a cloud installation. Deployment ID, replica ID and public domain do not.

The entrypoint derives DASHBOARD_HOST, DASHBOARD_PORT, PREVIEW_DB_PATH, ASSET_STORAGE_ROOT, PROVIDER_USAGE_OUTBOX_ROOT, STUDENT_LICENSE_PROFILE, OPENAI_CREDENTIAL_VAULT_KEY_PATH and TMPDIR. Leave these absent; conflicting overrides fail closed. Persistent paths are under /data: database, assets, usage, license, private-config and tmp.

Public License origin, issuer and verification keys are pinned in the single canonical public trust file at config/student-license.public.json. They are not runtime overrides. No private Authority key, OTP pepper, administrative password or mail credential is accepted. DATABASE_URL is rejected because the existing runtime uses its own PGlite Volume.

There is no License token, OTP or installation-key variable. Activate through your Owner-authenticated HTTPS page. Never copy Windows DPAPI or desktop profiles into cloud, activate during image build, share a profile, or replace the licensed distribution policy with OWNER_SOURCE.

There is also no student-facing source-proof variable. Do not create `STUDENT_SOURCE_COMMIT`, `NEXREP_INTERNAL_REFERENCE_CORE_SHA256` or `NEXREP_INTERNAL_HANDOFF_MANIFEST_SHA256` in Railway. The student Docker build accepts only Railway's real `RAILWAY_GIT_COMMIT_SHA`; the two `NEXREP_INTERNAL_*` values belong to a separate publisher-internal frozen-core path and are not classroom configuration.

Meta/WABA credentials remain absent until separate individual authorization. Existing optional names include META_AD_ACCOUNT_ID, META_GRAPH_API_VERSION, META_SYSTEM_USER_ACCESS_TOKEN, META_APP_ID, META_APP_SECRET, META_REDIRECT_URI, META_CREDENTIAL_ENCRYPTION_KEY, META_BUSINESS_ID, WHATSAPP_BUSINESS_ACCOUNT_ID, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN, WHATSAPP_WEBHOOK_VERIFY_TOKEN, WHATSAPP_WEBHOOK_PUBLIC_URL and WHATSAPP_GRAPH_API_VERSION. This inventory does not authorize connection, subscription, message delivery or advertising spend.

The student creates the Owner username and a 16–128 character installation-only password on the HTTPS `/setup` page after OTP verification. No password or password hash is a Template variable. Existing legacy deployments may still verify the old `PREVIEW_OWNER_*` variables, but new classroom installs must not mix both modes.

Missing configuration or mount stops before business initialization. Missing authorization permits only restricted onboarding. Runtime credentials never come from an Owner .env or shared publisher account.
