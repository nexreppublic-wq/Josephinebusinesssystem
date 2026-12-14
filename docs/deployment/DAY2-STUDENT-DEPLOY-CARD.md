# Day 2 Railway deployment card

Use only your own GitHub and Railway accounts. Your repository must remain **Private**. Your Railway Project, Service, HTTPS domain, `/data` Volume, database, credentials and billing belong to you; this is not a shared NexRep service.

## Before class

- Sign in to GitHub and Railway with your own accounts.
- Prepare a Railway **Hobby** subscription with a valid credit card. Hobby is currently US$5/month and includes US$5 of monthly resource usage; Railway infrastructure beyond that allowance is billed to your account. Confirm the account can create a Singapore service with a 2 GB memory ceiling and a persistent Volume.
- Have access to the email registered for your authorized Student License.
- Do not send passwords, OTP codes, API keys or License files to the instructor or Codex.

## Deploy

1. Open the approved NexRep Organization **Private Template** after NexRep grants your GitHub account temporary `Read` access. Choose **Use this template → Create a new repository**, select your own account and actively change GitHub's visibility selection from its possible **Public** default to **Private**. Do not use Fork. After your independent repository is verified, NexRep removes your access to the mother Template; your repository remains yours.
2. In your Railway workspace, create a Project from that new Private repository. Connect only your copy.
3. Before the first deploy, set **Singapore**, **1 replica**, **Memory 2 GB**, Serverless **OFF**, Restart **NEVER**, healthcheck `/healthz` with 300-second timeout, and click each field's **✓** to save. Right-click the Service tile → **Attach volume** and mount one persistent Volume at `/data`.
4. In Railway Variables, privately set your authorized `CLOUD_OWNER_SETUP_EMAIL` and the exact HTTPS origin as `PREVIEW_PUBLIC_ORIGIN`. Keep OpenAI, Meta and WhatsApp disconnected.
5. When GitHub App asks for repository scope, change any **All repositories** default to **Only select repositories** and select only your new Private repository. Deploy the exact repository commit once. Do not retry an uncertain or failed deploy; read the first fixed error code.
6. Open the generated HTTPS URL and follow `/setup`: request one email code, verify it, then create a new installation-only Owner username and a unique 16–128 character password.
7. When `/license` reports `ACTIVE` and `LICENSED_BUSINESS_READY`, click **Open Dashboard only**. Do not request another OTP or activate again.
8. Import your own Company Brain, then complete **Validate → Human Review → Activate**. Connect your own OpenAI API key only after reviewing your personal provider budget.

## Verify persistence

Create one harmless synthetic record, restart the same Service once, sign in again and confirm the same Brain, record, database and License remain. A restart reuses the same cloud installation and must not consume another device slot. Never delete or replace the Volume to fix a startup error.

## After deployment

Use your own Codex branch to make a small change, run `npm run check`, review the diff, back up the complete Volume, and approve the exact commit before redeploying. Restart is not rollback. For rollback, select the previous successful Railway Deployment; schema changes require the matching complete Volume backup.

If first initialization stops at `STORAGE_DATABASE_OPEN`, check that the memory ceiling is **2 GB** before changing anything else. Railway bills actual metered usage, not the ceiling alone.
