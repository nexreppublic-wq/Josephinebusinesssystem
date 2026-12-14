# Database Boundary

Production database 已选择 PostgreSQL 18。Phase 02 提供 SQL-first Up/Down migration、checksum migration runner、portable Agent Registry seed 与 `pg` connection factory。

真实连接字符串只允许通过 `DATABASE_URL` 注入。Migration 与 Seed 不包含任何 Company Data；Seed 只包含 Architecture V1.0 已批准的系统 Agent Registry entries。

```text
npm run db:migrate
npm run db:seed
```

PGlite 只用于自动化 migration contract test，不是 Production database。

Phase 03 也使用 persistent PGlite 作为无 Docker / PostgreSQL Server 环境的可重建本地开发模式：

```text
npm run db:dev:up
npm run db:dev:status
npm run db:dev:down
npm run db:dev:rebuild
```

数据目录由项目相对路径生成并位于被忽略的 `storage/development-postgres/`。
