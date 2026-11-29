# Architecture

This document explains how the backend is organized and why. If code and this file disagree, tell me and we fix one of them in the same task.

## 1. The big picture

```
Browser (React on Vercel)
   |  HTTPS, JSON, cookies          [contract: docs/api-contract.md]
   v
NestJS API (this repo, free web host)
   |-- Postgres on Neon (Drizzle ORM, node-postgres), see section 10
   |-- AI service (FastAPI, separate repo, Phase 8, service-to-service secret)
```

The frontend never talks to the database or the AI service directly.

## 2. Request flow (what happens to one request)

| Step | Nest part            | Job                                                                         |
| ---- | -------------------- | --------------------------------------------------------------------------- |
| 1    | Middleware           | Request id, size limits, cookies                                            |
| 2    | Guard                | Is the user signed in? Does the role allow this route?                      |
| 3    | Interceptor (before) | Logging, timing                                                             |
| 4    | Pipe                 | Validate and convert body, query, params with a schema                      |
| 5    | Controller           | Hand the clean input to the service                                         |
| 6    | Service              | Business rules, plan limits, state transitions. Calls repositories for data |
| 7    | Interceptor (after)  | Shape the response if needed                                                |
| 8    | Exception filter     | If anything threw, turn it into `{ error: { code, message, details? } }`    |

Rule of thumb: guards say yes or no, pipes clean input, services decide, repositories talk to the database, the filter reports errors. Nothing else.

## 3. Folder layout

Grows phase by phase. Do not create folders before a task needs them.

```
src/
  main.ts                 bootstrap: global prefix /api/v1, CORS, filter, shutdown hooks
  app.module.ts           root module, imports feature modules
  app.factory.ts          createApp(config): the one way to build the app (main.ts and e2e tests both use it)
  app.setup.ts            configureApp(app, config): prefix, parsers, CORS, filter, pipe (called by createApp)
  config/                 env schema, loadEnv, frozen AppConfig with a database slice, AppConfigModule.forRoot(config) (global), CORS origin parsing, env helper for tooling
  common/
    errors/               AppError and typed errors with a stable code
    ids/                  IdGenerator provider (crypto.randomUUID)
    filters/              global exception filter (contract error shape)
    guards/               auth guard, roles guard
    pipes/                schema validation pipe, strictObject helper, issue mapping
    interceptors/         logging
    decorators/           @Public, @Roles, @CurrentUser
    http/                 middleware (request id, no-store, JSON content type), pagination helpers, list response builder
  database/               Phase 2: DatabaseModule.forRoot(config.database) (global), pool and handle provider
    schema/               Drizzle table definitions, one file per table: <name>.table.ts
  modules/
    health/               GET /health
    plans/                GET /plans
    auth/                 sign-in, sign-up, reset, sign-out, sessions
    me/                   GET/PATCH /me
    workspaces/           GET/PATCH /workspace, plan, limits, usage
    members/              members, invites, roles
    review-rules/         GET/PUT /review-rules
    classifications/      CRUD, decisions, audit trail, path, expiry
    agent-runs/           run state, polling, answers
    batches/              CSV upload, progress, pause, resume, bulk approve
    export/               CSV export
    evaluation/           GET /evaluation/summary
    tariff/               Phase 7: tariff data, code validation, path lookup
test/                     e2e tests (supertest) and contract tests, test database harness (Phase 2)
scripts/                  repo tools (check-rules, migrate script, seed from Phase 3)
docker-compose.yml        local Postgres 18 for development and tests (Phase 2)
drizzle/                  SQL migration files from drizzle-kit and hand-written SQL migrations (Phase 2)
docs/                     this folder
```

A feature folder under `src/modules/<name>` may also hold `<name>.repository.ts` when the feature stores data.

## 4. Module rules

1. A module owns its data and its routes. Other modules ask it through its exported service, never through its tables or files. The only exceptions: a repository may do read-only joins on tables owned by a lower module (for example the members list reads `users.name`), and it never writes another module's table.
2. Allowed direction of dependencies (top may use bottom):
   `classifications, batches, export` -> `workspaces (plan, limits, usage)`, `review-rules`, `members` -> `auth` -> `common`, `config`, `database`.
   `agent-runs` is used by `classifications` and `batches`. `tariff` is used by `classifications`.
3. If two modules need the same logic, move it down (a shared provider in a lower module or `common`), never sideways.
4. Controllers: parse, call, return. Services: decide. Repositories: talk to the database only. Services and controllers never import the database handle or the schema.
5. Every module has a test file for its service rules and an e2e file for its routes.
6. `AppConfigModule` and `DatabaseModule` are the only global modules. They sit at the bottom of the dependency order, so their providers (`APP_CONFIG`, the database handle) are injected without an import. No other module is global.
7. Table ownership: `users` and `sessions` belong to `auth`, `members` to `members`, `workspaces` and `usage_counters` to `workspaces`, `review_rules` to `review-rules`. Table definitions live in `src/database/schema` so a foreign key does not need a deep import between modules.

## 5. Contract flow

`docs/api-contract.md` -> request and response schemas in `<module>.schemas.ts` -> controller and service -> tests.

- The same shapes must pass the frontend zod schemas. From the contract-test phase on, a test parses real API responses with a copy of those schemas.
- A contract change starts in the contract file. The frontend repo gets the same change in the same week (see docs/decisions.md, decision 8).

## 6. Tenancy and authorization

- One workspace per signed-in session. The session gives `userId`, `workspaceId` and `role`.
- Every read and write on workspace data is filtered by that `workspaceId`. A record from another workspace is a 404.
- Enforced twice: every repository method takes `workspaceId` as a required parameter, and the database has `workspace_id NOT NULL` with composite foreign keys, so a row cannot point at another workspace's row.
- Role checks happen in guards and in services for rules that depend on the data (for example "cannot remove the last admin").

## 7. Errors

- Services throw typed errors with a stable `code`. The global filter maps them to the contract shape and the right HTTP status.
- Unknown errors become 500 `internal_error` with a generic message. Details go to the log, never to the client.
- The full list of codes lives in docs/api-contract.md (closed in Phase 0).

## 8. Free-tier facts that shape the design

- Free web services sleep after about 15 minutes without traffic and take around a minute to wake. `/health` is the frontend's wake-up check, so it must be fast and must never need a signed-in user.
- The disk is not kept between restarts. Never store uploads, sessions or state in files.
- The process can restart at any time. Run state, batch progress and usage counters live in the database, never in memory only.
- No Redis and no queue service. Background work uses database-backed state and is resumed on demand (decisions 4 and 5).
- The free database may also scale to zero. The first query after idle can be slower. Keep connection handling tolerant (retry once, a longer first-connection timeout, a small pool). How long a wake-up takes: check the provider console.
- Neon pooled URL for the app, direct URL for migrations only. Never session-level advisory locks (the pooler is in transaction mode) and never the Neon HTTP driver (no interactive transactions). Row locks inside a transaction are fine.

## 9. ESM notes (Nest 12 default)

- `"type": "module"`. Relative imports end in `.js`, even in `.ts` files.
- No `__dirname` or `require`. Use `import.meta.url` with `node:url` when a path is needed.
- `start:prod` runs `node dist/main`.
- Vitest runs the tests. Use `vi.fn()` and `vi.spyOn()`.

## 10. Database

- **Stack:** Postgres on Neon (Postgres 18, confirm in 2e), Drizzle ORM, node-postgres (`pg`), drizzle-kit. Exact versions are pinned and recorded in docs/decisions.md.
- **Config:** `DATABASE_URL` is the pooled URL. It is part of `AppConfig.database` and reaches `DatabaseModule.forRoot(config.database)` from `createApp(config)`. The direct URL is not in `AppConfig`. Only the migration tooling uses it, read through a helper in `src/config` (if drizzle-kit cannot load that helper, `drizzle.config.ts` reads the single variable itself, with a comment). The test harness reads `TEST_DATABASE_URL` the same way.
- **Migrations:** SQL files in `drizzle/`, generated by drizzle-kit. Triggers and extra constraints are hand-written SQL migrations (`npm run db:generate:custom -- --name=<name>`). They run with an explicit `npm run db:migrate`, never at app start. There are two root configs: `drizzle.config.ts` for `db:generate` (no credentials) and `drizzle.migrate.config.ts` for `db:migrate`. The second reads `DATABASE_DIRECT_URL` through `src/config` (`loadDatabaseEnv`, `readToolingEnv`) and runs the guards in `src/config/migration-guard.ts`: refuse `NODE_ENV=test`, refuse a `-pooler` host, refuse when `drizzle/` has no SQL file, print host, port and database (never the password). The migrations table is `drizzle.__drizzle_migrations`. There is no `db:push`.
- **IDs:** UUID v4 made in the app by the `IdGenerator` provider. The database also has `DEFAULT gen_random_uuid()` as a safety net.
- **Tenancy:** repositories are the only code that touches the database. Every method requires `workspaceId` in its type. Tables for workspace data have `workspace_id NOT NULL` and composite foreign keys.
- **Rules kept in the database:** unique email (stored lowercase), a trigger as a safety net for the last admin (the service also locks the workspace row), a CHECK on the one-step undo columns, a counter that never goes down, and CHECKs on ranges and formats. Expiry is not stored: it is computed from `created_at` and the plan's retention, which only the code knows.
- **Limit check:** one atomic conditional `UPDATE` on the usage row in the same transaction as the creation.
- **Tokens:** invite and session tokens are random and stored only as SHA-256 hashes.
- **Test database:** Postgres 18 in Docker (`docker-compose.yml`, container `hs-copilot-pg`, `127.0.0.1:5433`, `npm run db:up` and `db:down`). One container holds the dev database `hs_copilot_dev` and the test databases. `TEST_DATABASE_URL` (default: the compose database `hs_copilot_test`) must use host `localhost`, `127.0.0.1` or `::1`, must not contain "neon", and its database name must contain "test"; otherwise the harness refuses to run. The guard is `src/config/test-database-env.ts`, used by the harness only and never imported by `main.ts` or an app module. `createTestDatabase()` in `test/support/test-database.ts` makes one fresh database per test file (`<name>_<random>`), applies the migrations in `drizzle/` when there are any, offers `reset()` (truncate between tests) and drops the database on `close()`. The first connection is tried 3 times over about 2 seconds, then the test fails with a clear message that never shows the URL. Tests never use Neon. PGlite is not used. `psql` is not installed on the dev machine, so use `docker exec` for it.
- **Health ping:** `GET /health` calls `HealthRepository.ping()` (`select 1`, 3 second limit, one retry inside that limit, requests share one running ping). It is the only repository without `workspaceId`, because it reads no workspace data and no table. A failure or timeout is 503 `service_unavailable` with no driver text.
- **Database access:** `DatabaseModule.forRoot(config.database)` provides the `DATABASE` token (the Drizzle handle). Only repositories inject it. The pool is internal to the module and is closed in `onApplicationShutdown`. Production `DATABASE_URL` must use `sslmode=verify-full`. Tests replace the module through the `databaseModuleForTests` option of `createApp` until the Docker harness exists (2e).
- **Identity schema (2f):** `users.id` is the member id. `users` has a composite foreign key `(workspace_id, id, email)` to `members` with no cascade, so a member row cannot be deleted while its user row exists: the service deletes the user first (its sessions go with it), then the member. `users.email` is unique across all workspaces, `members` is unique per workspace only, so one email can be invited in two workspaces but can become a user in only one (the second accept is `email_taken`). `sessions` has a composite foreign key `(workspace_id, user_id)` to `users` with `ON DELETE CASCADE` and stores only the SHA-256 hash of the token, plus `created_at`, `expires_at` (sliding) and `last_used_at` (lets the service move `expires_at` at most every few minutes). `review_rules` has one row per workspace (the workspace id is the primary key). `members_invite_state` is the step 1 rule: an invited member has a token hash and an expiry and no `last_active_at`, an active member has no token hash and no expiry and may have a null `last_active_at` (the contract sets it at sign-up and accept, the service does that). Deleting a workspace cascades to every table above. The last-admin trigger (`HS001`, migration `0002_last_admin_trigger`) locks the workspace row with `FOR NO KEY UPDATE`, so two concurrent removals are serialized, and it lets the cascade of a workspace delete through. Uniqueness of `second_approver_chapters` is checked by the service, a CHECK cannot compare array elements.
- **Phase 2 tables:** `workspaces`, `users`, `members` (with invites), `sessions`, `review_rules`. `usage_counters` is deferred to Phase 4 (it needs the usage rules of open item 11). Other tables come with their phase. There is no batch items table: `classifications.batch_id` and `batch_row` do the same job.

## 11. Decisions log

Decisions live in docs/decisions.md with a date and a reason. This file describes the result, that file explains the choices.
