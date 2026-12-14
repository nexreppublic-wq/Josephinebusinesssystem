# Student Master V1 Local Recovery

## Safe recovery inputs

Keep these separately:

- the untouched release ZIP and SHA-256 sidecar;
- a private backup of the local `storage` directory after setup;
- the student's own Portable Company Brain package;
- credentials in the supported secure vault or external secret manager, never in the backup notes.

## Recover

1. Stop the local Dashboard.
2. Verify and extract a fresh copy of the original ZIP into a new directory.
3. Run the setup helper for the operating system.
4. Stop the newly started system if necessary.
5. Restore only the student's private `storage` backup into the new copy.
6. Run `npm run db:dev:status` and confirm every bundled migration is applied without a checksum error.
7. Start the system and verify OpenAI status, ACTIVE Company Brain, four employee bindings, workflows, CRM, approval history, and usage records.

Never recover by copying another student's database, an original development worktree, `node_modules`, a developer `.env`, or production evidence. If migration validation, credential decryption, or workspace identity fails, preserve both copies and stop rather than creating or overwriting data.
