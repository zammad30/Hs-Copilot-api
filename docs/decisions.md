# Decisions

Two parts: what is decided (with the reason), and what is still open. Claude must not add or assume anything from the open list. When a task needs one, Claude stops and proposes options, and I choose. After I choose, the item moves to "Decided" with a date.

## Decided

| Date       | Decision                                                                                                                                                                                                                                                                                   | Reason                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11    | NestJS backend, REST under `/api/v1`, contract first                                                                                                                                                                                                                                       | One source of truth, the frontend already parses every response with zod                                                                                                  |
| 2026-11    | Separate repos: frontend, API, AI service                                                                                                                                                                                                                                                  | Clear ownership, separate deploys, free tiers                                                                                                                             |
| 2026-11    | Free tiers only, no AWS                                                                                                                                                                                                                                                                    | Portfolio project with zero running cost                                                                                                                                  |
| 2026-11    | I do all git and GitHub work. Claude never runs git writes or `gh`                                                                                                                                                                                                                         | Control over history, no accidental pushes. Enforced by deny rules and a hook                                                                                             |
| 2026-11-26 | Node 22.22.3, `.nvmrc` and `engines` set, `engine-strict=true`                                                                                                                                                                                                                             | It is the Nest 12 CLI minimum and what runs on this machine. Node 22 is in Maintenance LTS (security fixes to 30 Apr 2027). Revisit a move to Node 24 at the deploy phase |
| 2026-11-26 | Nest 12 defaults: ESM, Vitest, oxlint, Prettier                                                                                                                                                                                                                                            | Vitest matches the frontend. oxlint kept: it works type-aware and we add the rules we need. No real reason to switch to ESLint                                            |
| 2026-11-26 | TypeScript 6.0.3                                                                                                                                                                                                                                                                           | Same as the frontend                                                                                                                                                      |
| 2026-11-26 | `@types/node` ^22 (not 24)                                                                                                                                                                                                                                                                 | Types must match the runtime                                                                                                                                              |
| 2026-11-26 | Remove `@nestjs/mau` and the `deploy` script                                                                                                                                                                                                                                               | They are for NestJS's AWS deploy tool. We use no AWS. All 5 `npm audit` findings came from this package                                                                   |
| 2026-11-26 | npm 11 for installs                                                                                                                                                                                                                                                                        | npm 10.9.8 crashed on this project's install (`edgesOut` error). The lockfile was made with npm 11                                                                        |
| 2026-11-26 | Extra strict tsconfig: `noUncheckedIndexedAccess`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`                                                                                                                                                                 | Catch bugs early. `exactOptionalPropertyTypes` left off: it fights zod and Nest types                                                                                     |
| 2026-11-26 | `npm run lint` also runs `scripts/check-rules.mjs`                                                                                                                                                                                                                                         | Enforces no suppression comments, no enums, no `export *`, no long dash. oxlint cannot check these                                                                        |
| 2026-11-26 | `npm run check` = typecheck + lint + format:check + test + test:e2e + build                                                                                                                                                                                                                | One gate. `format:check` proves Claude formatted its changed files                                                                                                        |
| 2026-11-26 | Branch `dev` is the working branch                                                                                                                                                                                                                                                         | Chosen when the repo was created                                                                                                                                          |
| 2026-11-26 | Module structure and coding rules: CLAUDE.md, docs/architecture.md, docs/workflow.md                                                                                                                                                                                                       | Decision 7 below, closed                                                                                                                                                  |
| 2026-11-26 | Contract version 1 closes the Phase 0 gaps (docs/phase-0-contract-gaps.md). The same file lives in both repos, with a version line                                                                                                                                                         | Part of open item 8                                                                                                                                                       |
| 2026-11-26 | Unknown fields in a request body get 422                                                                                                                                                                                                                                                   | Catches typos and attempts such as `{plan: "team"}` on `PATCH /workspace`                                                                                                 |
| 2026-11-26 | `/health` pings the database from Phase 2 and returns 503 if it is down                                                                                                                                                                                                                    | The waking screen must not vanish while the free database still sleeps                                                                                                    |
| 2026-11-26 | Password reset is demo mode: always `{ok:true}`, no email, no confirm endpoint                                                                                                                                                                                                             | No email provider on a free tier                                                                                                                                          |
| 2026-11-26 | Invites use a single-use token link and `POST /auth/accept-invite`. The token is returned once as `Member.inviteToken`                                                                                                                                                                     | Matching on email alone would let anyone who knows an address join                                                                                                        |
| 2026-11-26 | Validation: zod ^4 (v4 syntax) through Nest 12's `StandardSchemaValidationPipe`. Unknown fields use the `strictObject` helper in `src/common/pipes` | Built into Nest, no adapter or class-validator. Same syntax as the frontend |
| 2026-11-26 | Error code `file_too_large` renamed to `payload_too_large` (413, JSON body over 100 KB or upload over 5 MB). Non-JSON content type on a body request gives 400 `bad_request` (contract version 2) | One code for both limits. The wrong content type would otherwise end as a confusing 422 |
| 2026-11-27 | Env config: zod schema in `src/config`, `loadEnv` returns a frozen `AppConfig`, startup fails with one error that names variables and rules but never values. `.env` is loaded with `process.loadEnvFile()` only when `NODE_ENV` is unset or `development`. In production `CORS_ORIGINS` must be non-empty and https only. Set `NODE_ENV=production` on the host | Fail fast with a clear message. A secret placed in the wrong variable must not reach a log |
| 2026-11-27 | `createApp(config)` in `src/app.factory.ts` is the only way to build the app. A final middleware answers unknown paths outside `/api/v1` with the 404 JSON error. `X-Powered-By` is off | Nest only handles unknown paths under the global prefix. Tests must run the production setup |
| 2026-11-26 | Role matrix: analyst creates only, reviewer and admin decide and delete, admin only for members, rules and workspace                                                                                                                                                                       | Enforced on the server. The UI follows later                                                                                                                              |
| 2026-11-26 | Placeholders (`suggestedCode ""`, `confidence 0`, empty arrays, `status pending`) while an agent run works, plus optional `Classification.agentRunId`                                                                                                                                      | Keeps the required fields and the frontend schema unchanged                                                                                                               |
| 2026-11-26 | Second approver: plan gate only, flow later                                                                                                                                                                                                                                                | Not defined yet, nothing depends on it                                                                                                                                    |
| 2026-11-26 | Agent run step state `failed`, `AgentRun.error` and `POST /agent-runs/:id/retry`                                                                                                                                                                                                           | A run can fail when the AI service is down. A retry uses no quota                                                                                                         |
| 2026-11-26 | A batch CSV with a bad row is rejected whole with 422 `invalid_csv`. The UI uploads a cleaned file without empty-description rows                                                                                                                                                          | Nothing is created and no usage is used                                                                                                                                   |
| 2026-11-26 | `Batch.failed` count. A batch is complete when `classified + failed = total`                                                                                                                                                                                                               | A failed row must not block completion                                                                                                                                    |
| 2026-11-26 | Frontend facts win over the gap defaults: max `pageSize` 500, default 20, batch limits 5 MB, 500 rows and 1000 characters, mapping `{description, sku?, material?}`, `requireReviewBelow` default 80, sort `updatedAt`, `createdAt`, `confidence`, dotted codes, sign-up password 8 to 128 | The frontend is finished and parses every response with zod                                                                                                               |
| 2026-11-26 | `Classification.sku?` (max 100), set only by batch upload. `method_not_allowed` dropped. No `GET /batches` and no `confidenceBand` (later)                                                                                                                                                 | Smallest contract that the UI needs                                                                                                                                       |

## Open (do not assume, do not add)

Notes are facts checked in Nov 2026 and my current lean. They are not decisions.

### 1. Database and ORM (Phase 2)

- Lean: Postgres on a free host, with Prisma.
- Neon free: scale to zero after 5 minutes of idle, no credit card. Storage per project: sources disagree (0.5 GB or 1 GB). Check your own Neon console before relying on a number.
- Render free Postgres expires after about 30 days. Not a good home.
- Prisma 7 is the stable line, Prisma 8 is a release candidate. Prisma needs a driver adapter and a generated client folder.
- Free web host and free database both sleep. Plan for slow first requests.

### 2. Validation and reuse of the frontend zod schemas

- Closed. zod ^4 through Nest 12's built-in `StandardSchemaValidationPipe`. See Decided.

### 3. Auth (Phase 3)

- httpOnly cookie session or a JWT in a cookie. Frontend (Vercel) and backend are on different sites, so third-party cookies may be blocked.
- Consider a Vercel rewrite so `/api` looks same-origin. Also CSRF, password hashing and rate limiting. Password reset is decided (demo mode).
- The contract (version 1) holds provisional cookie, Origin check and rate limit text. It is a target and this item stays open until Phase 3.

### 4. How agent runs execute (Phase 8)

- Database-backed run state, NestJS calls FastAPI, timeouts, cold starts, no Redis if possible. The `failed` state, error object and retry endpoint are now in the contract (version 1).

### 5. Batch processing without a queue (Phase 6)

- Database-backed rows, work resumed on demand. CSV upload limits and parser choice.

### 6. Tariff data (Phase 7)

- Sources so far: US HTS from USITC (public domain), UK Trade Tariff API (Open Government Licence).
- Only destinations with a verified source return real codes. The rest stay sample.
- Not checked yet: CBP CROSS rulings, EU and WCO licences.

### 7. Module structure and coding rules

- Closed. See CLAUDE.md and docs/architecture.md.

### 8. Keeping the contract in sync across repos

- Done: one identical file per repo with a version line (see Decided). Still open: the contract tests.
- Options: one copy plus a rule to update both together, plus contract tests that parse API responses with the frontend schemas.

### 9. Demo plan switch

- How a deployed demo can switch plans safely without a public mock endpoint.

### 10. Seed data and test strategy

- Test tools are decided: Vitest, supertest e2e, contract tests. Seed data approach is open (Phase 2).
