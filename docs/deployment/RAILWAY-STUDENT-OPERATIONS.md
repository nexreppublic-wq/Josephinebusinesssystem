# Resources, rollback and troubleshooting

Cloud License V1 fresh-install Production Cloud UAT passed on 2026-10-27 with a 2 GB memory ceiling, one normal Restart and unchanged installation/device identity. The student Private GitHub Template → independently owned Railway walkthrough and classroom publication remain held. See [the cloud policy and recovery plan](RAILWAY-CLOUD-LICENSE-V1.md). The complete private Volume includes cloud-installation.json and its matching license binding. Version-1 Volume markers are refused. Rollback to f5b4268 requires keeping business operation stopped; it does not provide the new cloud guards.

## Resource planning

Each student needs a Railway Hobby subscription or higher with a valid payment method. At the 2026-10-27 planning checkpoint, Hobby is US$5/month and includes US$5 of monthly resource usage; the student owns subscription and overage billing. Start with one replica, a 2 GB memory limit for first initialization, approximately 1 vCPU capacity and a 1 GiB volume for text/Brain work. Real Railway Linux reproductions on 2026-10-26 established that 500,000,000-byte and 1 GB limits can both be forcibly terminated at `STORAGE_DATABASE_OPEN`, while 2 GB completed all 34 migrations/recovery and passed `/healthz`. The 2 GB setting is a ceiling, not a claim that the process continuously consumes 2 GB; Railway bills actual metered usage. Measure RSS, CPU, volume growth, boot/migration time and response latency with two separate student projects before changing classroom limits. Media uploads/renders can require substantially more storage/RAM/CPU; native rendering is not verified here. Do not enable autoscaling or duplicate replicas against embedded PGlite.

As checked on 2026-10-11, Railway lists RAM at US$10/GB-month, CPU at US$20/vCPU-month, volume at US$0.15/GB-month and egress at US$0.05/GB. For an illustrative average 0.5 GB RAM, 0.05 vCPU and 1 GB volume, resource cost is about US$6.15/month before egress, backups and provider calls. An average 1 GB RAM and 0.1 vCPU is about US$12.15/month. Actual metered usage, plan minimums and limits control billing; capacities are not average usage. Hobby's US$5 subscription counts toward usage, so avoid adding it twice. [Current Railway pricing](https://docs.railway.com/pricing).

Each student checks their own Usage/Metrics/Volume screens, sets Railway usage alerts or hard limits supported by their plan, and sets their own OpenAI project budget. Hard limits may stop the service. Existing Dashboard provider usage and cost estimates cover AI calls; Railway infrastructure charges remain visible in the student's Railway account. No publisher billing or monitoring account is needed.

## Backups and rollback

Before a version upgrade, stop the service and take a private Railway volume backup/snapshot through the student's approved account procedure. Save the exact release SHA and a private copy of required Variables. The complete volume includes database, Brain/assets, provider vault key, license identity and usage outbox. Never archive only the DB while omitting its vault key or associated assets. Treat backups as private credentials/business data and never include them in the template.

The entrypoint checks existing migration history before applying missing migrations. It never runs down migrations, deletes data, rebuilds a database or substitutes an empty database. If a newer schema has been applied, redeploying an older image fails on unknown migration history. Stop; restore the complete matching pre-upgrade snapshot and image through an individually approved recovery. Do not downgrade a live volume in place.

For an interrupted first initialization, `student-volume.json` remains `INITIALIZING` and startup refuses to continue. Stop the service and inspect privately. If it contains any business data, preserve a backup and use controlled recovery. Only a human who has established that this is a disposable empty first-run volume may approve replacing it. No automatic deletion or marker reset is provided.

## Troubleshooting

| Symptom / safe code | Action |
|---|---|
| `REQUIRED_VARIABLE_*`, origin/hash/port invalid | Correct the named Variables privately; HTTPS origin must match the generated domain; paste hash literally |
| `EXACT_BUILD_COMMIT_REQUIRED` | Deploy from the student's connected Private GitHub repository so Railway supplies the real 40-character `RAILWAY_GIT_COMMIT_SHA`. Do not fabricate a commit, reuse internal `.cloud-build` files or weaken source protection |
| `PERSISTENT_VOLUME_NOT_MOUNTED` | Attach the student's volume at `/data`; do not manually spoof mount variables; no build/pre-deploy migration |
| `INSUFFICIENT_MEMORY_FOR_FIRST_INIT`, or a legacy deployment that stops at `STORAGE_DATABASE_OPEN BEGIN` without a caught error | In `Service → Settings → Replica Limits`, set Memory to 2 GB, preserve the same Service/Volume/License identity, then obtain approval for one new deployment. Do not delete the database or repeat OTP. Railway charges actual metered usage |
| `LICENSED_CLEAN_EXPORT_REQUIRED` | Build only the sanitized candidate; raw owner-source runtime is forbidden |
| `LICENSE_ACTIVATION_REQUIRED`, wrong installation or refresh rejected | Use the Owner-authenticated cloud licensing screen. Inactive/released entitlement needs Authority-admin review; never copy a desktop profile or change trust policy |
| `UNRECOGNIZED_VOLUME_REFUSING_INITIALIZATION` | Confirm correct student volume and preserve contents; do not clear it |
| Different project/environment/service, version-1 marker, missing key or DB | Stop and restore the approved original assignment/complete backup; controlled recovery, no silent adoption or reset |
| Migration drift, gap, unknown migration | Stop; compare exact release checksums and restore a compatible snapshot/image |
| Failed healthcheck | Inspect safe codes and Volume/configuration. Restricted onboarding can be healthy; only LICENSED_BUSINESS_READY confirms a ready business runtime |
| `CLOUD_LICENSE_FRESHNESS_EXPIRED` / temporary Authority outage | Business stops by the 60-minute deadline. After recovery, sign in and explicitly verify the existing license online; restart cannot reset freshness |
| `CLOUD_CSRF_REJECTED` / session expiry | Reload and sign in again. Submit actions explicitly; no automatic OTP or uncertain-request replay |
| HTTP 421 or login loop | Exact HTTPS Host must match `PREVIEW_PUBLIC_ORIGIN`; verify cookie/redirect behavior during Railway UAT |
| Provider disconnected after restart | Restore the same DB and vault key; never generate a replacement encryption key to mask data loss |
| A failed deployment | Restart policy is `NEVER`. Fix the first deterministic error, have the student approve the exact commit, then manually redeploy within the approved deployment count; do not enable retries to hide the failure |

Railway healthchecks are deployment readiness checks, not continuous uptime monitoring. Volume-backed redeploys can incur downtime. Confirm 30 seconds of platform drain time against the runtime's 25-second shutdown bound. [Railway healthchecks](https://docs.railway.com/deployments/healthchecks), [volumes](https://docs.railway.com/volumes).

The checked-in `railway.json` is the source-of-truth floor for student deployments: Singapore (`asia-southeast1-eqsg3a`), one replica, `/healthz`, 300-second healthcheck timeout, Restart `NEVER`, and no Cron. The adjacent `deploy/railway/template-manifest.json` requires the Railway UI's 2 GB setting and records a tightly bounded 1 MiB cgroup-rounding tolerance (`1,998,951,424` effective bytes minimum). Railway Template Composer cannot reliably preset CPU/RAM, so before every deployment compare the Railway service UI against both files and manually confirm Memory is 2 GB. A platform setting that cannot be expressed or enforced from the repository remains a human preflight item; it must not be silently replaced by a default limit, region or automatic restart.
