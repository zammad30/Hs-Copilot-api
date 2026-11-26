# HS Copilot API

NestJS backend for HS Copilot, a customs HS-code classification app. An AI agent suggests ranked tariff codes with cited evidence. A human reviewer approves, rejects, overrides or asks for more info, and every decision is kept in an audit trail.

This repo is the API only. The React frontend and the FastAPI AI service live in their own repos.

All tariff data is sample data until a verified source is connected for a destination. Sample values are flagged `isSample` in the API.

## Requirements

- Node 22.22.3 (`.nvmrc`). With nvm-windows: `nvm use 22.22.3`.
- npm 11 (`npm install -g npm@11`).

## Setup

```powershell
npm ci
copy .env.example .env
npm run start:dev
```

The API listens on `http://localhost:3000/api/v1`.

## Scripts

| Script | What it does |
|---|---|
| `npm run start:dev` | Run with auto restart |
| `npm run build` | Compile to `dist/` |
| `npm run typecheck` | Type check, no output files |
| `npm run lint` | oxlint plus project rules (`scripts/check-rules.mjs`) |
| `npm run format:check` | Check Prettier formatting |
| `npm run test` | Unit tests (Vitest) |
| `npm run test:e2e` | End-to-end tests (supertest) |
| `npm run check` | All of the above, in order. Must pass before a commit |

## Docs

- `docs/api-contract.md` - the API contract (source of truth)
- `docs/architecture.md` - how the code is organized
- `docs/workflow.md` - how we work, and the phases
- `docs/decisions.md` - decisions made and still open
- `CLAUDE.md` - rules for Claude Code
