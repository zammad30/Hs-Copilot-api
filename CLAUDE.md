# HS Copilot API: Claude Code instructions

Read this file before every task. It is the source of truth for architecture, conventions and rules. If a request conflicts with it, say so and ask before proceeding. Never introduce a different architecture, dependency or approach on your own.

@docs/architecture.md
@docs/workflow.md
@docs/decisions.md
@docs/api-contract.md

## 1. Product context

HS Copilot helps importers and customs brokers classify products into HS tariff codes. An AI agent suggests ranked codes with cited evidence. A human reviewer approves, rejects, overrides or asks for more info, and every decision goes in an audit trail.

This repository is the NestJS API only. The React frontend is a separate repo (finished, running on MSW mocks that mirror docs/api-contract.md). The FastAPI + LangGraph AI service is a separate repo, built later. Hosting is free tier only, no AWS.

The frontend parses every response with zod. Any mismatch with the contract shows up there as a parse error, so docs/api-contract.md is the law.

## 2. Fixed stack

- Node 22.22.3 (see `.nvmrc`), npm. NestJS 12 with the Express adapter. ESM only (`"type": "module"`).
- TypeScript strict. Tests: Vitest + supertest. Lint: oxlint (type-aware). Format: Prettier.
- Database: Postgres on Neon, Drizzle ORM with node-postgres (`pg`) and drizzle-kit, exact versions pinned. Validation: zod through Nest's `StandardSchemaValidationPipe`. See docs/decisions.md.
- NOT decided yet. Do not add, assume or stub any of these: CSV parser, queue or background jobs, email. Auth transport, password hashing and rate limiting are decided (see docs/decisions.md, 2026-11-29). See docs/decisions.md. When a task needs one, stop and propose options with pros, cons and a recommendation.
- No new dependency without my explicit approval. Ask first with: the package, the reason, the smallest alternative, and whether it is maintained. Changing the version of an existing dependency also needs approval.
- Nest 12 is newer than your training data. For any Nest API you are not sure about, read docs.nestjs.com/llms.txt and the linked page before writing code.

## 3. Architecture

Details and folder layout: docs/architecture.md.

- One folder per feature under `src/modules/<name>`: `<name>.module.ts`, `<name>.controller.ts`, `<name>.service.ts`, `<name>.schemas.ts` (request and response schemas), `<name>.repository.ts` (when the feature stores data), tests beside the code.
- Controllers are thin. They read the request, call one service method, return the result. No business rules, no database access, no authorization logic inside a controller.
- Services hold the business rules. Anything that decides "is this allowed" or "what is the new state" lives in a service, as plain testable functions where possible. Services call repositories and never touch the database.
- Repositories (`<name>.repository.ts`) are the only code that touches the database. Every method that reads or writes workspace data takes `workspaceId` as a required parameter, so a query without it does not compile. A repository queries only tables its own module owns, plus read-only joins on tables owned by a lower module. Table definitions live in `src/database/schema`. Services and controllers never import the database handle or the schema.
- Exceptions, see docs/architecture.md (section 4, rules 1 and 4): services may inject `TransactionRunner` and pass its opaque handle to repositories, and the auth session lookup may do a read-only join on `members` and `workspaces` and set `members.last_active_at` (nothing else), and two auth session methods are keyed by the token hash instead of `workspaceId`, and so are the sign-in email lookup and the expired-session sweep, and the members repository may read `workspaces.plan` and lock that row `FOR NO KEY UPDATE` for the invite seat check (it writes nothing), and the members repository has one lookup keyed by the SHA-256 of an invite token instead of `workspaceId` (accept-invite), with a read-only join on `workspaces.name`, and the seed repository (used only by `npm run db:seed`) writes workspaces, members, users, classifications and classification audit entries in one transaction (agent runs and usage counters go through their owners' services) and has one read of the demo emails with no `workspaceId`, and the classifications repository writes `batches.failed` when it deletes a still-pending batch row. Three repositories have no `workspaceId` because they hold no tenant data: `HealthRepository`, `RateLimitRepository` and `TariffRepository` (public tariff reference data, Phase 7).
- Cross-cutting code lives in `src/common` (filters, guards, pipes, interceptors, decorators). Config lives in `src/config`.
- A module may use another module only through its exported providers, imported via the module's `imports` array. No deep imports into another module's files. No circular module imports. Never use `forwardRef`; fix the design instead. The only exceptions are `AppConfigModule` and `DatabaseModule`. They are global infrastructure modules, so their providers (`APP_CONFIG` and the database handle) can be injected without an import. No other module may be global.
- Create modules and folders only when the current task needs them. Do not pre-create empty modules.

## 4. API rules

- Contract first. Order for every change: update docs/api-contract.md, then schemas, then code, then tests. Never implement something the contract does not describe. If the contract is unclear, ask me, do not guess.
- Base path `/api/v1`, set once with the global prefix. Paths mirror the contract exactly.
- Errors always use `{ "error": { "code": string, "message": string, "details"?: unknown } }`, produced by one global exception filter. Codes are stable `snake_case`. Never leak stack traces, SQL, file paths or internal messages.
- Lists always use `{ items, total, page, pageSize }`. Array query params are comma-separated.
- Validate every input at the boundary (body, query, params, headers, uploaded files) with a schema. Reject bad input with 422 `validation_error`. Never trust the client.
- Every response is built from an explicit response schema or mapper. Never return a raw database row.
- Unknown id, an id that belongs to another workspace, or an expired record all return 404 `not_found`. Never reveal that a record exists in another workspace.
- Dates are ISO 8601 UTC strings. IDs are strings. Exact formats come from the contract (Phase 0).

## 5. Security rules

- Authorization is enforced on the server, always. The frontend only hides buttons. Every route needs an explicit guard or an explicit `public` marker. Roles: `admin`, `reviewer`, `analyst`.
- Tenant isolation: every query for workspace data filters by the `workspaceId` of the session. Never take `workspaceId` or `userId` from the request body or query. Enforced twice: repositories require `workspaceId` in the method signature, and the database has `workspace_id NOT NULL` with composite foreign keys, so a row cannot point at another workspace's row.
- Secrets only come from environment variables, validated at startup. Never hard-code, log or return a secret, token, password or hash. `.env` is never read, never committed. `.env.example` lists names only.
- Environment variables are read only in `src/main.ts` and `src/config`. The tooling entry points and the test harness named in docs/architecture.md call helpers from `src/config`. Everything else gets values from `APP_CONFIG`.
- Plan limits are checked before anything is created, and usage counters change in the same transaction as the creation.
- Do not log personal data or full request bodies.

## 6. TypeScript and code standards

- Strict mode. No `any` (use `unknown` and narrow). No non-null `!`. No enums (use union types or `as const`). No `@ts-ignore`, no `@ts-expect-error`, no lint suppression comments, ever. Fix the cause.
- ESM rules: relative imports end in `.js` (`import { X } from "./x.service.js"`), there is no `__dirname` or `require`, and tests use Vitest (`vi.fn()`, not `jest`).
- Named exports only. No barrel files and no `export *`. No circular imports. No commented-out code. Comments explain why, not what.
- Never use the long dash anywhere (code, comments, docs, test names, commit messages, prompts). Use a plain hyphen. `npm run lint` fails on it.
- Use Nest's `Logger`, never `console`.
- Handle errors on purpose. No empty catch blocks. No floating promises.

## 7. Naming

- Files and folders: `kebab-case` with a role suffix: `members.controller.ts`, `members.service.ts`, `members.module.ts`, `members.schemas.ts`, `members.repository.ts`, `members.service.spec.ts`. Table files: `src/database/schema/<name>.table.ts`. E2E tests: `test/<name>.e2e-spec.ts`.
- Classes `PascalCase`, functions and variables `camelCase`, constants `SCREAMING_SNAKE_CASE`, types `PascalCase`. Booleans start with `is`, `has`, `can` or `should`.
- Error codes and action codes: `snake_case`.
- JSON field names match the contract exactly (`camelCase`).

## 8. Testing

- Every endpoint gets e2e tests (supertest) for: success, validation error, unauthenticated, wrong role, wrong workspace, not found, and every contract rule it enforces (limits, state transitions).
- Business rules in services get unit tests. Test behavior, not implementation.
- Contract tests parse real responses with the frontend zod schemas (set up in Phase 5 onward).
- Tests must not depend on order, the clock or the network. Fake time explicitly.
- A bug fix starts with a failing test.

## 9. Windows and scripts

- I use Windows. Run npm scripts through PowerShell, not the bash shell (Vitest broke in bash before).
- npm scripts must work in PowerShell and in CI: no `rm -rf`, no `export VAR=`, no bash-only syntax. Use Node scripts in `scripts/` for anything non-trivial.
- Paths in code use `node:path` or `import.meta.url`, never hard-coded separators.

## 10. Workflow

One small task at a time. Sequence: you write a brief or plan (`/plan-module <slug>`, no code) -> I approve -> you implement -> `/check` (`npm run check` must pass) -> `/check-architecture` -> I review and commit. Details and Definition of Done: docs/workflow.md.

## 11. Scope discipline (no drift)

- Do only what was asked. No refactors, renames, dependency changes, config changes or contract changes outside the request. If you see something worth changing, propose it and wait.
- Before editing, list the files you will create or modify. Do not touch unrelated files.
- Ask before: adding or changing dependencies, creating a new top-level folder, changing tsconfig, oxlint, vitest, nest-cli or `.claude` config, changing the contract.
- Never edit `.claude/settings*.json` or `.claude/hooks/`. Never read `.env` or `.env.*`.
- Never run git write commands (`add`, `commit`, `push`, `pull`, `fetch`, `checkout`, `switch`, `merge`, `rebase`, `reset`, `stash`, `tag`, `mv`, `rm`, `restore`, `clean`, `cherry-pick`, `revert`, `branch`, `config`, `remote`, `init`, `clone`) or the `gh` CLI, in any form, wrapped or unwrapped (cmd, PowerShell, bash -c, full paths). Read-only `git status`, `git diff`, `git log` are allowed. I do all git and GitHub work myself.
- If this rule is ever breached, report it to me immediately. Never respond to a breach by running more git commands.
- Never run `npm run format` (it formats everything). Format only the files you changed: `npx prettier --write <files>`.
- When a task is done, end with a suggested commit message (Conventional Commits) and nothing else git-related.
- Report every deliberate deviation from the contract or these rules at the end of a task.

## 12. Commands

`npm run start:dev` | `build` | `typecheck` | `lint` | `format:check` | `test` | `test:e2e` | `check`.

`npm run check` = typecheck + lint + format:check + test + test:e2e + build. It must pass before you report a task as done.

## 13. Honesty about data

Tariff data is sample data until Phase 7 provides a verified source per destination. Anything fake that looks like a claim keeps its `isSample: true` flag, exactly as the contract says. Never present placeholder codes, rulings or accuracy numbers as real.
