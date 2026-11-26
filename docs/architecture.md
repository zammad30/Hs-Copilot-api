# Architecture

This document explains how the backend is organized and why. If code and this file disagree, tell me and we fix one of them in the same task.

## 1. The big picture

```
Browser (React on Vercel)
   |  HTTPS, JSON, cookies          [contract: docs/api-contract.md]
   v
NestJS API (this repo, free web host)
   |-- database (Phase 2, chosen in docs/decisions.md)
   |-- AI service (FastAPI, separate repo, Phase 8, service-to-service secret)
```

The frontend never talks to the database or the AI service directly.

## 2. Request flow (what happens to one request)

| Step | Nest part | Job |
|---|---|---|
| 1 | Middleware | Request id, size limits, cookies |
| 2 | Guard | Is the user signed in? Does the role allow this route? |
| 3 | Interceptor (before) | Logging, timing |
| 4 | Pipe | Validate and convert body, query, params with a schema |
| 5 | Controller | Hand the clean input to the service |
| 6 | Service | Business rules, plan limits, state transitions, database calls |
| 7 | Interceptor (after) | Shape the response if needed |
| 8 | Exception filter | If anything threw, turn it into `{ error: { code, message, details? } }` |

Rule of thumb: guards say yes or no, pipes clean input, services decide, the filter reports errors. Nothing else.

## 3. Folder layout

Grows phase by phase. Do not create folders before a task needs them.

```
src/
  main.ts                 bootstrap: global prefix /api/v1, CORS, filter, shutdown hooks
  app.module.ts           root module, imports feature modules
  app.factory.ts          createApp(config): the one way to build the app (main.ts and e2e tests both use it)
  app.setup.ts            configureApp(app, config): prefix, parsers, CORS, filter, pipe (called by createApp)
  config/                 env schema, loadEnv, frozen AppConfig, APP_CONFIG provider (AppConfigModule), CORS origin parsing
  common/
    errors/               AppError and typed errors with a stable code
    filters/              global exception filter (contract error shape)
    guards/               auth guard, roles guard
    pipes/                schema validation pipe, strictObject helper, issue mapping
    interceptors/         logging
    decorators/           @Public, @Roles, @CurrentUser
    http/                 middleware (request id, no-store, JSON content type), pagination helpers, list response builder
  database/               Phase 2: connection, migrations, repositories base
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
test/                     e2e tests (supertest) and contract tests
scripts/                  repo tools (check-rules, seed later)
docs/                     this folder
```

## 4. Module rules

1. A module owns its data and its routes. Other modules ask it through its exported service, never through its tables or files.
2. Allowed direction of dependencies (top may use bottom):
   `classifications, batches, export` -> `workspaces (plan, limits, usage)`, `review-rules`, `members` -> `auth` -> `common`, `config`, `database`.
   `agent-runs` is used by `classifications` and `batches`. `tariff` is used by `classifications`.
3. If two modules need the same logic, move it down (a shared provider in a lower module or `common`), never sideways.
4. Controllers: parse, call, return. Services: decide. Repositories (Phase 2): talk to the database only.
5. Every module has a test file for its service rules and an e2e file for its routes.

## 5. Contract flow

`docs/api-contract.md` -> request and response schemas in `<module>.schemas.ts` -> controller and service -> tests.

- The same shapes must pass the frontend zod schemas. From the contract-test phase on, a test parses real API responses with a copy of those schemas.
- A contract change starts in the contract file. The frontend repo gets the same change in the same week (see docs/decisions.md, decision 8).

## 6. Tenancy and authorization

- One workspace per signed-in session. The session gives `userId`, `workspaceId` and `role`.
- Every read and write on workspace data is filtered by that `workspaceId`. A record from another workspace is a 404.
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
- The free database may also scale to zero. The first query after idle can be slower. Keep connection handling tolerant (retry once, short timeouts).

## 9. ESM notes (Nest 12 default)

- `"type": "module"`. Relative imports end in `.js`, even in `.ts` files.
- No `__dirname` or `require`. Use `import.meta.url` with `node:url` when a path is needed.
- `start:prod` runs `node dist/main`.
- Vitest runs the tests. Use `vi.fn()` and `vi.spyOn()`.

## 10. Decisions log

Decisions live in docs/decisions.md with a date and a reason. This file describes the result, that file explains the choices.
