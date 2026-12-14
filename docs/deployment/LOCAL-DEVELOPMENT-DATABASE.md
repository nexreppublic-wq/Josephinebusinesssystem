# Local Development Database

## Choice

Local development uses persistent PGlite, an embedded PostgreSQL build, because this machine has no PostgreSQL Server or Docker. Production/deployment remains PostgreSQL 18.

The database location is derived at runtime from the project directory:

```text
storage/development-postgres/
```

The directory is ignored by Git. No machine-specific path or Credential is stored in source.

## New Environment Setup

```text
npm install
npm run db:dev:rebuild
npm run db:dev:status
npm run check
```

No source code changes are required for a different Company. Company Brain content is inserted at runtime by that deployment.

## Commands

- `npm run db:dev:up` — apply all pending migrations and portable seed.
- `npm run db:dev:down` — roll back all applied local migrations.
- `npm run db:dev:rebuild` — down, clean up, apply all migrations and seed.
- `npm run db:dev:status` — display migration and Agent Registry state.

## PostgreSQL 18 Deployment Mode

Set a deployment-owned `DATABASE_URL`, then run:

```text
npm run db:migrate
npm run db:seed
```

Never reuse development data or credentials in production.

## Verified Result

- Migration 0001 up: PASS
- Migration 0002 up: PASS
- Migration 0003 up: PASS
- Migration 0004 up: PASS
- Portable seed: PASS
- Down to empty database: PASS
- Up from empty database: PASS
- Clean rebuild: PASS
- 20 public tables: PASS
- 4 Agent Registry entries: PASS
- Sales Consultant package/Registry `INSTALLED`, Student runtime `NOT_CONFIGURED`: PASS
