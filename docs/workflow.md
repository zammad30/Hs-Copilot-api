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
| 2     | Database, migrations, identity tables                                                              | in progress               |
| 3     | Auth, sessions, roles, workspaces, members, seed                                                   |                           |
| 4     | Plans, limits, usage, expiry                                                                       |                           |
| 5     | Classifications, decisions, audit trail, review rules                                              |                           |
| 6     | Batches and export                                                                                 |                           |
| 7     | Tariff data ingestion, code and path validation                                                    |                           |
| 8     | Agent runs, FastAPI connection                                                                     |                           |
| 9     | Switch the frontend to the real API, deploy backend, then frontend                                 |                           |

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
