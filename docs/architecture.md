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
| 1    | Middleware           | Request id, Origin check on non-GET requests, size limits                   |
| 2    | Guard                | Rate limit on auth routes, then session and role checks                     |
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
  config/                 env schema, loadEnv, frozen AppConfig with a database slice, a passwordHash slice (logN) and trustProxyHops, AppConfigModule.forRoot(config) (global), CORS origin parsing, env helper for tooling
  common/
    errors/               AppError (may carry response headers, for Retry-After) and typed errors with a stable code
    ids/                  IdGenerator provider (crypto.randomUUID), `isUuidV4` (`uuid.ts`, lowercase UUID v4 only, one regex shared with `parseWorkspaceId`, since task 3j-2)
    time/                 Clock provider (tests control time)
    tokens/               `generateToken` and `hashToken` (`opaque-token.ts`: 32 random bytes in base64url, SHA-256 hex, used for session and invite tokens, moved from `auth` in task 3k-1) and the `TokenGenerator` provider (`newToken()`, a plain provider so tests can replace it)
    filters/              global exception filter (contract error shape)
    pipes/                schema validation pipe, strictObject helper, issue mapping. No id pipe: a malformed id in a path is a 404 checked in the service with `isUuidV4`, because Nest resolves a `@Param` pipe before the `@Body` schema and the contract wants 422 before 404 (task 3j-2)
    interceptors/         logging
    decorators/           @Public, @Roles, @CurrentUser
    http/                 middleware (request id, no-store, Origin check, JSON content type), session cookie reader and writer, pagination (`pagination.ts`: `pageQuerySchema`, `toOffset`, `listResponseSchema`, `buildListResponse`, since task 3j-1)
  database/               Phase 2: DatabaseModule.forRoot(config.database) (global), pool and handle provider, TransactionRunner (Phase 3)
    schema/               Drizzle table definitions, one file per table: <name>.table.ts
  modules/
    health/               GET /health
    plans/                GET /plans (constants only, PlanCatalog exported). Plan ids live in common/plans/plan-id.ts, shared with the workspaces.plan CHECK
    rate-limit/           database counters for the auth routes and the middleware that applies them (first import of AppModule since task 3g-1)
    auth/                 PasswordHasher (task 3c, joins AuthModule in 3g), sign-in, sign-out, reset, sessions, AuthGuard (see section 12)
    onboarding/           POST /auth/sign-up (task 3i-2, in AppModule), POST /auth/accept-invite (task 3l). OnboardingService, schemas, deriveWorkspaceName
    me/                   GET/PATCH /me
    workspaces/           GET/PATCH /workspace, plan, limits, usage (Phase 4). Since task 3i-1: WorkspaceRepository.insert and WorkspacesService.createFree, exported service only
    members/              members, invites, roles. Since task 3i-1: MemberRepository.insertActive and MembersService.createFirstAdmin, exported service only. Since task 3j-1: GET /members (any signed-in role, `MemberRepository.listPage` and `count`, `MembersService.list`, `MembersController`, `members.schemas.ts` with `toMemberResponse`). Since task 3j-2: PATCH /members/:id (admin only, `MemberRepository.findById` with an optional row lock and `updateRole`, `MembersService.changeRole` runs in one `TransactionRunner.run` and maps SQLSTATE `HS001` to 409 `last_admin` outside it, `MembersModule` imports `ClockModule`). Since task 3j-3: DELETE /members/:id (admin only, 204, `MemberRepository.deleteById`, `MembersService.remove` runs in one `TransactionRunner.run`, `MembersModule` imports `AuthModule`)
    review-rules/         GET/PUT /review-rules. Since task 3i-1: ReviewRulesRepository.insert, ReviewRulesService.createDefaults and DEFAULT_REVIEW_RULES, exported service only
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

1. A module owns its data and its routes. Other modules ask it through its exported service, never through its tables or files. The only exceptions: a repository may do read-only joins on tables owned by a lower module (for example the members list reads `users.name`), and it never writes another module's table. One more exception: the auth session lookup and sign-in may do a read-only join on `members` (role, status) and `workspaces` (name), because `users` and `sessions` have composite foreign keys into those tables. Narrow write exception (task 3f): the auth `SessionRepository` has one method that sets `members.last_active_at` of the authenticated member (matched by workspace id and member id, active members only, at most every 5 minutes). It writes no other column of `members`, not even `updated_at`. `members` owns every other write. Two methods of the same repository are keyed by the session token hash and have no `workspaceId`, because the token is the credential and the workspace is the answer: the session lookup and the delete of sign-out. Two more methods of the same repository have no `workspaceId` (tasks 3g-2 and 3g-3): the sign-in lookup by email, because sign-in has no workspace yet and `users.email` is unique across all workspaces, so the email finds exactly one user and the result gives the workspace (the password hash stays inside the auth service), and the sweep of expired sessions, a table-wide delete of rows past `expires_at` in small batches with `SKIP LOCKED`, which reads no tenant data (it is the same shape as the rate limit cleanup). All other session methods take `workspaceId`. Last exception (task 3k-1): `MemberRepository.lockWorkspacePlan` reads `workspaces.plan` and locks that row `FOR NO KEY UPDATE`, inside a transaction, and writes nothing. It exists for the invite seat check, which needs the plan and one lock per workspace. `workspaces` does not need to be imported for it.
2. Allowed direction of dependencies (top may use bottom):
   `classifications, batches, export` -> `workspaces (plan, limits, usage)`, `review-rules`, `members` -> `auth` -> `common`, `config`, `database`.
   `onboarding` -> `members`, `review-rules`, `workspaces`, `auth` (imports `AuthModule`, `WorkspacesModule`, `MembersModule`, `ReviewRulesModule` and `ClockModule`, has its own `IdGenerator` provider, since task 3i-2). Nothing depends on `onboarding`.
   `me` -> `auth`. `members` -> `plans`. `rate-limit` stands alone (it is a middleware, `auth` does not call it).
   Everything depends down on `common` and `database`.
   `agent-runs` is used by `classifications` and `batches`. `tariff` is used by `classifications`.
   Settled in task 3k-1: `members` is below `workspaces`. `members` -> `plans` (the plan limits for the seat check) and `auth`, and it never imports `workspaces`. In Phase 4 `workspaces` -> `members` (`MembersService.countSeats` gives `usage.seatsUsed`, the one definition of a seat) and `workspaces` -> `plans`. So there is no cycle and no `forwardRef`. `review-rules` stands beside them and imports none of them. Lock order (task 3k, binding for 3l): an invite takes the workspace row lock first (`FOR NO KEY UPDATE`), and after it locks only invited member rows (`status = 'invited'` is in the lock query) or inserts new ones. PATCH, DELETE and accept-invite lock the member row first and never take the workspace row after it (only the last-admin trigger does, and only for an active admin). A lock on an active admin's row while holding the workspace lock would deadlock with a demotion of that admin. The `onboarding` routes get the rate limit from the middleware, which is bound to their paths in `RateLimitModule`.
3. If two modules need the same logic, move it down (a shared provider in a lower module or `common`), never sideways.
4. Controllers: parse, call, return. Services: decide. Repositories: talk to the database only. Services and controllers never import the database handle or the schema. The one database type a service may use is `TransactionRunner` and its opaque `Transaction` handle, which it only passes to repository methods. `scripts/check-rules.mjs` enforces this (rule `database-imports`, task 3b2): outside repositories, `src/database`, specs and `src/main.ts`, `src/app.factory.ts` and `src/app.module.ts`, no file in `src` may import `drizzle-orm`, `drizzle-kit`, `pg` or a path into `src/database`. The two exceptions are `transaction-runner.js` (any form) and `transaction.js` (only as `import type { ... }`, not the inline `import { type X }` form).
5. Every module has a test file for its service rules and an e2e file for its routes.
6. `AppConfigModule` and `DatabaseModule` are the only global modules. They sit at the bottom of the dependency order, so their providers (`APP_CONFIG`, the database handle) are injected without an import. No other module is global.
7. Table ownership: `users` and `sessions` belong to `auth`, `members` to `members`, `workspaces` and `usage_counters` to `workspaces`, `review_rules` to `review-rules`, `rate_limits` to `rate-limit`. Table definitions live in `src/database/schema` so a foreign key does not need a deep import between modules.
8. Guards: one `AuthGuard` (deny by default, `@Public` opens a route, `@Roles` limits a route) is registered with `APP_GUARD` inside `AuthModule`, which is not global. It checks the session first, then the role with a pure function, so the order does not depend on provider order and there is no `RolesGuard` class. It lives in `auth`, not in `common`, because it needs the session repository. The signed-in user is kept on the request in a `WeakMap` (`src/common/http/request-user.ts`), never as a request property a client could fill. The rate limit is not a guard: it is a middleware, so it runs before every guard (section 12).
9. `members` calls `AuthService.deleteUserAndSessions` (downward) to remove a user, as built in task 3j-3: `MembersModule` imports `AuthModule` and `AuthModule` never imports `MembersModule`, so there is no cycle and no `forwardRef`. `MembersService.remove` runs one `TransactionRunner.run` that locks the member row, calls `deleteUserAndSessions` (auth writes `users`, its sessions go by cascade) for an active member, then `MemberRepository.deleteById` (members writes `members`), and maps `HS001` to `last_admin` outside `run`. An invited member has no user row, so only the member row is deleted. `onboarding` is the only module that creates a workspace together with its first member and user.

## 5. Contract flow

`docs/api-contract.md` -> request and response schemas in `<module>.schemas.ts` -> controller and service -> tests.

- The same shapes must pass the frontend zod schemas. From the contract-test phase on, a test parses real API responses with a copy of those schemas.
- A contract change starts in the contract file. The frontend repo gets the same change in the same week (see docs/decisions.md, decision 8).

## 6. Tenancy and authorization

- One workspace per signed-in session. The session gives `userId`, `workspaceId` and `role`.
- Every read and write on workspace data is filtered by that `workspaceId`. A record from another workspace is a 404.
- Enforced twice: every repository method takes `workspaceId` as a required parameter, and the database has `workspace_id NOT NULL` with composite foreign keys, so a row cannot point at another workspace's row.
- Role checks happen in guards and in services for rules that depend on the data (for example "cannot remove the last admin").
- The guard reads the role from `members` on every request, so a role change or a removal applies at once.

## 7. Errors

- Services throw typed errors with a stable `code`. The global filter maps them to the contract shape and the right HTTP status.
- Unknown errors become 500 `internal_error` with a generic message. Details go to the log, never to the client.
- The full list of codes lives in docs/api-contract.md (closed in Phase 0).
- `AppError` may carry response headers. A 429 sets `Retry-After` and `details.retryAfterSeconds` (task 3b).

## 8. Free-tier facts that shape the design

- Free web services sleep after about 15 minutes without traffic and take around a minute to wake. `/health` is the frontend's wake-up check, so it must be fast and must never need a signed-in user.
- The disk is not kept between restarts. Never store uploads, sessions or state in files.
- The process can restart at any time. Run state, batch progress, usage counters and rate limit counters live in the database, never in memory only.
- Password hashing (scrypt, N=2^17) uses about 128 MiB per hash, so at most 2 hashes run at once. Free-tier RAM and CPU are not verified: the cost is tuned at deploy.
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
- **Rules kept in the database:** unique email (stored lowercase), a trigger for the last admin that locks the workspace row itself (`HS001`, the service has no last-admin pre-check: `cannot_modify_self` covers one admin acting alone, and the trigger decides when two admins act on each other at the same moment), a CHECK on the one-step undo columns, a counter that never goes down, and CHECKs on ranges and formats. Expiry is not stored: it is computed from `created_at` and the plan's retention, which only the code knows.
- **Limit check:** one atomic conditional `UPDATE` on the usage row in the same transaction as the creation.
- **Tokens:** invite and session tokens are 32 random bytes in base64url and stored only as SHA-256 hashes.
- **Transactions:** `DatabaseModule` also provides `TransactionRunner` (`src/database/transaction-runner.ts`). `run(work)` takes one pooled connection, runs `BEGIN`, gives `work` an opaque `Transaction` handle, commits when `work` returns, rolls back when it throws, and always releases the connection once (it discards the connection when `BEGIN` or `ROLLBACK` failed). The `BEGIN` and `COMMIT` are written in the runner, not in Drizzle's `transaction()`, which leaks the connection when `BEGIN` fails and hides the original error when `ROLLBACK` fails. Repository methods take an optional `tx` as the last parameter, after the required `workspaceId`, and call `executorOf(this.db, tx)` from `src/database/transaction.ts` to pick the plain handle or the transaction's. A handle that already ended throws. Services may inject the runner and pass the handle on, nothing more. A `run` inside a `run` throws (the runner uses `AsyncLocalStorage` only to detect this, repositories never read it), because it would silently open a second, independent transaction. Do not hash passwords or call slow services inside `work`: the transaction holds one connection of a small pool. There is no retry on writes. Behavior through the Neon pooler (transaction mode) is not verified by the tests, which use a direct Postgres. A unique violation (`23505`) is mapped to a typed error by the service. Drizzle wraps the pg error of a failed query and keeps it as `cause`, so the service reads the code with `readDatabaseErrorCode` from `src/common/errors/error-code.ts`, not `readErrorCode`. A sign-up runs workspace, member, review rules, user and session in one transaction, in that order.
- **Test database:** Postgres 18 in Docker (`docker-compose.yml`, container `hs-copilot-pg`, `127.0.0.1:5433`, `npm run db:up` and `db:down`). One container holds the dev database `hs_copilot_dev` and the test databases. `TEST_DATABASE_URL` (default: the compose database `hs_copilot_test`) must use host `localhost`, `127.0.0.1` or `::1`, must not contain "neon", and its database name must contain "test"; otherwise the harness refuses to run. The guard is `src/config/test-database-env.ts`, used by the harness only and never imported by `main.ts` or an app module. `createTestDatabase()` in `test/support/test-database.ts` makes one fresh database per test file (`<name>_<random>`), applies the migrations in `drizzle/` when there are any, offers `reset()` (truncate between tests) and drops the database on `close()`. The first connection is tried 3 times over about 2 seconds, then the test fails with a clear message that never shows the URL. Tests never use Neon. PGlite is not used. `psql` is not installed on the dev machine, so use `docker exec` for it.
- **Health ping:** `GET /health` calls `HealthRepository.ping()` (`select 1`, 3 second limit, one retry inside that limit, requests share one running ping). It is one of two repositories without `workspaceId`, because it reads no workspace data and no table. The other is `RateLimitRepository` (table `rate_limits`, keys are hashes of a scope and a client address, no tenant data). A failure or timeout is 503 `service_unavailable` with no driver text.
- **Database access:** `DatabaseModule.forRoot(config.database)` provides the `DATABASE` token (the Drizzle handle). Only repositories inject it. The pool is internal to the module and is closed in `onApplicationShutdown`. Production `DATABASE_URL` must use `sslmode=verify-full`. Tests replace the module through the `databaseModuleForTests` option of `createApp` until the Docker harness exists (2e).
- **Identity schema (2f):** `users.id` is the member id. `users` has a composite foreign key `(workspace_id, id, email)` to `members` with no cascade, so a member row cannot be deleted while its user row exists: the service deletes the user first (its sessions go with it), then the member. `users.email` is unique across all workspaces, `members` is unique per workspace only, so one email can be invited in two workspaces but can become a user in only one (the second accept is `email_taken`). `sessions` has a composite foreign key `(workspace_id, user_id)` to `users` with `ON DELETE CASCADE` and stores only the SHA-256 hash of the token, plus `created_at`, `expires_at` (sliding) and `last_used_at` (lets the service move `expires_at` at most every few minutes). `review_rules` has one row per workspace (the workspace id is the primary key). `members_invite_state` is the step 1 rule: an invited member has a token hash and an expiry and no `last_active_at`, an active member has no token hash and no expiry and may have a null `last_active_at` (the contract sets it at sign-up and accept, the service does that). Deleting a workspace cascades to every table above. The last-admin trigger (`HS001`, migration `0002_last_admin_trigger`) locks the workspace row with `FOR NO KEY UPDATE`, so two concurrent removals are serialized, and it lets the cascade of a workspace delete through. Uniqueness of `second_approver_chapters` is checked by the service, a CHECK cannot compare array elements.
- **Phase 2 tables:** `workspaces`, `users`, `members` (with invites), `sessions`, `review_rules`. `usage_counters` is deferred to Phase 4 (it needs the usage rules of open item 11). Phase 3 adds `rate_limits` (key hash, window start, count, in task 3d). Other tables come with their phase. There is no batch items table: `classifications.batch_id` and `batch_row` do the same job.
- **Insert-only repositories for sign-up (3i-1):** `WorkspaceRepository.insert`, `MemberRepository.insertActive`, `ReviewRulesRepository.insert` and `SessionRepository.insertUser` (auth owns `users`) each take `workspaceId` first (on a workspace's own insert it is the new row's primary key) and an optional `tx` last, and have no reads. The three new modules export only a thin service (`createFree`, `createFirstAdmin`, `createDefaults`), never the repository. They reach `AppModule` through `OnboardingModule` since task 3i-2.
- **Sign-up (3i-2):** `OnboardingService.signUp` hashes the password first through `AuthService.prepareCredentials`, which returns an opaque `PreparedPassword` (a nominal class, the hash sits in a `WeakMap` that only `src/modules/auth/prepared-password.ts` and `AuthService` read, so it cannot be logged, spread or serialized). It makes the ids with `IdGenerator`, reads the `Clock` once, then runs one `TransactionRunner.run`: `WorkspacesService.createFree`, `MembersService.createFirstAdmin`, `ReviewRulesService.createDefaults`, `AuthService.createAccount` (inserts the user with `SessionRepository.insertUser` and the session with `SessionService.createSession`, same transaction). The `catch` is outside `run`, so the rollback is finished before the error is mapped: only `23505` on the constraint `users_email_key`, read with `readDatabaseConstraint` (`src/common/errors/error-code.ts`, follows the cause chain with a bounded depth), becomes 409 `email_taken`. Any other database error is rethrown and stays a 500. An email that is only an invited member of another workspace can sign up (`members` is unique per workspace). The session of an incoming valid cookie is revoked after the commit, best effort, and only on success.

## 11. Decisions log

Decisions live in docs/decisions.md with a date and a reason. This file describes the result, that file explains the choices.

## 12. Sessions, cookies and rate limits (Phase 3)

- **Token and cookie:** the session token is 32 random bytes in base64url and the table stores only its SHA-256 hash. The cookie `hs_session` is `HttpOnly`, `SameSite=Lax`, `Path=/`, has no `Domain`, lasts 7 days and is `Secure` only when `NODE_ENV` is `production`. Sign-out clears it with the same attributes. No env variable controls these attributes. Helpers in `src/common/http/session-cookie.ts` read the one cookie with a small hand-written parser (no `cookie-parser`) and write or clear it. The reader accepts only a value of exactly 43 base64url characters (no unquoting, no percent-decoding), treats a header over 8192 characters as having no session, and treats a second `hs_session` as no session (a sibling subdomain could plant one, and taking the first or last would let an attacker's session reach a victim). The writer builds the `Set-Cookie` string by hand from one function for set and clear, with `Expires` from the `Clock` (Express `res.cookie` reads the system time and `res.clearCookie` drops `maxAge`, checked in express 5.3.0). Clearing sends an empty value, `Max-Age=0` and an epoch `Expires`. `Secure` is `nodeEnv === "production"`, passed in as a boolean.
- **Same-origin rewrite:** in production the frontend host rewrites `/api/*` to this API, so the cookie is first-party. A cross-site cookie is not supported.
- **Origin check:** `createOriginCheckMiddleware` in `src/common/http`, registered in `configureApp` after `enableCors` and before the content type check and the body parser. It compares `Origin` to `config.corsOrigins` by exact string match on `POST`, `PUT`, `PATCH` and `DELETE` (no wildcard, no prefix test, no normalization of the incoming value). It checks every path, unknown ones included, because it runs before routing. Missing, `null`, other, or duplicated values (Node joins two `Origin` headers with ", ") give 403 `forbidden` with the plain message `Forbidden`, which names no allowed origin and repeats nothing received. `GET`, `HEAD` and the `OPTIONS` preflight are not checked, the preflight is answered by the CORS rules. An empty `CORS_ORIGINS` list refuses every write. Requests it refuses are not counted by the rate limit.
- **Session lookup:** the `AuthGuard` hashes the cookie token and runs one query that joins `sessions`, `users`, `members` and `workspaces` (read-only, see module rule 1) and requires `expires_at > now`. It returns user id, workspace id, role, names and last-used times. A removed member has no session row, so the result is 401.
- **Sliding expiry and `lastActiveAt`:** when `last_used_at` is older than 5 minutes (time from the `Clock`), one conditional `UPDATE` moves `sessions.expires_at` to 7 days from now and sets `last_used_at`, and another sets `members.last_active_at` with the same 5 minute condition. The condition makes concurrent requests write at most once. A failed touch is logged without personal data and never fails the request. Expired session rows are removed after a session is created (sign-in, sign-up, and later accept-invite), because that is the only moment rows pile up: after the response is sent (`finish`), at most 100 rows, at most once a minute per process, skipping locked rows. A failure is logged by code only and never changes the response (task 3g-3). It is called after a successful sign-in and a successful sign-up (the sign-up controller repeats the six-line hook of sign-in, task 3l should extract a shared helper). A failed sweep also waits for the next minute.
- **Rate limits:** the `rate-limit` module keeps one row per key in `rate_limits` (SHA-256 of `<scope>:<client IP>`, window start, count) and updates it with one atomic upsert (`INSERT ... ON CONFLICT DO UPDATE`, which restarts an ended window in the same statement). Scopes: `sign-in`, `sign-up`, `reset`, `accept-invite`, each 10 per 15 minutes, every attempt counts. The key is pseudonymized, not anonymous (the IPv4 space is small enough to hash every address), so the rows count as personal data and live only for their window. Old rows are deleted after the response of a rate-limited request is sent (`finish`), at most 100 rows, at most once a minute per process, skipping locked rows, and a failure is logged by code only and never reaches the client.
- **Client address:** Express `req.ip`, with `trust proxy` set to `TRUST_PROXY_HOPS` (0 to 10, default 0: `X-Forwarded-For` is ignored). With N hops Express uses the address N proxies back from the right, so entries a client writes on the left change nothing, but a count that is too high lets a client choose its address (checked at deploy). An IPv4-mapped IPv6 address is turned into IPv4. Other IPv6 addresses are cut to their /64 prefix. A missing or invalid address goes into one shared `unknown` bucket per scope, so it still counts.
- **Counter failure:** fail closed. If the counter cannot be updated, the request is not served and the error goes to the global filter (500 now, 503 once open item 12 maps connection failures for every repository). These routes need the same database anyway, so failing open would only help an attacker who can degrade it.
- **429 before 401:** the contract says 429 is checked before 401 and before 422. The limit is a module middleware (`RateLimitModule.configure`, one middleware per route, bound to the four contract paths), not a guard. Middleware runs before every guard and pipe. It runs after the body parser, so 400 and 413 come first and those requests are not counted. `RateLimitModule` is the first import of `AppModule` (task 3g-1). `test/rate-limit.e2e-spec.ts` shows 429 before 401 with an extra guard that always answers 401. That guard is imported after the rate limit module, because `createApp` always builds `AppModule` first, so a test for the other import order cannot be built. Order independence is therefore a property of how middleware and guards run in Nest, not something a test shows for both orders.
- **Passwords:** scrypt from `node:crypto`, PHC string with the parameters inside, NFKC before hashing, at most 2 concurrent hashes. An unknown email still runs a dummy hash. A hash with older parameters is rehashed at sign-in. The cost is `PASSWORD_HASH_LOG_N` (`config.passwordHash.logN`, 10 to 18, default 17, at least 15 in production). The unknown-email dummy is random bytes at the configured cost (no hashing to build it), and a stored hash is accepted only with `ln` 10 to 18, `r=8`, `p=1`. Sign-up hashes once before its transaction (`AuthService.prepareCredentials`, an opaque `PreparedPassword`), so no slow work runs while a connection is held. Details in docs/decisions.md (2026-11-30, 2026-12-03).
