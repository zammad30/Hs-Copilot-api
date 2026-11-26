# Decisions

Two parts: what is decided (with the reason), and what is still open. Claude must not add or assume anything from the open list. When a task needs one, Claude stops and proposes options, and I choose. After I choose, the item moves to "Decided" with a date.

## Decided

| Date | Decision | Reason |
|---|---|---|
| 2026-11 | NestJS backend, REST under `/api/v1`, contract first | One source of truth, the frontend already parses every response with zod |
| 2026-11 | Separate repos: frontend, API, AI service | Clear ownership, separate deploys, free tiers |
| 2026-11 | Free tiers only, no AWS | Portfolio project with zero running cost |
| 2026-11 | I do all git and GitHub work. Claude never runs git writes or `gh` | Control over history, no accidental pushes. Enforced by deny rules and a hook |
| 2026-11-26 | Node 22.22.3, `.nvmrc` and `engines` set, `engine-strict=true` | It is the Nest 12 CLI minimum and what runs on this machine. Node 22 is in Maintenance LTS (security fixes to 30 Apr 2027). Revisit a move to Node 24 at the deploy phase |
| 2026-11-26 | Nest 12 defaults: ESM, Vitest, oxlint, Prettier | Vitest matches the frontend. oxlint kept: it works type-aware and we add the rules we need. No real reason to switch to ESLint |
| 2026-11-26 | TypeScript 6.0.3 | Same as the frontend |
| 2026-11-26 | `@types/node` ^22 (not 24) | Types must match the runtime |
| 2026-11-26 | Remove `@nestjs/mau` and the `deploy` script | They are for NestJS's AWS deploy tool. We use no AWS. All 5 `npm audit` findings came from this package |
| 2026-11-26 | npm 11 for installs | npm 10.9.8 crashed on this project's install (`edgesOut` error). The lockfile was made with npm 11 |
| 2026-11-26 | Extra strict tsconfig: `noUncheckedIndexedAccess`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch` | Catch bugs early. `exactOptionalPropertyTypes` left off: it fights zod and Nest types |
| 2026-11-26 | `npm run lint` also runs `scripts/check-rules.mjs` | Enforces no suppression comments, no enums, no `export *`, no long dash. oxlint cannot check these |
| 2026-11-26 | `npm run check` = typecheck + lint + format:check + test + test:e2e + build | One gate. `format:check` proves Claude formatted its changed files |
| 2026-11-26 | Branch `dev` is the working branch | Chosen when the repo was created |
| 2026-11-26 | Module structure and coding rules: CLAUDE.md, docs/architecture.md, docs/workflow.md | Decision 7 below, closed |

## Open (do not assume, do not add)

Notes are facts checked in Nov 2026 and my current lean. They are not decisions.

### 1. Database and ORM (Phase 2)
- Lean: Postgres on a free host, with Prisma.
- Neon free: scale to zero after 5 minutes of idle, no credit card. Storage per project: sources disagree (0.5 GB or 1 GB). Check your own Neon console before relying on a number.
- Render free Postgres expires after about 30 days. Not a good home.
- Prisma 7 is the stable line, Prisma 8 is a release candidate. Prisma needs a driver adapter and a generated client folder.
- Free web host and free database both sleep. Plan for slow first requests.

### 2. Validation and reuse of the frontend zod schemas (Phase 1 or 3)
- Options: copy the frontend zod schemas, a zod adapter for Nest, Nest 12's built-in Standard Schema validation (zod 4 supports that standard), or class-validator.
- Lean: zod 4 with the same syntax as the frontend. Verify the Nest 12 Standard Schema support before choosing.

### 3. Auth (Phase 3)
- httpOnly cookie session or a JWT in a cookie. Frontend (Vercel) and backend are on different sites, so third-party cookies may be blocked.
- Consider a Vercel rewrite so `/api` looks same-origin. Also CSRF, password hashing, rate limiting, and password reset email on a free plan (or a clear demo-mode fallback).

### 4. How agent runs execute (Phase 8)
- Database-backed run state, NestJS calls FastAPI, timeouts, cold starts, no Redis if possible. Needs a `failed` state in the contract (see Phase 0).

### 5. Batch processing without a queue (Phase 6)
- Database-backed rows, work resumed on demand. CSV upload limits and parser choice.

### 6. Tariff data (Phase 7)
- Sources so far: US HTS from USITC (public domain), UK Trade Tariff API (Open Government Licence).
- Only destinations with a verified source return real codes. The rest stay sample.
- Not checked yet: CBP CROSS rulings, EU and WCO licences.

### 7. Module structure and coding rules
- Closed. See CLAUDE.md and docs/architecture.md.

### 8. Keeping the contract in sync across repos
- Options: one copy plus a rule to update both together, plus contract tests that parse API responses with the frontend schemas.

### 9. Demo plan switch
- How a deployed demo can switch plans safely without a public mock endpoint.

### 10. Seed data and test strategy
- Test tools are decided: Vitest, supertest e2e, contract tests. Seed data approach is open (Phase 2).
