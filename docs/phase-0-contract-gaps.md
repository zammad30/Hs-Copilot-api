# Phase 0: contract gap list

Source: docs/api-contract.md (frontend view). Goal: close these gaps in the contract BEFORE the code that needs them. Order of work for every gap: you decide -> update docs/api-contract.md -> update the frontend zod schemas and MSW handlers if the answer changes them -> backend code.

## Status (contract version 1, 2026-11-26; G13 and G22 updated in version 4, 2026-11-29)

All gaps are closed in docs/api-contract.md. The text of each gap below is kept as history. Where the final answer differs from the default written in the gap, this table wins.

| Gap        | Status          | Final answer                                                                                                                                                               |
| ---------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G01, G02   | closed          | UUID v4 and ISO 8601 with milliseconds. The frontend has no id or date format check                                                                                        |
| G03        | closed, changed | `method_not_allowed` dropped (unknown method is 404). `invalid_invite` (400) added. `ai_service_unavailable` and `ai_service_timeout` appear only in `AgentRun.error.code` |
| G04        | closed          | As the default. The UI never shows `details`                                                                                                                               |
| G05        | closed, changed | Default `pageSize` 20, maximum 500 (the UI scans batches with 500)                                                                                                         |
| G06        | closed          | `updatedAt`, `createdAt`, `confidence`, default `-updatedAt`                                                                                                               |
| G07        | closed, changed | `confidenceBand` is later (the UI does not send it)                                                                                                                        |
| G08        | closed, decided | Reject unknown body fields with 422                                                                                                                                        |
| G09, G10   | closed          | Confidence 0 to 100. Codes returned dotted (4.2.rest), confirmed by the frontend                                                                                           |
| G11        | closed          | As the default                                                                                                                                                             |
| G12        | closed, decided | `/health` pings the database from Phase 2, 503 if down                                                                                                                     |
| G13        | closed, decided | Contract version 4: `SameSite=Lax` cookie behind a same-origin rewrite, `Origin` check on non-GET requests (decision of 2026-11-29)                                        |
| G14, G15   | closed, changed | Sign-up password 8 to 128, sign-in password 1 to 128, email at most 254                                                                                                    |
| G16        | closed, decided | Demo mode, always `{ok:true}`, no email, no confirm endpoint                                                                                                               |
| G17, G19   | closed          | As the default                                                                                                                                                             |
| G18        | closed          | As the default. No frontend caller yet                                                                                                                                     |
| G20        | closed, decided | Single-use token link and `POST /auth/accept-invite`. The token is returned as `Member.inviteToken`                                                                        |
| G21        | closed, decided | Role matrix as written. The UI today disables only admin settings                                                                                                          |
| G22        | closed, changed | Contract version 4: database counters per IP only. Sign-in, sign-up, reset and accept-invite get 10 per 15 minutes each. Per-user limits come later                        |
| G23 to G29 | closed          | As the default                                                                                                                                                             |
| G30        | closed, changed | Description limit 1000                                                                                                                                                     |
| G31        | closed, decided | Placeholders while the run works. `Classification.agentRunId` added                                                                                                        |
| G32 to G35 | closed          | As the default. The UI always sends an override reason                                                                                                                     |
| G36        | closed, decided | Plan gate only, flow later                                                                                                                                                 |
| G37 to G39 | closed          | As the default                                                                                                                                                             |
| G40        | closed          | Summary shape with empty arrays. The frontend list schema requires the three arrays                                                                                        |
| G41, G42   | closed          | As the default                                                                                                                                                             |
| G43        | closed, decided | Step state `failed`, `AgentRun.error`, `POST /agent-runs/:id/retry`                                                                                                        |
| G44        | closed          | As the default. The UI polls every 1000 ms                                                                                                                                 |
| G45        | closed, changed | Step ids `extract`, `search`, `notes`, `rank`                                                                                                                              |
| G46, G47   | closed          | As the default                                                                                                                                                             |
| G48        | closed, changed | Mapping `{description, sku?, material?}`. `intendedUse` and `origin` are not mappable. `Classification.sku?` added                                                         |
| G49        | closed, changed | 5 MB, 500 rows, 1000 characters per description                                                                                                                            |
| G50        | closed, decided | Reject the whole file with `invalid_csv`. The UI uploads a cleaned file                                                                                                    |
| G51        | closed          | As the default                                                                                                                                                             |
| G52        | closed, decided | `Batch.failed` added                                                                                                                                                       |
| G53        | later           | No `GET /batches`. Home uses no batch endpoint                                                                                                                             |
| G54 to G56 | closed          | As the default. Bulk approve takes only `needs_review` rows                                                                                                                |
| G57        | closed          | Envelope confirmed by the frontend                                                                                                                                         |
| G58, G59   | closed          | As the default                                                                                                                                                             |
| G60        | closed, changed | `requireReviewBelow` default 80                                                                                                                                            |
| G61        | closed          | A server proposal. No frontend caller yet                                                                                                                                  |
| G62        | closed          | Public                                                                                                                                                                     |
| G63, G64   | closed          | Version line added. Frontend follow-ups are at the end of the contract                                                                                                     |

Deviations from the gap defaults, with the decisions behind them, are in docs/decisions.md.

How to read each item:

- **Gap**: what the contract does not say.
- **Default**: my proposal. If you say "accept defaults", this is what goes into the contract.
- **You decide**: marked `DECIDE` when the choice changes what the user sees or what the frontend must change. Marked `ok` when the default is a safe technical standard.
- **Needs**: what I need to know from the frontend before I can be sure (see the recon prompt at the end).
- **Phase**: when the backend first needs the answer.

## Quick path

Accept all defaults except the 10 `DECIDE` items below. Everything else is a standard choice I can close for you.

1. G12 `/health` touches the database or not.
2. G16 How password reset finishes (real email or demo mode).
3. G20 How an invited person joins (no email provider on a free plan).
4. G21 Who may do what (role matrix).
5. G31 What a classification looks like while its agent run is still working.
6. G36 Second approver: build the flow now or later.
7. G43 Agent run failure: add a `failed` state and a retry endpoint (contract and frontend change).
8. G50 Batch CSV with bad rows: reject the file or skip the rows.
9. G52 Batch rows that fail: add a `failed` count (contract and frontend change).
10. G08 Unknown fields in a request body: reject or ignore.

---

## A. Basics every endpoint needs (Phase 1)

**G01 IDs.** Gap: format not stated (`id: string`). Default: UUID v4, lowercase, for every record (user, workspace, classification, batch, member, audit entry, agent run). Agent run step ids are fixed slugs (G45), not UUIDs. `ok`. Needs: fixture ids and any id regex in frontend zod.

**G02 Timestamps.** Gap: format not stated. Default: ISO 8601 UTC with milliseconds and `Z` (`2026-11-26T11:24:25.995Z`), including `periodEnd`, `expiresAt`, `lastActiveAt`. `ok`.

**G03 Error codes.** Gap: only a few codes appear (`not_found`, `validation_error`, `plan_limit_reached`, `nothing_to_undo`). Default list (code, HTTP status):

| Code                     | Status | Used when                                                                                     |
| ------------------------ | ------ | --------------------------------------------------------------------------------------------- |
| `bad_request`            | 400    | Malformed JSON, wrong content type                                                            |
| `unauthenticated`        | 401    | No session, expired session                                                                   |
| `invalid_credentials`    | 401    | Wrong email or password (same message for both)                                               |
| `forbidden`              | 403    | Role not allowed                                                                              |
| `plan_limit_reached`     | 403    | As in the contract (`details.reason`)                                                         |
| `not_found`              | 404    | Unknown id, other workspace, expired record, unknown route                                    |
| `method_not_allowed`     | 405    | Wrong method on a known path                                                                  |
| `conflict`               | 409    | Generic state conflict                                                                        |
| `invalid_state`          | 409    | Action not allowed in the current state (for example deciding while the run is still working) |
| `nothing_to_undo`        | 409    | As in the contract                                                                            |
| `no_open_question`       | 409    | Answer sent but no question is open                                                           |
| `email_taken`            | 409    | Sign-up with an existing email                                                                |
| `last_admin`             | 409    | Remove or demote the last admin                                                               |
| `cannot_modify_self`     | 409    | Remove or demote yourself                                                                     |
| `payload_too_large`      | 413    | JSON body or upload over the size limit                                                       |
| `unsupported_media_type` | 415    | Upload is not a CSV                                                                           |
| `validation_error`       | 422    | Bad input (details in G04)                                                                    |
| `invalid_csv`            | 422    | CSV cannot be used (details in G50)                                                           |
| `rate_limited`           | 429    | Too many requests (`Retry-After` header)                                                      |
| `internal_error`         | 500    | Anything unexpected. Generic message                                                          |
| `ai_service_unavailable` | 502    | AI service down or errored                                                                    |
| `service_unavailable`    | 503    | Database or service not ready                                                                 |
| `ai_service_timeout`     | 504    | AI service too slow                                                                           |

`DECIDE` only if the frontend already branches on a code that is not here. Needs: recon item 9.

**G04 `validation_error` details shape.** Gap: `details?: unknown`. Default: `details: { issues: [ { path: "attributes.origin", message: "Too long" } ] }`, `path` in dot form, messages in English, one entry per problem. `ok`. Needs: how the UI shows field errors (recon 9).

**G05 Pagination.** Gap: defaults and limits. Default: `page` starts at 1, default `pageSize` 20, max 100. A page past the end returns `items: []` with the real `total`. `page` or `pageSize` that is not a positive integer, or over the max: 422. `ok`. Needs: the page sizes the frontend sends (recon 1).

**G06 Sorting.** Gap: `sort` values are not listed. Default: `sort=<field>` ascending or `sort=-<field>` descending, one field. Allowed fields for classifications: `createdAt`, `updatedAt`, `confidence`. Default order: `-updatedAt`. Ties break by `id`. Unknown field: 422. `DECIDE` only if the UI offers other sorts. Needs: recon 2.

**G07 Filters.** Gap: `confidenceBand` values and thresholds are not defined. `search` meaning is not defined. Default: `status` uses the four contract values. `confidenceBand` uses the bands and thresholds the UI already uses (to be copied from the frontend). `search` is a case-insensitive "contains" on description, suggested code and final code. `expiring` accepts `true` or `false`. Empty list value (`status=`) means no filter. Unknown query params: ignored. Invalid enum value: 422. `ok`. Needs: recon 3.

**G08 Unknown fields in bodies.** Gap: not stated. Options: reject with 422 (typos and attempts like `{plan: "team"}` on `PATCH /workspace` are caught) or silently ignore. Default: reject. `DECIDE`.

**G09 Confidence scale.** Gap: `confidence: number` has no range. The Meter shows 0 to 100. Default: number from 0 to 100 with at most 1 decimal, same scale for candidates and for the review-rule thresholds. `ok`. Needs: recon 4 (the frontend may use 0 to 1).

**G10 HS code format.** Gap: input accepted vs what is returned. Default: accept digits with or without dots, spaces or hyphens (separators ignored, as the contract says). Return one canonical form per destination, the same form the frontend `CodeText` shows (for example `8518.30.0000`). Stored as digits only. `ok`. Needs: recon 5.

**G11 Headers.** Gap: not stated. Default: JSON only (`Content-Type: application/json`), request body limit 100 KB (CSV upload has its own limit, G50). Responses carry `X-Request-Id`. Authenticated responses send `Cache-Control: no-store`. `GET /plans` and `GET /evaluation/summary` send `Cache-Control: public, max-age=300`. CORS: only the configured frontend origins, with credentials, methods `GET POST PUT PATCH DELETE`. `ok`.

**G12 `/health`.** Gap: it only says 200 `{status:"ok"}`. This is the wake-up check of the frontend. If it does not touch the database, the waking screen can disappear while the free database is still asleep. Default: `/health` runs a very cheap database ping (3 second limit). Success: 200 `{status:"ok"}`. Database down: 503 with the standard error shape. Needs no session. `DECIDE`. Phase: 2 (until then it just answers ok).

## B. Auth and sessions (Phase 3)

**G13 Session transport.** Gap: the contract says nothing about cookies or tokens. Default: decided in Phase 3 (decision 3). The contract will state: cookie name, `HttpOnly`, `Secure`, `SameSite` (depends on the Vercel rewrite), lifetime (for example 7 days, sliding), CSRF protection for non-GET requests. Frontend change: `credentials: "include"` and a sign-in flow without the mock session. `ok` (we revisit in Phase 3).

**G14 Sign-in.** Gap: failure behaviour. Default: 200 `{session}` and sets the cookie. Wrong email or wrong password: the same 401 `invalid_credentials`. Rate limit per IP and per email: 429. `ok`.

**G15 Sign-up.** Gap: what it creates. Default: creates a user, a workspace and an `admin` member on the `free` plan, signs the user in (cookie) and returns 201 `{session}`. Email is trimmed and lowercased. Existing email: 409 `email_taken`. Password: 10 to 128 characters. Name: 1 to 100 characters. Workspace name default: `<name>'s workspace`. No email verification (no email provider on the free tier). `ok`.

**G16 Reset.** Gap: `POST /auth/reset {email}` has no second step, so a user can never set a new password. Options: (a) real email with a link (needs a mail service, free tiers are tight), (b) demo mode: the endpoint always returns `{ok:true}`, and a second endpoint `POST /auth/reset/confirm {token, password}` exists but the token is shown only in the server log (not usable by a real visitor). Default: (b) plus a clear note in the UI "Password reset is disabled in this demo". The endpoint always returns `{ok:true}` whether or not the email exists. `DECIDE`.

**G17 Sign-out.** Default: 204, clears the cookie, works even with no session. `ok`.

**G18 `GET /me`.** Gap: "current user + workspaces" has no shape. Default: `{ userId, email, name, workspaces: [ { id, name, role } ] }`. `PATCH /me {name}` returns `{name}` (as the contract says). Name: 1 to 100 characters after trimming. `ok`. Needs: the frontend schema for `/me` (recon 10).

**G19 More than one workspace.** Gap: `Session` has one `workspaceId`, `/me` returns a list, and there is no switch endpoint. Default: one workspace per user for now, so `workspaces` always has one item. Switching is out of scope. `ok`.

**G20 Joining by invite.** Gap: a member can be `invited`, but nothing lets them accept. Email is not available on a free plan. If sign-up simply joined a workspace by matching email, anyone who knows an invited address could join without owning it. Default: the admin copies an invite link with a random single-use token (shown once in the Members tab). New endpoint `POST /auth/accept-invite {token, name, password}` creates the user and joins the workspace. Token expires after 7 days. "Resend invite" creates a new token and invalidates the old one. `DECIDE`. Frontend change: invite link UI, accept page.

**G21 Role matrix.** Gap: the contract only says Members and Review rules are read-only for non-admins. Default (to be checked against what the UI hides):

| Action                                                               | analyst | reviewer | admin |
| -------------------------------------------------------------------- | ------- | -------- | ----- |
| View classifications, batches, library, export                       | yes     | yes      | yes   |
| Create classification, upload batch, answer agent question           | yes     | yes      | yes   |
| Decide (approve, reject, override, request info, undo), bulk approve | no      | yes      | yes   |
| Delete classification                                                | no      | yes      | yes   |
| View members and review rules                                        | yes     | yes      | yes   |
| Change members, roles, review rules, workspace name or default       | no      | no       | yes   |

`DECIDE`. Needs: recon 12.

**G22 Rate limits.** Gap: none stated. Default: sign-in and reset 10 per 15 minutes per IP, classification create 30 per hour per user (protects AI cost and free quotas), others 300 per minute per user. Over the limit: 429 `rate_limited`, `Retry-After` header, `details: { retryAfterSeconds }`. `ok`.

## C. Workspace, plans, usage (Phase 4)

**G23 Usage period.** Gap: "month" is not defined. Default: calendar month in UTC. `periodEnd` is the first instant of the next month. On a new month `classificationsUsed` and `batchUploadsUsed` reset to 0 for monthly plans. The free plan counts lifetime and never resets. `ok`.

**G24 Race conditions.** Gap: two requests at the same moment at the limit. Default: the limit check and the usage increment happen in one database transaction with a lock, so the limit can never be passed. `ok`.

**G25 `PATCH /workspace`.** Gap: rules. Default: admin only. `name` 1 to 80 characters trimmed, `defaultJurisdiction` one of the six values. Any other field (`plan`, `limits`, `usage`) gets 422 (see G08). `ok`.

**G26 New workspace defaults.** Gap: not stated. Default: plan `free`, `defaultJurisdiction` `US_HTS`, review rules from G61. `ok`.

**G27 Expiry storage.** Gap: stored or computed. Default: only `createdAt` is stored. `expiresAt = createdAt + auditRetentionDays` of the workspace's current plan, computed when read. Expired records are hidden at once and removed later by a cleanup that runs on write requests (no cron on a free tier). This matches the mock, where a plan switch changes expiry at once. `ok`.

**G28 Expiring window.** The contract formula is clear: `min(30, auditRetentionDays / 3)` days. Free: 10 days. Solo and Team: 30 days. No gap, listed for the tests. `ok`.

**G29 Plan catalog.** Default: plans live as constants in code (one source), all `isSample: true`, returned by `GET /plans`. `ok`.

## D. Classifications and decisions (Phase 5)

**G30 Create.** Gap: input limits and what counts. Default: `description` 1 to the frontend `DESCRIPTION_MAX_LENGTH`, each attribute at most 200 characters, `jurisdiction` required (as in the contract, the frontend fills it from the workspace default). 201 `{classificationId, agentRunId}`. Usage counts when the record is created, even if the agent run fails later (a retry does not count again). `ok`. Needs: recon 21.

**G31 State while the agent is still working.** Gap: `suggestedCode`, `confidence` and `candidates` are required, but they do not exist until the run finishes. Options: (a) placeholders: `suggestedCode: ""`, `confidence: 0`, `candidates: []`, `evidence: []`, `status: pending`; (b) make those fields optional (contract and frontend change). Default: (a), then `needs_review` when the run completes. `DECIDE`. Needs: recon 16.

**G32 Does confidence change status?** Gap: `highlightAbove` and `requireReviewBelow` are not tied to anything. Default: they only drive highlighting and flags in the UI. They never change a status. A human always decides (core promise of the product). `ok`.

**G33 Allowed decisions by state.** Gap: which action is allowed from which status. Default: any decision is allowed from `needs_review`, `pending`, `approved` and `rejected` (this matches the mock and allows changing your mind), always with one audit entry. Exception: while the run is still working there is nothing to decide, so 409 `invalid_state`. `ok`.

**G34 Override reason.** Gap: two rules disagree. The decision table says override needs a non-empty reason always. The business rules say it is needed "when `requireOverrideReason`". Default: reason is required when the workspace's `requireOverrideReason` is true (default true), optional otherwise. `ok`. Needs: recon 13.

**G35 `request_info`.** Gap: `assigneeId` has nowhere to live (`Classification` has no assignee field). Default: `assigneeId` must be an active member of the same workspace (else 422). It is written into the audit entry `detail` ("Information requested from Mina") and not stored as a field. No email is sent. `ok`.

**G36 Second approver.** Gap: the contract only gates `PUT /review-rules` by plan. It never says what a second approver does: no status, no audit action, no endpoint behaviour. Options: (a) define it now (for example, in chapters listed in `secondApproverChapters` an approval needs a different second user, new status `awaiting_second_approval`, new audit action `second_approved`), (b) build only the plan gate now and define the flow later. Default: (b). `DECIDE`. Needs: recon 14.

**G37 Audit trail.** Gap: `actor`, `detail`, who writes system entries. Default: `actor` is the person's display name at the time (a copy, so removing a member does not change history), or `AI agent` for system entries. `detail` is an English sentence built by the server. Entries are never edited or deleted before the record expires. `created` is written at creation, `research_completed` when the run completes, `details_confirmed` when the user answers the agent's question. A bulk approve writes one `approved` entry per item ("Approved in bulk at 90% or higher"). Order is oldest first. `ok`.

**G38 Undo.** Gap: details. Default: undo restores `status`, `finalCode`, `overridden` and `path`, writes an `undone` entry, and clears the one-step history so a second undo is 409 `nothing_to_undo`. Any reviewer or admin may undo, even if another person made the last decision. `ok`.

**G39 Delete.** Gap: response and side effects. Default: 204, hard delete, the audit trail goes with it. Usage never goes down (contract). A deleted row in a batch disappears from the items list. The batch `total` does not change. `ok`.

**G40 List item shape.** Gap: does `GET /classifications` return full objects with candidates, evidence and audit trail, or a lighter one? Default: the same `Classification` schema but a summary: `candidates`, `evidence` and `auditTrail` are empty arrays and `path` is omitted, unless the frontend list schema says otherwise. `DECIDE` only if the frontend uses a separate summary schema. Needs: recon 8.

**G41 Code validation.** Gap: only length is defined. Default until Phase 7: digits and length per destination, 422 `validation_error` with `path: "code"`. After Phase 7, a code that is not in the destination's tariff for a destination with real data is also 422 (issue message "Unknown code for this destination"). Sample destinations keep length-only validation. `ok`.

**G42 Sample flags.** Gap: when exactly `isSample` is true. Default: for a destination without a verified data source, every evidence item, the national path level and `model` are `isSample: true`. `model.isSample` stays true until a real model version is connected. `ok`.

## E. Agent runs (Phase 8)

**G43 Failure.** Gap: a run has no failed or timed-out state. The AI service can be asleep, slow or down. Default: add step state `failed`, an optional `error: { code, message }` on `AgentRun`, and `POST /agent-runs/:id/retry` (200 `AgentRun`, does not use quota again). While failed, the classification stays `pending`. `DECIDE` (contract and frontend change). Needs: recon 15.

**G44 Polling.** Gap: the mock advances one step per poll. The real run advances on its own. Default: `GET /agent-runs/:id` is a pure read, `Cache-Control: no-store`. The client polls every 1 to 2 seconds and stops when all steps are `done`, a question is open, or the run failed. `ok`.

**G45 Steps.** Gap: step names. Default: a fixed ordered list with stable slug ids, for example `read_description`, `search_tariff`, `compare_candidates`, `check_rulings`, `rank_results`. Titles and details are English text from the server. `ok`. Needs: step titles in the fixtures (recon 15).

**G46 Question and answer.** Gap: the contract says "409/422" for a bad answer. Default: no open question: 409 `no_open_question`. `optionIndex` out of range or not an integer: 422 `validation_error`. At most one question per run. A question appears only when `requireClarifyingQuestion` is true and the agent is unsure. `ok`.

**G47 Run lifetime.** Default: a run is readable as long as its classification exists and has not expired. Then 404. `ok`.

## F. Batches (Phase 6)

**G48 Upload request.** Gap: multipart fields. Default: `file` (the CSV), `mapping` (JSON text), `jurisdiction`. `mapping` maps our fields to CSV header names: `{ "description": "Product", "material": "Material", "intendedUse": "Use", "origin": "Origin" }` (only `description` is required). `ok`. Needs: recon 17.

**G49 CSV rules.** Gap: format. Default: UTF-8 (BOM allowed), comma or semicolon delimiter detected from the header line, header row required, quoted fields allowed, maximum file size 1 MB. Row count means data rows after the header, ignoring completely blank lines. `ok`.

**G50 Bad rows.** Gap: what happens when a row has no description or is too long. Options: (a) reject the whole file with 422 `invalid_csv` and `details: { issues: [ { row: 7, message: "Description is empty" } ] }` (first 20 problems), nothing created, no usage used; (b) skip bad rows and report them. Default: (a). `DECIDE`.

**G51 Order of checks.** Gap: parsing must happen before row limits. Default order: file type and size (415, 413), plan feature (403 `feature`), upload count (403 `batch_uploads`), parse (422 `invalid_csv`), row count (403 `batch_rows`), classification quota (403 `classifications`). On success 201 `Batch`. `ok`.

**G52 Batch status and failures.** Gap: `Batch` has `total` and `classified` only. A row whose run failed would block `complete` forever. `throttled` is not defined. Default: `throttled` means waiting because the AI service or free-tier rate limit is slowing us down. Add `failed: number` to `Batch` and `complete` means `classified + failed = total`. Failed rows can be retried (G43). `DECIDE` (contract and frontend change).

**G53 Latest batch for Home.** Gap: Home shows a batch summary but the contract has no way to list batches. Default: add `GET /batches` (paged list, newest first). Needs: how Home gets it today (recon 17). `DECIDE` only if the answer is a new endpoint.

**G54 Pause and resume.** Default: return the updated `Batch`. Pausing a paused batch or resuming a running one returns 200 unchanged. On a `complete` batch: 409 `invalid_state`. `ok`.

**G55 Bulk approve.** Gap: which rows, and the response. Default: body `{minConfidence}` (0 to 100). It approves rows with status `needs_review` and confidence at or above the number, using the suggested code, one audit entry each. Rows in second-approver chapters are skipped once G36 exists. Response 200 `{ approved: number, skipped: number }`. Roles: reviewer and admin. `ok`.

**G56 Batch lifetime.** Default: any member of the workspace can view it. A batch record lives until its last item has expired. `ok`.

## G. Members, rules, export, evaluation

**G57 Members list.** Gap: envelope. Default: the standard list envelope, invited members included, sorted by name. `lastActiveAt` updates on the member's authenticated requests, at most once every 5 minutes. `ok`. Needs: recon 11.

**G58 Invite.** Gap: body and responses. Default: body `{ email, role }`, email trimmed and lowercased, role required. A new invite: 201 `Member` with `status: "invited"`. An existing email: 200 with the member unchanged (as the contract says). See G20 for tokens. `ok`.

**G59 Update and remove.** Default: `PATCH /members/:id {role}` returns `Member`, `DELETE` returns 204. Admin only. Errors: 409 `cannot_modify_self`, 409 `last_admin`. A removed member's sessions stop working at once. Their classifications stay. `ok`.

**G60 Review rules.** Gap: ranges and verb. Default: admin only. `PUT` replaces all fields (all required). `highlightAbove` and `requireReviewBelow` are numbers from 0 to 100 and `requireReviewBelow <= highlightAbove`. `secondApproverChapters` are unique 2-digit strings `"01"` to `"97"`. Defaults for a new workspace: `highlightAbove 90`, `requireReviewBelow 60`, `requireClarifyingQuestion true`, `requireOverrideReason true`, `secondApproverChapters []`. `ok` for the shape. `DECIDE` only if the frontend already has other defaults. Needs: recon 19.

**G61 CSV export.** Gap: nearly everything. Default: one row per classification that is not expired, with the same filters as the list endpoint. Columns in order: `id, createdAt, updatedAt, description, material, intendedUse, origin, destination, suggestedCode, finalCode, overridden, confidence, status, createdBy`. UTF-8 with BOM (Excel), comma, CRLF line ends, quotes per RFC 4180. Cells that start with `=`, `+`, `-` or `@` get a leading `'` (stops spreadsheet formula injection). `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="hs-copilot-classifications-YYYY-MM-DD.csv"`. Maximum 10,000 rows. `ok`. Needs: the columns the mock returns (recon 18).

**G62 Evaluation summary.** Default: public (no session), because Landing and Methodology are public pages. The data is a fixed seed file, `isSample: true`. `ok`.

## H. Keeping both repos in step

**G63 Contract copies.** Gap: one truth or two (decision 8). Default: both repos keep an identical `docs/api-contract.md`. A line at the top says `Contract version: N` and goes up with every change. Rule: a contract change is made in the same week in both repos. The frontend zod schemas are copied into a backend test folder and used by contract tests. `ok`.

**G64 Frontend changes this phase may cause.** Track these so nothing drifts: error codes (G03), reset page text (G16), invite token and accept page (G20), in-progress classification shape (G31), agent run `failed` and retry (G43), batch `failed` count and `GET /batches` (G52, G53), `/me` shape (G18), `credentials: "include"` and real sign-in (G13). The frontend chat does these after the backend works, except contract-level changes, which are made first.

---

## Frontend recon prompt

Run this in Claude Code inside the frontend repo (`HS-Copilot`), started from that folder. It only reads. Paste the full answer back here.

```text
These are the facts for each item, from reading the code only. I changed no files and ran no git commands. Paths are relative to `src/`.

**1. createdBy and AuditEntry.actor**
- The schemas are `entities/classification/model/classification.schema.ts:46` (`actor: z.string(),`) and `:86` (`createdBy: z.string(),`).
- No non-test UI code reads `createdBy`. The only reader of `actor` is `pages/classification-detail/ui/ClassificationDetailPage.tsx:39-45` (`latestApprovalActor`). It returns `entry.actor` for the latest `approved` or `overridden` entry and uses it as a display string at `:176`.
- Nothing compares `createdBy` or `actor` with a user id, member id, `session.userId`, email or name. Nothing uses them to find a member.
- The only member lookup in the classification flow is by id: `app/mocks/handlers/classifications.handlers.ts:169` has `membersStore.find((member) => member.id === assigneeId)`.
- The mock data disagrees with the contract, which says these fields are display names:
  - `app/mocks/fixtures/classifications.fixtures.ts:165,173,181,189` have `actor: "reviewer@hs-copilot.test"`, and `:211` has `createdBy: "reviewer@hs-copilot.test"`.
  - The same email appears in `app/mocks/fixtures/agentRuns.fixtures.ts:242` and `app/mocks/fixtures/batch.fixtures.ts:96`.
  - System entries use `"AI agent"`.
  - The decision handlers use `actorName = "Sam Rivera"` (`classifications.handlers.ts:51`, `app/mocks/support/decisionTransitions.ts:13-26`).

**2. Self detection**
- `pages/settings/ui/SettingsMembersPage.tsx:86-88`:
  ```ts
  function isSelf(member: Member): boolean {
    return session?.email === member.email;
  }
  ```
- It is a case-sensitive email comparison. It does not use `member.id` and `session.userId`.
- In the mock the ids do not match: `MOCK_SESSION.userId` is `"user_mock_1"` (`entities/session/model/sessionContext.ts:16`) and the matching member id is `"member_sam_rivera"`. Only the email matches (`"reviewer@hs-copilot.test"`).
- The mock DELETE handler also compares by email, lowercased: `members.handlers.ts:146`, `member.email.toLowerCase() === actorEmail`.

**3. Member zod schema** (`entities/member/model/member.schema.ts:3-22`)
- The role union is `z.enum(["admin", "reviewer", "analyst"])`.
- `memberSchema` is a plain `z.object`, so it is not strict and unknown keys are stripped. Its fields are:
  - `id: z.string()`
  - `name: z.string()`
  - `email: z.string()`
  - `role: memberRoleSchema`
  - `status: z.enum(["active", "invited"])`
  - `lastActiveAt: z.string().optional()`
- `lastActiveAt` is the only optional field.
- There is no `inviteToken` field. The contract's `inviteToken` would be silently dropped.
- The list schema `membersListResponseSchema` is `{ items: z.array(memberSchema), total: z.number(), page: z.number(), pageSize: z.number() }`.

**4. GET /members**
- `entities/member/api/member.query.ts:12` is `http.get("/members")`, with no query params (no page, pageSize, sort or search).
- The response is parsed with `membersListResponseSchema`, so it is the envelope, not an array.
- The query key is `["members","list"]` (`member.keys.ts`).
- The contract's default `pageSize` is 20. Because the UI sends none, a workspace with more than 20 members would only get the first page.

**5. Invite**
- Form fields (`SettingsMembersPage.tsx:319-356`):
  - Email, `type="email"`, placeholder `name@company.com`. It is trimmed and checked against `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`. The check does not lowercase the email and has no 254-character limit.
  - Role, a native select defaulting to `analyst`.
- The body is exactly `{ email, role }` (`pages/settings/api/members.mutation.ts:25-26`, `http.post("/members/invite", input)`).
- The response is parsed with `memberSchema`.
  - Status 201 versus 200 is not examined.
  - `inviteToken` is dropped by the schema, and no invite link is shown.
  - On success the cache is updated with an upsert by id (an existing id is replaced, a new one is appended), and the workspace query is invalidated.
  - The toast is `"Invitation sent"` (success tone).
- Resend (`SettingsMembersPage.tsx:144-152`):
  - It calls the same mutation with `{ email: member.email, role: member.role }`.
  - The menu item `"Resend invite"` appears only when `member.status === "invited"`, for every invited member (`:270-272`).
  - The success toast is `"Invitation sent again"`.
  - Any error gives the toast `"We couldn't resend the invitation."`, with no check of the error code.

**6. PATCH /members/:id**
- The body is `{ role }` (`members.mutation.ts:49`). The response is parsed with `memberSchema` and upserted into the cached list.
- On success the toast is `"Role updated"`. On any error the toast is `"We couldn't update the role."`. The error code is not inspected.
- The role `Select` is disabled when any of these holds: not admin, `isSelf`, last admin, or a role mutation is pending.

**7. DELETE /members/:id**
- The confirm modal (`:359-382`) has the title `"Remove member?"` and the description `` `${removeTarget.name} will lose access to this workspace.` ``. Its buttons are `Cancel` and `Remove` (reject variant).
- It does not mention that the account and sessions are deleted (contract follow-up 16).
- The modal closes first (`setRemoveTarget(null)`), then the mutation runs.
- On success the member is filtered out of the cache, `total` is set to the new length, and the workspace query is invalidated. The toast is `"Member removed"` with the `delete` tone. There is no Undo action.
- On any error the toast is `"We couldn't remove this member."`. The error code is not inspected.

**8. Error codes the members screens branch on**
- Only one code is handled: `plan_limit_reached` with `details.reason === "seats"`, in `SettingsMembersPage.tsx:133-137` via `parsePlanLimitError`.
  - It shows `PlanLimitNotice` inside the invite modal.
  - The text comes from `planLimitMessage` (`entities/workspace/lib/planLimit.ts:38-39`): `` `Your plan allows ${limit} people.` ``.
  - Other reasons or codes on invite give `"We couldn't send the invitation. Try again."` in the email field error.
- The members screens do not branch on `cannot_modify_self`, `last_admin`, `email_taken`, `forbidden`, `rate_limited`, `unauthenticated` or `invalid_invite`. A grep of non-test source finds none of them. The only hit is the test `entities/workspace/lib/planLimit.test.ts:19`.
- Client-side texts that stand in for those codes:
  - `"Enter a valid email address."`
  - Disabled titles: `"You can't change your own role."`, `"You can't demote the last admin."`, `"You can't remove yourself."`, `"You can't remove the last admin."`
  - Banner for non-admins: `"Only admins can manage members."`
- The mock's `plan_limit_reached` message `"This plan has reached its limit."` (`app/mocks/support/planLimitError.ts:17`) is never shown. The UI builds its own text.
- The `ApiError` class (`shared/api/http.ts:4-13`) carries `code`, `status` and `details`. The fallback code is `"unknown_error"`.

**9. Display**
- Columns are Name, Email, Role, Last active, Status. Name and email are rendered raw.
- `lastActiveAt` shows as `formatTime(member.lastActiveAt)`, or `"-"` when it is absent.
- Status shows a dot plus `"Active"` or `"Invited"`.
- An invited member has no special handling. The UI shows whatever `name` the server sends, so it would show the email address if the server follows the contract. The mock instead derives a name from the email (`nameFromEmail`, `members.handlers.ts:44-51`).
- The UI does no sorting. Order is the order returned. New invites are appended at the end of the cache.
- The mock does not sort by name either (contract: always sorted by name).

**10. Roles and disabled controls**
- I found no role guard on the members page or route. Every role sees the page. `isAdmin = session?.role === "admin"` (`:53`), so a missing role counts as non-admin.
- A non-admin sees a dismissible Banner (`:223-225`). For a non-admin these are disabled:
  - the Invite button (`:240`)
  - each role Select (`:189`)
  - the row actions IconButton (`:290`)
  - the Remove item (`:276`)
- For everyone, regardless of role:
  - Invite is also disabled when seats are full (`seatsUsed >= seats`).
  - Self and last-admin rows have the role Select and Remove disabled, with a tooltip.
- There is no distinction between reviewer and analyst on this page.

**11. MSW handlers versus docs/api-contract.md** (`app/mocks/handlers/members.handlers.ts`)
- **GET:** it returns the whole store as `{ items, total, page: 1, pageSize: membersStore.length }`.
  - It ignores `page` and `pageSize`.
  - It does not sort by name.
  - It does not check auth or role.
- **POST invite:**
  - Email is trimmed but not lowercased, and the check is just `includes("@")`.
  - The existing-email match is case-insensitive and returns 200 with the member. That matches the contract. It ignores the role, but the contract says "unchanged".
  - The seats count is `membersStore.length` (`seatsUsed()` in `plans.fixtures.ts:104`), with no invite expiry. Because of that, an expired invite counts as a seat and "resend of an expired invite" is not modeled.
  - A new member gets `id: member_${Date.now()}`, which is not a UUID.
  - A new member gets `name` derived from the email, where the contract says name equals the email.
  - No `inviteToken` is returned.
  - There is no `lastActiveAt` and no invite expiry.
  - Unknown body fields are not rejected with 422.
  - A missing `role` defaults to `analyst`, where the contract requires it.
  - Validation errors use `details: { email: "..." }`, not `{ issues: [{ path, message }] }`.
  - The seats refusal matches the contract shape (403, `details: { reason, limit, used }`).
- **PATCH:**
  - Demoting the last admin returns 422 `validation_error` with the message `"You can't demote the last admin."`. The contract says 409 `last_admin`.
  - Changing your own role is not blocked, where the contract gives 409 `cannot_modify_self`. The mock has no self check on PATCH.
  - Changing the role of an invited member is allowed, as in the contract.
  - Unknown fields are not rejected.
  - There is no admin-only (403) check.
- **DELETE:**
  - Removing yourself or the last admin returns 422 `validation_error`, with the messages `"You can't remove yourself."` and `"You can't remove the last admin."`. The contract says 409 `cannot_modify_self` and 409 `last_admin`.
  - Returns 204 on success, as in the contract.
  - Sessions and account deletion are not modeled.
- **Common:**
  - The 404 body is `{ error: { code: "not_found", message: "Member not found" } }`, which is fine.
  - No 401 or 403 role checks anywhere.
  - No `Origin` check.
  - No 429.
- **Fixtures:** four members (Alex Morgan admin, Mina Patel reviewer, Jordan Lee analyst, Sam Rivera admin). They have ids like `member_alex_morgan`, not UUIDs. They are unsorted, and none is `invited`.
- **Seats on the default plan:** the default mock plan is `team` with 5 seats and 4 members, so one invite fits.
- **Self id:** the mock member id (`member_sam_rivera`) differs from `MOCK_SESSION.userId` (`user_mock_1`).

**12. Plan names**
- `app/mocks/fixtures/plans.fixtures.ts:26`, `:39` and `:52` have `name: "Free"`, `name: "Solo"` and `name: "Team"`. The ids are `"free"`, `"solo"` and `"team"`.
- The zod enum `planIdSchema = z.enum(["free", "solo", "team"])` is in `entities/workspace/model/plans.schema.ts:3`.
- The same three strings appear only in tests, not in other non-test source. The Settings plan usage card tests expect `Free`, `Solo` and `Team`, and the demo-plan select options are `["Free", "Solo", "Team"]` (`SettingsGeneralPage.demoPlan.test.tsx:79`).
- The prices are 0, 1499 and 2999 cents.
- The seat limits are 1, 1 and 5.
```
