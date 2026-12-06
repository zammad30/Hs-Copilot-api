# Development workflow

One small task at a time. Never more than one module or one concern per task.

## Per-task loop

1. **Brief.** Run `/plan-module <slug>` (or describe the task). Claude reads CLAUDE.md, the contract and the code, then writes a plan. No code, no file changes.
2. **Understand.** I read the plan: endpoints, schemas, rules, errors, tests, new dependencies, open questions. I answer questions and approve.
3. **Contract first.** If the contract needs a change, that is its own step: update docs/api-contract.md, then continue.
4. **Implement** in this order: schemas -> service rules -> controller and module -> tests.
5. **Check.** `/check` runs `npm run check` through PowerShell. It must pass.
6. **Audit.** `/check-architecture` and `/check-contract <slug>` report problems. Claude fixes only what the task caused.
7. **Review and commit.** I review the diff and commit. Claude ends with a suggested Conventional Commit message.

## Definition of Done (every task)

- [ ] Matches docs/api-contract.md exactly (paths, status codes, field names, error codes). Deviations listed.
- [ ] Authorization enforced on the server for every route (guard or explicit public marker).
- [ ] Every input validated at the boundary. Every response built from a schema or mapper.
- [ ] Workspace isolation tested (another workspace gets 404).
- [ ] Tests: success, validation error, unauthenticated, wrong role, not found, and each business rule.
- [ ] `npm run check` passes in PowerShell.
- [ ] No new dependency, config change or unrelated file change that I did not approve.
- [ ] No secret in code, logs or responses. No `.env` read.
- [ ] No suppression comments, no `any`, no long dash.
- [ ] Docs updated if a rule or structure changed (architecture, decisions).

## Phases

| Phase | Work                                                                                               | Status                    |
| ----- | -------------------------------------------------------------------------------------------------- | ------------------------- |
| 0     | Contract review: close the gaps in docs/api-contract.md                                            | done (contract version 3) |
| 1     | Foundation: CLAUDE.md, docs, commands, tooling, health, prefix, CORS, error filter, env validation | done                      |
| 2     | Database, migrations, identity tables                                                              | done                      |
| 3     | Auth, sessions, roles, members, plans catalog, seed                                                | done                      |
| 4     | Workspace endpoints, plan limits, usage, expiry                                                    | done                      |
| 5     | Classifications, decisions, audit trail, review rules                                              | done                      |
| 6     | Batches and export                                                                                 | done (6a, 6b and 6c)      |
| 7     | Tariff data ingestion, code and path validation                                                    | 7a and 7b done (US_HTS)   |
| 8     | Agent runs, FastAPI connection                                                                     |                           |
| 9     | Switch the frontend to the real API, deploy backend, then frontend                                 |                           |

Phase 9 starts with docs/deploy-checklist.md: everything the docs mark as not verified until deploy.

### Phase 2 tasks

Each task is planned first, and I approve every new dependency one by one at its task.

| Task | Work                                                                                                                        |
| ---- | --------------------------------------------------------------------------------------------------------------------------- |
| 2a   | Docs only: decisions, architecture, CLAUDE.md, contract version 3                                                           |
| 2b   | Config refactor: `AppConfigModule.forRoot(config)`, global, no env reads outside `src/main.ts` and `src/config`             |
| 2c   | `DatabaseModule` (global), `database` config slice, `/health` database ping. Dependencies: `drizzle-orm`, `pg`, `@types/pg` |
| 2d   | Migration tooling in `drizzle/`, `db:generate` and `db:migrate`. Dependency: `drizzle-kit`                                  |
| 2e   | Docker test database, `TEST_DATABASE_URL` guard, e2e harness                                                                |
| 2f   | Identity tables migration, `IdGenerator`, database rules and their tests (done)                                             |

The first `npm run db:migrate` on the Docker dev database worked (3 migrations).

### Phase 3 tasks

Each task is planned first. No new dependency is expected in Phase 3. The one new config variable is `TRUST_PROXY_HOPS` (task 3d).

| Task | Work                                                                                                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3a   | Docs only: contract version 4, decisions, architecture, workflow, CLAUDE.md                                                                                                                                                    |
| 3b   | Plumbing: `Clock`, `TransactionRunner`, `AppError` headers and `Retry-After` in the filter                                                                                                                                     |
| 3b2  | Rule `database-imports` in `scripts/check-rules.mjs` (only repositories import the database), and `docs/deploy-checklist.md`                                                                                                   |
| 3c   | `PasswordHasher` (scrypt, PHC string, NFKC, at most 2 at once). No routes                                                                                                                                                      |
| 3d   | Rate limit (done): migration, `RateLimitModule` with a middleware per route (so "429 before 401" does not depend on `APP_GUARD` order, shown by an e2e test, see architecture section 12), 429 e2e, `TRUST_PROXY_HOPS`, `ClockModule`. `RateLimitModule` joined `AppModule` in 3g-1 |
| 3e   | Origin check and cookie reader and writer (done). Every e2e write request needs `Origin`: use `testRequest(app)` from `test/support/test-request.ts`                                                                            |
| 3f-1 | Session core: session lookup and touch, one `AuthGuard` with a pure role check, `@Roles`, `@CurrentUser`, `POST /auth/sign-out`, signed-in test helper                                                                          |
| 3f-2 | `me` module: `GET` and `PATCH /me`                                                                                                                                                                                             |
| 3g-1 | `RateLimitModule` first in `AppModule`, `POST /auth/reset` (`AuthService.requestPasswordReset`, no repository), shared `emailSchema`, test apps default to `PASSWORD_HASH_LOG_N=10`. The fake sign-in route stays until 3g-2 |
| 3g-2 | `POST /auth/sign-in`: email lookup, session creation, rehash, delete of the session of an incoming cookie, removes the fake sign-in route and the fake reset. |
| 3g-3 | Sweep of expired sessions: `SessionRepository.deleteExpired`, `SessionService.sweepExpiredIfDue` (once a minute per process, 100 rows, after the response), called after a successful sign-in only |
| 3h   | `plans` module, `GET /plans` (done)                                                                                                                                                                                            |
| 3i-1 | Insert-only repositories and thin exported services of `workspaces`, `members` and `review-rules`, plus `SessionRepository.insertUser`, tested against the real database. No route (done)                                      |
| 3i-2 | Opaque password handle and `AuthService` additions, `readDatabaseConstraint`, `onboarding` module, `POST /auth/sign-up`, test-support edits (done)                                                                              |
| 3j-1 | `GET /members` (done): pagination helpers, `MemberRepository.listPage` and `count`, name sort with the "C" collation, Member response mapper                                                                                   |
| 3j-2 | `PATCH /members/:id` (done): `isUuidV4` (malformed id gives 404, checked in the service, no id pipe), `findById` with row lock, `updateRole`, HS001 to `last_admin`, deterministic concurrent demote test                    |
| 3j-3 | `DELETE /members/:id` (done, 3j is done): `SessionRepository.deleteUser`, `AuthService.deleteUserAndSessions`, `MembersModule` imports `AuthModule`, rollback and concurrent delete tests                                       |
| 3k-1 | Invite plumbing (done, no route): token helpers moved to `src/common/tokens`, `TokenGenerator`, `PlanLimitReachedError`, `MemberRepository` invite methods (`lockWorkspacePlan`, `findInvitedByEmailForUpdate`, `findByEmail`, `countSeats`, `insertInvited`, `reissueInvite`). Settles the order: members is below workspaces |
| 3k-2 | `POST /members/invite` (done, 3k is done): seat check under the workspace lock, token, resend, concurrency tests                                                                                                               |
| 3l-1 | Shared session response helper (done): `attachSession` in `src/common/http`, used by sign-in and sign-up, no behavior change                                                                                                   |
| 3l-2 | `POST /auth/accept-invite` (done, 3l is done): token-keyed lookup, unlocked pre-check before hashing, member row lock, `email_taken` rollback, concurrency tests                                                               |
| 3m   | Seed script (done, Phase 3 is done): `npm run db:seed`, demo workspace with 4 active members and 1 invited, run by hand against Neon with the direct URL                                                                      |

### Phase 4 tasks

Each task is planned first. No new dependency is expected. The one new table is `usage_counters` (task 4b, one migration generated with drizzle-kit, no custom SQL).

| Task | Work                                                                                                                                                                                                                         |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4a   | Docs only (done): contract clarifications (still version 4), decisions (open items 9 and 11 closed), this table, the plan-switch row in `docs/deploy-checklist.md`                                                                  |
| 4b   | (done) `usage_counters` table and migration, `UsageRepository.read`, pure period helpers (period key, `periodEnd`), tests. No route                                                                                                |
| 4c   | (done) `MembersService.countSeats` and `GET /workspace` (limits and usage, any role)                                                                                                                                                |
| 4d   | (done, Phase 4 is done) `PATCH /workspace` (admin only, empty body is a 200 no-op, no `FOR UPDATE` on `workspaces`) and three concurrency tests: PATCH vs invite, PATCH vs accept-invite, plan change by SQL vs invite                                |

Moved to Phase 5, where they get their first caller: `consume` (the atomic conditional `UPDATE` of a usage counter, with the creation of a classification) and the expiry helpers (`expiresAt`, the expiring window). The demo plan switch needs no task: it is a documented SQL row in the deploy checklist (decisions, 2026-12-04).

### Phase 5 tasks

Each task is planned first. No new dependency is expected. One migration (`classifications`) comes in 5b, with no custom SQL. Stub data stays `isSample: true` until Phase 7 and Phase 8.

| Task | Work                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5a   | (done) Contract clarifications (still version 4), decisions, this table, `GET` and `PUT /review-rules`, `WorkspacesService.getPlanLimits`, the edge `review-rules` to `workspaces`                                                                       |
| 5b   | (done) Foundation, no route: migration (`classifications`, `classification_audit_entries`, `agent_runs`), `src/common/hs-code`, expiry helpers, pure decision rules, usage consume with race tests, sample `tariff` module, stub `ClassificationEngine`, repositories |
| 5c   | (done) `POST /classifications`, `GET /classifications/:id`, `GET /agent-runs/:id`, consume in the creation transaction, `plan_limit_reached`, cleanup of expired records after write requests                                                            |
| 5d   | (done) `GET /classifications` (filters, sort, search, `expiring`, paging) and `DELETE /classifications/:id`                                                                                                                                              |
| 5e   | (done, Phase 5 is done) `POST /classifications/:id/decision` (reviewer and admin, one transaction with the row lock) with three concurrency tests, the seed extension (8 sample classifications as a second step that also tops up a seeded database), docs closing Phase 5                                                                                               |

### Phase 7 tasks

Each task is planned first. No new dependency. Two migrations come in 7a (`tariff_tables`, generated with drizzle-kit, and `tariff_search_index`, custom SQL). Only `US_HTS` gets real data, the other five destinations stay sample. I download the USITC JSON file myself into the git-ignored `data/` folder and run `db:migrate` and `db:tariff-import` myself. In PowerShell the import runs as `npm run build`, then `node dist/modules/tariff/tariff-import.main.js --jurisdiction US_HTS --file <path> --edition "<label>"`, because `npm run db:tariff-import -- --flags` loses its flags in PowerShell.

| Task | Work                                                                                                                                                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7a   | (done) Tables `tariff_editions` and `tariff_lines`, `TariffRepository`, pure USITC parser with a small fixture, `db:tariff-import` (guard, command, context, one transaction, idempotent by checksum), the exact-path exemption of `tariff-import.context.ts` in the import rule, `data/` in `.gitignore` |
| 7b   | (done) Async `TariffService` (leaf code check for every decision that carries a code, path resolver, full-text search), `isSample` rules, the stub engine on the real tariff, wiring in create, decisions, batches and the seed, contract clarifications (Destinations, path, evidence)                    |
| 7c   | Not planned yet: the run on Neon (by hand), the deploy-checklist rows, chapter titles from the USITC source if the file has them, the evaluation summary `htsSnapshot`                                                                                                                              |

### Phase 6 tasks

Each task is planned first. No new dependency. One migration (`0006_batches`) comes in 6a, generated with drizzle-kit, no custom SQL.

| Task | Work                                                                                                                                                                                                                                                                                                  |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6a   | (done) Migration (`batches`, `classifications.batch_id` and `batch_row`), `UsageService.assertBatchUploadAllowed` and `consumeBatch` with race tests, the pure CSV parser and mapping checks, the multipart plumbing, `POST /batches` (batch, placeholder records, not-started runs, usage last), `GET /batches/:id`, `GET /batches/:id/items` |
| 6b   | (done) `BatchProcessor` and the after-response kicks (upload, resume, GET), pause, resume, bulk approve, the failed count for a pending row that is deleted or expires, the cleanup of empty batches, the concurrency tests                                                                          |
| 6c   | (done, Phase 6 is done) `GET /export/classifications` (CSV writer, formula guard, chunked stream, truncation header, CORS exposed headers), the two Phase 5 tidy items (`SessionRepository.deleteExpired` limit, shared `toPlanId`), docs closing Phase 6                                                                      |

Phase 5 tidy (leftovers found while building). Done in task 6c: `SessionRepository.deleteExpired` now picks its ids once with a materialized CTE (it can no longer delete more rows than its limit, test in `test/session-sweep.e2e-spec.ts`), and `members.service.ts` and `workspaces.service.ts` use the shared `requirePlanId` of `src/common/plans/plan-id.ts` instead of private copies. Still open, each its own small task:

- The cleanup of expired classifications has one timestamp per process, so a busy process cleans one workspace per minute. Reads hide expired records anyway. A timestamp per workspace is the change if that is ever too slow.
- The seed top up of the sample classifications (task 5e) counts the workspace's classifications and writes in separate steps with no lock, so two `db:seed` runs at the same moment could both write the samples. It is a manual command. A lock on the workspace row would close it if it ever matters.

Build order that is not part of the contract: `GET` and `PATCH /workspace` are built in Phase 4 together with usage. `GET` and `PUT /review-rules` are built in Phase 5. Sign-up only inserts the default review rules row.

## Git (I do all of it)

- Claude never runs git write commands or `gh`. Read-only `git status`, `git diff`, `git log` are fine.
- Working branch: `dev`. One commit per completed, checked unit.
- Conventional Commits: `feat(members): ...`, `fix(auth): ...`, `docs: ...`, `chore: ...`, `test(batches): ...`.
- The commit message suggestion is the last thing Claude writes in a task.

## Commands (Claude Code slash commands)

- `/plan-module <slug>`: plan only, no code.
- `/check`: run the full check in PowerShell and report.
- `/check-architecture`: audit the code against CLAUDE.md and docs/architecture.md.
- `/check-contract <slug>`: compare one module with docs/api-contract.md.

## Running things on Windows

`npm run check` needs the Docker test database. Start Docker Desktop and run `npm run db:up` first (it waits until the database is healthy). `npm run db:down` stops it and keeps the data. Without the database, the tests that use it fail with "Test database is not reachable". To remove the data too, run `docker compose down -v`.

Generate a migration in PowerShell with `npx drizzle-kit generate --name=<name>` (a hand-written one: `npx drizzle-kit generate --custom --name=<name>`). Run `npx drizzle-kit generate` once more afterwards: it must say there are no schema changes.

Run npm scripts in PowerShell, not Claude Code's bash shell. `npm run check` is the one gate.

## Run locally with the frontend

Names only, no secrets. Run each command by hand in PowerShell from the repo root.

1. Start Postgres: `npm run db:up` (container `hs-copilot-pg`, `127.0.0.1:5433`, dev database `hs_copilot_dev`).
2. Local `.env` (git-ignored, never committed): set `DATABASE_URL` and `DATABASE_DIRECT_URL` to the dev database, `CORS_ORIGINS=http://localhost:5173` (the frontend dev server origin, exact string, no trailing slash) and `SEED_PASSWORD` (8 to 128 characters, a throwaway). Leave `NODE_ENV` unset or `development`. An empty `CORS_ORIGINS` refuses every POST, PUT, PATCH and DELETE with 403, so sign-in fails until it is set.
3. Migrate: `npm run db:migrate`.
4. Seed: `npm run db:seed` (demo workspace, 4 active users, 1 invite, 8 sample classifications). A second run changes nothing.
5. Tariff data (optional, only for real US HTS search): `npm run build`, then `node dist/modules/tariff/tariff-import.main.js --jurisdiction US_HTS --file data/<file>.json --edition "<label>"`. Without it every destination is sample data.
6. Start the API: `npm run start:dev`. It listens on `http://localhost:3000/api/v1` (`PORT` changes it). Check `GET /api/v1/health`.

Seeded sign-in emails (all share `SEED_PASSWORD`): `alex.morgan@hs-copilot.test` (admin), `mina.patel@hs-copilot.test` (reviewer), `jordan.lee@hs-copilot.test` (analyst), `sam.rivera@hs-copilot.test` (admin). `taylor.kim@hs-copilot.test` is only invited and cannot sign in.

Frontend dev server on `http://localhost:5173` with a proxy of `/api` to `http://localhost:3000`:

- The browser sends `Origin: http://localhost:5173` on every non-GET request and the proxy passes it on unchanged (do not rewrite it). It must equal an entry of `CORS_ORIGINS` exactly, otherwise 403 `forbidden`.
- The cookie `hs_session` is `HttpOnly`, `SameSite=Lax`, `Path=/` and has no `Secure` flag outside production, so it works over plain `http://localhost`. Through the proxy it is first-party. Do not set `NODE_ENV=production` locally (it needs https origins and `sslmode=verify-full`).
- Calling `http://localhost:3000` directly from the page instead of the proxy also works (same site, different port) but needs `credentials: "include"` and CORS, and `Retry-After` is readable only then because of the CORS exposed headers.
- Check in this order: sign in, `GET /api/v1/me`, then one POST (for example a classification).
