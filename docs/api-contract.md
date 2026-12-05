# API contract

Contract version: 4 (2026-11-29). This file is identical in the API repo and the frontend repo. Every change raises the number and is made in both repos in the same week.

Base path `/api/v1`. The NestJS/FastAPI backend implements this. When it changes: update this file first, then zod schemas in `entities/*/model`, then MSW handlers. Errors: `{ "error": { "code": string, "message": string, "details"?: unknown } }`. Lists: `{ "items": T[], "total": number, "page": number, "pageSize": number }`.

## Endpoints

| Method                      | Path                                                           | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET                         | /health                                                        | cold-start check, public. 200 `{status:"ok"}`. From Phase 2 it runs a database ping (3 second limit) and returns 503 `service_unavailable` if the database is down                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET                         | /plans                                                         | public, no auth; returns `{items: Plan[]}` - a fixed list, no paging, unlike other list endpoints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET / PATCH                 | /workspace                                                     | workspace defaults and plan state: `{id, name, defaultJurisdiction, plan, limits, usage}`; PATCH is admin only and accepts a partial of `{name, defaultJurisdiction}` only (`name` 1 to 80 characters after trimming; `defaultJurisdiction` is the default destination; each classification or batch can choose another). Any other field gets 422. An empty body `{}` is a 200 no-op that writes nothing. PATCH returns 200 with the full workspace, the same shape as GET. The plan cannot be changed through the real API                                                                                                                                                                                                                                                                                                                                         |
| POST                        | /auth/sign-in, /auth/sign-up, /auth/reset, /auth/accept-invite | session, see "Auth and sessions"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| POST                        | /auth/sign-out                                                 | ends the session; 204 no body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| GET / PATCH                 | /me                                                            | GET: current user and workspaces (`Me` below), used to restore a session after a reload (no frontend caller yet). PATCH accepts `{name}`, returns `{name}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| GET                         | /classifications                                               | query: `search, status[], page, pageSize, sort, expiring`, see "Lists, sorting and filters". `expiring=true` returns only records whose `expiresAt` falls within the expiring window (see Expiry below); the same flag with `pageSize=1` backs a banner count via `total`. A record past `expiresAt` is absent from every list                                                                                                                                                                                                                                                                                                                                                                                                              |
| POST                        | /classifications                                               | body `{description: string, attributes: {material?: string, intendedUse?: string, origin?: string}, jurisdiction: Jurisdiction}`; creates and starts an agent run, 201 `{classificationId, agentRunId}`. Refused with 403 `plan_limit_reached` (reason `classifications`) if the plan's classification limit is already used; a refusal creates nothing and leaves usage unchanged. Limits: `description` 1 to 1000 characters after trimming, each attribute at most 200 characters. `attributes` is required (an empty object is fine), and an attribute that is empty or blank after trimming is treated as absent. Usage counts at creation, even if the run fails later (a retry does not count again)                                                                                                                                                                  |
| GET                         | /classifications/:id                                           | detail incl. candidates, evidence, auditTrail, path; unknown id, or an id past `expiresAt`, -> 404 `not_found`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| POST                        | /classifications/:id/decision                                  | body is a `DecisionInput` (see Decision rules). **200** returns the updated `Classification`. Violations -> 422 `validation_error` with `details`. Unknown id, or an id past `expiresAt`, -> 404 `not_found`. While the run is still working -> 409 `invalid_state`. Reviewer and admin only                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| DELETE                      | /classifications/:id                                           | hard delete, 204, the audit trail goes with it. Reviewer and admin only. The client may delay the call to give an undo grace window; there is no restore endpoint. Unknown id, or an id past `expiresAt`, -> 404 `not_found`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET                         | /agent-runs/:id                                                | poll steps (SSE later); returns the `AgentRun` shape below. A pure read: it never advances the run. A run is complete when every step is `"done"`; it is waiting on the user when `question` is present; it has failed when a step is `"failed"`. Unknown id -> 404 `not_found`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| POST                        | /agent-runs/:id/answer                                         | body `{optionIndex: number}` answers the clarifying question; returns the updated `AgentRun` with the question cleared and the run resumed. No question open -> 409 `no_open_question`; `optionIndex` not an integer or out of range -> 422 `validation_error`                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| POST                        | /agent-runs/:id/retry                                          | no body. Retries a failed run, returns 200 `AgentRun` with the failed step back to `active` and `error` cleared. Does not use quota again. A run that did not fail -> 409 `invalid_state`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| POST                        | /batches                                                       | multipart: `file`, `mapping`, `jurisdiction`; see "Batches and CSV". Refused with 403 `plan_limit_reached` before anything is created: reason `feature` if the plan allows no batch uploads at all, `batch_uploads` if this period's upload count is used up, `batch_rows` if the file's row count exceeds the plan's `maxRows`, `classifications` if the row count exceeds the plan's remaining classification quota. On success, 201 `Batch`, increments both `batchUploadsUsed` (by 1) and `classificationsUsed` (by the row count) - batch rows count toward the classification limit when the batch starts                                                                                                                             |
| GET                         | /batches/:id, /batches/:id/items                               | progress and rows (same filters as classifications, except `expiring`, which items accept but the UI does not send); `/items` never returns a row past its `expiresAt`. Items are classification summaries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| POST                        | /batches/:id/pause, /resume                                    | processing control, returns the updated `Batch`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| POST                        | /batches/:id/bulk-approve                                      | `{minConfidence}` (0 to 100), returns 200 `{approved, skipped}`. Reviewer and admin only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| GET / POST / PATCH / DELETE | /members, /members/invite, /members/:id                        | team. GET returns the list envelope, invited members included, sorted by name. `/members/invite` takes `{email, role}` (email trimmed and lowercased) and is checked for seats only after the idempotent existing-email short-circuit (an existing active member, or an invite that has not expired, never counts against seats; a resend of an expired invite is checked like a new invite); otherwise refused with 403 `plan_limit_reached` (reason `seats`) when active members plus unexpired invites already meet the plan's seat limit. A new invite returns 201 `Member`; an existing email returns 200 with that member. `PATCH /members/:id {role}` returns `Member`; `DELETE` returns 204 (see "Members"). Changes are admin only |
| GET / PUT                   | /review-rules                                                  | review rules, see "Review rules". `PUT` is admin only and is refused with 403 `plan_limit_reached` (reason `feature`) when `secondApproverChapters` is non-empty and the plan has no `secondApprover`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET                         | /evaluation/summary                                            | methodology numbers (flag `isSample`). Public, no session (no frontend caller yet)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET                         | /export/classifications                                        | CSV, see "Export" (no frontend caller yet)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Later, not built and not part of version 1: `GET /batches` (list of batches; Home does not use any batch endpoint), the `confidenceBand` filter (the UI does not send it), and the second approver flow.

## Conventions

- IDs are strings. Records use lowercase UUID v4. Agent run step ids are fixed slugs. Audit entry ids are unique. An id in a path that is not a lowercase UUID v4 (an uppercase one included) gives 404 `not_found`, the same as an unknown id.
- Length limits count JavaScript string length (UTF-16 code units), the same as the frontend's zod schemas, so one character outside the basic plane counts as 2.
- Timestamps are ISO 8601 UTC with milliseconds and `Z`, for example `2026-11-26T11:24:25.995Z`.
- `confidence` is a number from 0 to 100 with at most 1 decimal. It is the same scale for candidates and for review rule thresholds.
- HS codes are accepted with or without dots, spaces or hyphens (separators are ignored). The API always returns the dotted form: the first 4 digits, a dot, the next 2 digits, a dot, then the rest. Examples: `8518.30.0000` (10 digits), `8518.30.00` (EU, 8 digits), `8518.30.000000` (Turkey, 12 digits). Path levels: chapter `85`, heading `8518`, subheading `8518.30`, national the full code. Codes are stored as digits only, and clients compare the returned strings as they are.
- Request bodies are JSON (`Content-Type: application/json`), at most 100 KB. The CSV upload has its own limit (see Batches and CSV). A body over the limit gives 413 `payload_too_large`. Malformed JSON gives 400 `bad_request`. So does a body whose top level is a JSON string, number, boolean or `null`: it never reaches the field checks. Only an array reaches them, and gives 422 `validation_error`.
- A `POST`, `PUT` or `PATCH` request that has a body must use `Content-Type: application/json`, except the CSV upload, which uses `multipart/form-data`. Any other content type gives 400 `bad_request`.
- A JSON body or multipart text field with an unknown field gives 422 `validation_error` (issue message `Unknown field`). Unknown query parameters are ignored.
- A text field that contains the character U+0000 (NUL) gives 422 `validation_error` (issue message `Invalid character`), because the database cannot store it.
- Every response has `X-Request-Id`. Responses for signed-in users have `Cache-Control: no-store`. `GET /plans` and `GET /evaluation/summary` have `Cache-Control: public, max-age=300`.
- CORS allows only the configured frontend origins, with credentials, for `GET POST PUT PATCH DELETE`.
- Every `POST`, `PUT`, `PATCH` and `DELETE` request must carry an `Origin` header equal to one allowed frontend origin (exact match). A missing, `null` or other `Origin` gives 403 `forbidden`, also on public routes such as sign-in and sign-out. `GET` is not checked. The CORS preflight (`OPTIONS`) is not checked: it is answered by the CORS rules above.
- Order of checks, unless an endpoint lists its own: 403 `forbidden` for a bad `Origin` on a non-GET request, then 400 and 413 from the body parser, then 429 `rate_limited` (the four rate-limited auth routes only), 401 `unauthenticated`, 403 `forbidden` (role), 422 `validation_error`, 404 `not_found`, 409 state errors, 403 `plan_limit_reached`. A 422 that depends on the stored record (for example the code length of the record's own destination, or an `assigneeId` that must be an active member) comes after the 404, because the record must be found first.
- Public routes (no session): `GET /health`, `GET /plans`, `GET /evaluation/summary`, `POST /auth/sign-in`, `/auth/sign-up`, `/auth/reset`, `/auth/accept-invite`, `/auth/sign-out`. Every other route needs a session. The `Origin` check and the rate limits still apply to public routes.
- Success status codes: `200` for every GET, PUT, PATCH, and for `POST /auth/sign-in`, `/auth/reset`, `/classifications/:id/decision`, `/agent-runs/:id/answer`, `/agent-runs/:id/retry`, pause, resume, bulk-approve. `201` for `POST /auth/sign-up`, `/auth/accept-invite`, `/classifications`, `/batches` and a new invite. `200` for an invite of an existing email. `204` for sign-out and both DELETEs.

## Error codes

All errors use `{ "error": { "code", "message", "details"? } }`. Codes are stable.

| Code                     | Status | Used when                                                                                                                         |
| ------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `bad_request`            | 400    | Malformed JSON or wrong content type                                                                                              |
| `invalid_invite`         | 400    | Invite token is unknown, used or expired (same message for all)                                                                   |
| `unauthenticated`        | 401    | No session or expired session                                                                                                     |
| `invalid_credentials`    | 401    | Wrong email or password (same message for both)                                                                                   |
| `forbidden`              | 403    | Role not allowed, or `Origin` missing or not allowed on a non-GET request                                                         |
| `plan_limit_reached`     | 403    | See Limit errors                                                                                                                  |
| `not_found`              | 404    | Unknown id, other workspace, expired record, unknown route or method                                                              |
| `conflict`               | 409    | Generic state conflict                                                                                                            |
| `invalid_state`          | 409    | Action not allowed now (decision while the run is working, retry of a run that did not fail, pause or resume of a complete batch) |
| `nothing_to_undo`        | 409    | Second undo in a row                                                                                                              |
| `no_open_question`       | 409    | Answer sent but no question is open                                                                                               |
| `email_taken`            | 409    | Sign-up or accept-invite with an existing email                                                                                   |
| `last_admin`             | 409    | Removing or demoting the last admin when two admins act on each other at the same moment                                          |
| `cannot_modify_self`     | 409    | Removing or demoting yourself, even when you are the last admin                                                                   |
| `payload_too_large`      | 413    | JSON body over 100 KB or upload over 5 MB                                                                                         |
| `unsupported_media_type` | 415    | Upload is not a CSV                                                                                                               |
| `validation_error`       | 422    | Bad input                                                                                                                         |
| `invalid_csv`            | 422    | CSV cannot be used                                                                                                                |
| `rate_limited`           | 429    | Too many requests. `Retry-After` header and `details: { retryAfterSeconds }`                                                      |
| `internal_error`         | 500    | Anything unexpected. Generic message                                                                                              |
| `service_unavailable`    | 503    | Database not ready                                                                                                                |

`ai_service_unavailable` and `ai_service_timeout` appear only in `AgentRun.error.code`, never as the HTTP status of an endpoint, because runs are asynchronous.

`validation_error` details: `{ "issues": [ { "path": "attributes.origin", "message": "Too long" } ] }`. `path` uses dots, `""` means the whole body, one entry per problem, messages in English.

## Lists, sorting and filters

Applies to `GET /classifications`, `GET /batches/:id/items` and `GET /members`.

- `page` starts at 1 (default 1). `pageSize` default 20, maximum 500. A page past the end returns `items: []` with the real `total`. A value that is not a positive integer, or is over the maximum, gives 422.
- `sort=<field>` is ascending and `sort=-<field>` is descending, one field only. Fields: `updatedAt`, `createdAt`, `confidence`. Default `-updatedAt`. Ties break by `id`. An unknown field gives 422. `GET /members` is always sorted by name and has no `sort`: by the lowercased display name in byte order (a name that starts with an accented letter sorts after `z`), ties by `id`.
- `status` takes the four status values, comma-separated. `search` (max 200 characters) is a case-insensitive "contains" on description, suggested code and final code. A term made only of digits, dots, spaces and hyphens also matches the stored code with separators ignored (`8518.30` finds `8518.30.0000`), as well as the description. `expiring` is `true` or `false`, and `expiring=false` means no filter.
- An empty value (`status=`) means no filter. An invalid enum value gives 422. A bad value inside the comma-separated `status` list reports its issue `path` as `status.N`, where N is the position of that value in the list, counted from 0 (`status=approved,done` gives `status.1`).
- List items of `GET /classifications` and `GET /batches/:id/items` use the `Classification` shape as a summary: `candidates`, `evidence` and `auditTrail` are empty arrays and `path` is omitted. Use `GET /classifications/:id` for the full record.

## Types (zod schemas are the source; these are the shapes)

```ts
type Status = "approved" | "rejected" | "needs_review" | "pending";
type Jurisdiction = "US_HTS" | "EU_CN" | "UK_UKGT" | "CA_CCT" | "AU_WT" | "TR_GTIP";
interface Classification {
  id: string;
  workspaceId: string;
  description: string;
  sku?: string; // max 100, set only by batch upload
  attributes: { material?: string; intendedUse?: string; origin?: string };
  jurisdiction: Jurisdiction;
  suggestedCode: string;
  finalCode?: string;
  overridden: boolean;
  confidence: number;
  status: Status;
  candidates: Candidate[];
  evidence: Evidence[];
  auditTrail: AuditEntry[];
  createdAt: string;
  updatedAt: string;
  createdBy: string; // the creator's display name when the record was created, a copy like AuditEntry.actor
  model?: { version: string; isSample?: boolean };
  expiresAt: string;
  path?: PathLevel[];
  agentRunId?: string; // present while the run exists, see "Classification while the run works"
}
interface PathLevel {
  level: "chapter" | "heading" | "subheading" | "national";
  code: string;
  title: string;
  isSample?: boolean;
}
interface Candidate {
  code: string;
  title: string;
  confidence: number;
  reasoning: { title: string; body: string }[];
}
interface Evidence {
  kind: "tariff_text" | "ruling";
  title: string;
  reference: string;
  excerpt: string;
  sourceUrl?: string;
  isSample?: boolean;
}
interface AuditEntry {
  id: string;
  at: string;
  actor: string;
  action: string;
  detail: string;
}
interface AgentRun {
  id: string;
  classificationId: string;
  steps: {
    id: string;
    title: string;
    detail: string;
    state: "done" | "active" | "paused" | "waiting" | "failed";
  }[];
  question?: { text: string; options: { label: string; hint: string }[] };
  error?: {
    code: "ai_service_unavailable" | "ai_service_timeout" | "internal_error";
    message: string;
  };
}
interface Batch {
  id: string;
  filename: string;
  total: number;
  classified: number;
  failed: number;
  status: "processing" | "throttled" | "paused" | "complete";
  jurisdiction: Jurisdiction;
  startedAt: string;
}
interface BatchMapping {
  description: string; // required, a CSV header name
  sku?: string; // optional, a CSV header name
  material?: string; // optional, a CSV header name
}
interface BulkApproveResponse {
  approved: number;
  skipped: number;
}
interface Member {
  id: string; // created when the member is invited (at sign-up for the first admin), becomes the user id when the invite is accepted, never changes
  name: string; // the email address until an invited person accepts
  email: string;
  role: "admin" | "reviewer" | "analyst";
  status: "active" | "invited";
  lastActiveAt?: string; // set from the member's own authenticated requests, at most once every 5 minutes, so it can be up to 5 minutes old; absent while invited
  inviteToken?: string; // only in the POST /members/invite response, when a token is issued
}
type PlanId = "free" | "solo" | "team";
interface PlanLimits {
  classifications: { limit: number; period: "lifetime" | "month" };
  seats: number;
  batch: { uploadsPerMonth: number; maxRows: number }; // 0 and 0 = no batch access
  secondApprover: boolean;
  auditRetentionDays: number;
}
interface Plan {
  id: PlanId;
  name: string;
  priceMonthlyCents: number;
  limits: PlanLimits;
  isSample: boolean;
}
interface PlanUsage {
  classificationsUsed: number;
  batchUploadsUsed: number;
  seatsUsed: number;
  periodEnd?: string; // monthly plans only
}
interface Workspace {
  id: string;
  name: string;
  defaultJurisdiction: Jurisdiction;
  plan: PlanId;
  limits: PlanLimits;
  usage: PlanUsage;
}
interface ReviewRules {
  highlightAbove: number;
  requireReviewBelow: number;
  requireClarifyingQuestion: boolean;
  requireOverrideReason: boolean;
  secondApproverChapters: string[];
}
interface Session {
  userId: string;
  email: string;
  workspaceId: string;
  name?: string; // the real API always sends name, workspaceName and role
  workspaceName?: string;
  role?: Member["role"];
}
interface Me {
  userId: string;
  email: string;
  name: string;
  workspaces: { id: string; name: string; role: Member["role"] }[]; // one item for now
}
interface SignInRequest {
  email: string;
  password: string;
}
interface SignUpRequest {
  name: string;
  email: string;
  password: string;
}
interface AcceptInviteRequest {
  token: string;
  name: string;
  password: string;
}
interface ResetRequest {
  email: string;
}
interface AuthResponse {
  session: Session;
}
interface ResetResponse {
  ok: true;
}
interface EvaluationSummary {
  top3Recall: number;
  top1ExactMatch: number;
  reviewedTestCases: number;
  humanControlledRate: number;
  htsSnapshot: string;
  lastUpdatedAt: string;
  chapterRecall: { code: string; name: string; recallPercent: number }[];
  isSample: boolean;
}
```

Business rules the UI relies on: cannot remove or demote yourself or the last admin; override requires a reason when `requireOverrideReason` (default true); `overridden` items keep `status: 'approved'` with `finalCode`. `POST /members/invite` is idempotent: inviting an email that already belongs to a member returns that existing member unchanged (200) instead of creating a duplicate. The same call backs the Members tab's "Resend invite" action: for a member that is still `invited`, it issues a new token and returns the member with `inviteToken`. `Session.role` also gates the UI, but the server enforces the Roles section below, since a client can't be trusted to self-restrict. `AuditEntry.actor` and `Classification.createdBy` are display-name copies, so a later name change or a member removal does not change them.

## Auth and sessions

- `POST /auth/sign-in {email, password}` returns 200 `{session}` and sets the session cookie. Email: valid format, at most 254 characters. Password: 1 to 128 characters. Wrong email or wrong password gives the same 401 `invalid_credentials`.
- `POST /auth/sign-up {name, email, password}` creates a user, a workspace (name `<name>'s workspace` cut to its first 80 characters and trimmed at the end, plan `free`, default destination `US_HTS`, default review rules) and an `admin` member with the same id as the user, signs the user in and returns 201 `{session}`. Email is trimmed and lowercased. Name is 1 to 100 characters after trimming. Password is 8 to 128 characters. An existing email gives 409 `email_taken` (this reveals that the email exists, accepted because there is no email verification).
- `POST /auth/accept-invite {token, name, password}` checks a single-use invite token, creates the user with the invited member's id, makes the invited member `active` with that name, signs the user in and returns 201 `{session}`. Name and password follow the sign-up rules (the name is trimmed before the 1 to 100 check). A token lasts 7 days. A resend creates a new token and the old one stops working. A missing, empty or over 256 character token gives 422 `validation_error`. A well-formed token that is unknown, expired or already used gives 400 `invalid_invite`. An email that already has an account gives 409 `email_taken`.
- `POST /auth/reset {email}` is demo mode: it always returns 200 `{ok:true}`, whether or not the email exists. The email is validated like sign-in (trimmed and lowercased, valid format, at most 254 characters): an invalid one gives 422 `validation_error`. No email is sent and there is no second step. The UI must say "Password reset is disabled in this demo".
- `POST /auth/sign-out` returns 204 and deletes the session. It always sends a clearing cookie with the same name, `Path`, `SameSite`, `HttpOnly` and `Secure` attributes and an expired date, also when there was no session or the token was unknown. If the database fails while the session is deleted, it still sends the clearing cookie but answers 503 `service_unavailable`.
- `GET /me` returns `Me` and is used to restore a session. There is one workspace per user for now, so `workspaces` has one item and there is no switch endpoint. `PATCH /me {name}` returns `{name}`. Name is 1 to 100 characters after trimming.
- Session cookie `hs_session`: `HttpOnly`, `SameSite=Lax`, `Path=/`, no `Domain`, `Max-Age` 7 days, and `Secure` when the API runs in production (off in development and tests, so `http://localhost` works). The value is a random token and never appears in a JSON body. The expiry slides: the server moves it to 7 days from now, at most once every 5 minutes. The frontend reaches the API through a same-origin rewrite of `/api/*` on its own host, so the cookie is first-party. A cross-site cookie (`SameSite=None`) is not supported. The frontend sends `credentials: "include"`. The `Origin` check for non-GET requests is in Conventions.
- Rate limits, per client IP, fixed window: `POST /auth/sign-in`, `/auth/sign-up`, `/auth/reset` and `/auth/accept-invite` each have their own counter of 10 requests per 15 minutes. Every attempt counts, success or failure. Over the limit gives 429 `rate_limited` before body validation (422) and before any credential check (401), with a `Retry-After` header in seconds and `details: { retryAfterSeconds }`. Later targets, not built yet: creating a classification 30 per hour per user, every other route 300 per minute per user.
- Passwords: the length rules (sign-up and accept-invite 8 to 128, sign-in 1 to 128) count the password exactly as sent. No trimming and no composition rules.

## Members

- A member's `id` is created when the member is invited. The first admin gets their id at sign-up. When an invite is accepted, the new user gets the same id. The id never changes.
- An invite lasts 7 days. After that it stays `invited` and its token stops working (`invalid_invite`). An expired invite does not count toward `seatsUsed`. The admin can resend it, which issues a new token and makes it count again. A resend of an expired invite is refused with 403 `plan_limit_reached` (reason `seats`) when the plan has no free seat.
- `DELETE /members/:id` on an active member deletes their sessions and their user account in one transaction. Their next request gets 401 `unauthenticated`, and the email can be used again for sign-up or an invite. Their classifications and audit entries stay, because `createdBy` and `actor` are copies of the name. On an invited member it deletes the invite, and the token stops working.
- `lastActiveAt` is updated from the member's authenticated requests, at most once every 5 minutes. A new member gets it set at sign-up or when the invite is accepted.
- Removing or demoting yourself gives 409 `cannot_modify_self`, also when you are the only admin. Any `PATCH` on your own member id gives `cannot_modify_self`. `last_admin` is reached only when two admins act on each other at the same moment: exactly one succeeds, the other gets `last_admin`.
- A role change on an invited member is allowed. It applies when the invite is accepted and does not touch the token.
- `PATCH /members/:id` with the role the member already has (another member) is a 200 no-op that writes nothing.
- The `role` of a `POST /members/invite` request is used only for a new email. For an email that already belongs to a member it is ignored: the member keeps their role.

## Roles

Roles are enforced on the server. A role that is not allowed gets 403 `forbidden`.

| Action                                                                                                | analyst | reviewer | admin |
| ----------------------------------------------------------------------------------------------------- | ------- | -------- | ----- |
| View classifications, batches, library, export, members, review rules, workspace                      | yes     | yes      | yes   |
| Create classification, upload batch, pause or resume batch, answer agent question, retry a failed run | yes     | yes      | yes   |
| Decide (approve, reject, override, request info, undo), bulk approve                                  | no      | yes      | yes   |
| Delete classification                                                                                 | no      | yes      | yes   |
| Change members, roles, review rules, workspace name or default destination                            | no      | no       | yes   |

Second approver: only the plan check on `PUT /review-rules` exists. No status, audit action or approval flow depends on `secondApproverChapters` yet (defined later).

## Destinations

`Jurisdiction` is the destination customs territory: the import market whose tariff schedule applies. The field name stays `jurisdiction` everywhere in the API; the UI calls it "Destination". Each classification and each batch chooses its own destination. `workspace.defaultJurisdiction` (same six values) is only the default destination, the starting value for new classifications and batches; each one can choose another, and choosing another never changes the workspace default.

| Id        | UI label       | Import code length (digits)         |
| --------- | -------------- | ----------------------------------- |
| `US_HTS`  | United States  | 10                                  |
| `EU_CN`   | European Union | 10 (8, the CN level, also accepted) |
| `UK_UKGT` | United Kingdom | 10                                  |
| `CA_CCT`  | Canada         | 10                                  |
| `AU_WT`   | Australia      | 10                                  |
| `TR_GTIP` | Turkey         | 12                                  |

Digits only; separators (dots, spaces, hyphens) are ignored when counting. The first 6 digits are the international HS code, shared by all destinations; the remaining digits are national and differ by destination. A code supplied to `override` (and an `approve` code) is validated against the length rule of the classification's own destination, with 422 `validation_error` and `path: "code"`. Once real tariff data exists for a destination, a code that is not in its tariff is also 422 (message `Unknown code for this destination`). Sample destinations keep the length-only rule. This applies to every decision that carries a code (`approve` with a code, `override`), and only a line that can be imported under counts as being in the tariff (for the United States the 10 digit statistical line, not a heading or an 8 digit tariff line). Until a destination's data is imported it behaves as a sample destination. In this version only `US_HTS` can have real data (USITC HTS, public domain), the other five destinations stay sample.

Backend phase: only destinations with a verified data source will return real codes; the others stay sample only. For a destination without a verified source, every evidence item, the national path level and `model` are `isSample: true`, and `model.isSample` stays true until a real model version is connected. For a destination with real data, the `tariff_text` evidence is real (`isSample: false`, with the edition in `reference`), no `ruling` evidence is given (no ruling source is verified), and `model.isSample` is still true while the engine is the stub, because its confidences are fixed ranks and not probabilities.

Mock rule: a sample code has the real first 6 digits of the mock result and placeholder national digits (for example `8518.30.0000`). The placeholder digits are sample data (`isSample` on the model and evidence as today) and must never be presented as real tariff codes.

## Classification path

`Classification.path` is optional and lists the hierarchy of the effective code (`finalCode ?? suggestedCode`) from the chapter down to the national line, in that order: `chapter` (2 digits), `heading` (4), `subheading` (6), `national` (the full import code), each in the dotted form from Conventions. Each level has its `code` and a `title`; the last level's `code` equals the effective code. The server computes the path whenever a decision changes the effective code (`approve` with a code, `override`, `reject`) and stores it as a snapshot with the record. `undo` restores the snapshot saved before the last decision. So every response that returns a full `Classification` (`GET /classifications/:id` and `POST /classifications/:id/decision`) carries a path that matches its current code. The list endpoint does not include it. A record with no known path omits the field and the UI renders nothing for the block, never an error. `isSample: true` on a level marks placeholder data (for example the national digits of a sample code, see Destinations). For a destination with real data the levels take their titles from the tariff and are `isSample: false`, except a level whose title is not in the source data: it gets a plain label such as `Chapter 85` and stays `isSample: true`. The national title is the description of the line with its group headings below the subheading, joined with ` > ` (for example `Other: > Headphones and earphones`).

## Classification while the run works

From creation until the run finishes (and while it is failed), the classification has `status: "pending"`, `suggestedCode: ""`, `confidence: 0`, `candidates: []`, `evidence: []`, no `finalCode` and no `path`, and carries `agentRunId`. A decision in this period gives 409 `invalid_state`. When the run completes, the fields are filled, `status` becomes `needs_review` and the audit trail gets `research_completed`. A client treats `suggestedCode === ""` as "no result yet" (the detail page then shows "No candidates yet"). Confidence never changes a status: `highlightAbove` and `requireReviewBelow` only drive highlighting and flags in the UI.

## Decision rules

Body of `POST /classifications/:id/decision`, by action:

- `approve`: `{action, code?}`. `code` omitted means the suggested code.
- `reject`: `{action, reason}`. `reason` is required and non-empty.
- `override`: `{action, code, reason}`. `code` is required and in a valid HS format. `reason` is required and non-empty when the workspace's `requireOverrideReason` is true (the default), optional otherwise.
- `request_info`: `{action, assigneeId, note?}`. `assigneeId` must be the `id` of an active member of the same workspace, otherwise 422 (`path: "assigneeId"`). It is written into the audit entry `detail` (for example "Information requested from Mina") and is not stored as a field. No email is sent.
- `undo`: `{action}` and nothing else.
- `reason` is at most 1000 characters and `note` at most 500, counted after trimming (UTF-16 units, see Conventions).

The server (and the mock) applies exactly these transitions:

| Action         | Result                                                                                                                                                                                                                                                                                                                              |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approve`      | `status: approved`, `finalCode = code ?? suggestedCode`, `overridden: false`                                                                                                                                                                                                                                                        |
| `override`     | `status: approved`, `finalCode = code`, `overridden: true` (stays `approved`, never `rejected`)                                                                                                                                                                                                                                     |
| `reject`       | `status: rejected`, `finalCode` cleared, `overridden: false`                                                                                                                                                                                                                                                                        |
| `request_info` | `status: pending`                                                                                                                                                                                                                                                                                                                   |
| `undo`         | restores `status`, `finalCode`, `overridden` and `path` to their values immediately before the most recently applied `approve`/`override`/`reject`/`request_info` decision on this record; only one step of history is kept, so a second `undo` in a row with no decision in between returns 409 `{error:{code:"nothing_to_undo"}}` |

Any decision is allowed from `needs_review`, `pending`, `approved` and `rejected` (a reviewer can change their mind), except while the run is still working (409 `invalid_state`). Any reviewer or admin may undo, even if another person made the last decision.

Every decision appends exactly one `AuditEntry` (`id` unique, `at` = server now, `actor`, `action`, `detail`) to `auditTrail` and returns it in the response. `AuditEntry.action` is a stable code the UI maps to a title: `created`, `details_confirmed`, `research_completed`, `approved`, `overridden`, `rejected`, `info_requested`, `undone`.

- `actor` is the person's display name at the time (a copy, so removing a member does not change history), or `AI agent` for system entries. `detail` is an English sentence built by the server. Entries are never edited or deleted before the record expires. Order is oldest first.
- `created` is written at creation, `research_completed` when the run completes, `details_confirmed` when the user answers the agent's question. A bulk approve writes one `approved` entry per item (for example "Approved in bulk at 90% or higher").

## Agent runs

- `GET /agent-runs/:id` only reads. Poll about every 1 to 2 seconds. Stop when every step is `done`, when `question` is present, or when a step is `failed`. A run can be read as long as its classification exists and is not expired, then 404.
- Steps are an ordered list with stable ids and titles: `extract` "Extract product attributes", `search` "Search tariff headings", `notes` "Apply heading notes", `rank` "Rank candidates". Details are English text from the server.
- A question appears only when `requireClarifyingQuestion` is true and the agent is unsure, at most one per run. While it is open, the `notes` step is `paused`. A valid answer resumes the run and adds the audit entry `details_confirmed`.
- Step `state` also has `failed`. A failed run has one failed step and an `error: { code, message }`, where `code` is `ai_service_unavailable`, `ai_service_timeout` or `internal_error`. The classification stays `pending`.
- `POST /agent-runs/:id/retry` is allowed for every role, uses no quota, and is also how a failed batch row is retried.

## Batches and CSV

`POST /batches` is multipart with `file` (the CSV), `mapping` (JSON text, a `BatchMapping`) and `jurisdiction`. Each mapping value is a CSV header name. Only `description` is required. `intendedUse` and `origin` cannot be mapped.

CSV rules: UTF-8 (BOM allowed), comma or semicolon delimiter detected from the header line, header row required, quoted fields allowed, at most 5 MB, at most 500 data rows. Fully blank lines are ignored. A description is 1 to 1000 characters after trimming, `sku` at most 100, `material` at most 200.

Order of checks: file type (415), file size (413), the field checks (422 `validation_error`: an unknown text field, a bad `mapping` or `jurisdiction`, then a missing `file` with `path: "file"`), plan `feature`, `batch_uploads`, parse (422 `invalid_csv`), `batch_rows`, `classifications`. The 415 and 413 come while the upload is read, the file type check before the size check, so a file of the wrong type is 415 even when it is also too large. A file is accepted as a CSV when its name ends in `.csv` (any case) or its declared type is `text/csv`, `application/csv`, `application/vnd.ms-excel` or `text/plain`. Anything else is 415. A multipart body with a second file part, a file part under another name, or too many parts or fields is 400 `bad_request`. A file over 500 rows gets 403 `batch_rows` on every plan.

Reading the file: the bytes must be valid UTF-8 and must not contain a NUL byte (a spreadsheet saved under a `.csv` name), otherwise 422 `invalid_csv`. The delimiter is the more frequent of comma and semicolon outside quotes in the first non-blank line, and a tie or neither means a comma. The header is the first non-blank line. A quoted field may hold the delimiter, a line break and `""` for a quote. A quote inside an unquoted field, text after a closing quote, and a quote that is never closed are each one `invalid_csv` issue at that row (strict). A line that is empty or only white space is ignored. A file has at most 2000 lines counting blank ones and at most 50 columns, otherwise 422 `invalid_csv` (a file that already has more than 500 data rows in its first 2000 lines is 403 `batch_rows` instead). Mapping values are matched to the header names exactly (case-sensitive) after trimming both. Mapping keys other than `description`, `sku` and `material` are 422 `Unknown field`. A header name that appears twice is an `invalid_csv` issue at the header row.

Bad rows: the whole file is rejected with 422 `invalid_csv` and `details: { "issues": [ { "row": 7, "message": "Description is empty" } ] }` (first 20 problems). `row` is the line number as a spreadsheet shows it, so the header is row 1. Problems include an empty or too long description, a mapped header that is not in the file, a row with a different number of fields than the header, and no data rows. Nothing is created and no usage is used. The client removes rows with an empty description before it uploads (see Frontend follow-ups). A malformed `mapping` gives 422 `validation_error`.

- `Batch.failed` counts rows whose run failed. A row that is deleted (`DELETE /classifications/:id`) or removed by the expiry cleanup while it is still pending (it has no result yet) also counts in `failed`, in the same transaction as the removal, so the batch can still reach `complete`. A row that already has its result is not counted when it is removed. A batch is `complete` when `classified + failed = total`. `throttled` means processing is slowed by the AI service or a free-tier limit (the API does not produce it before the AI service is connected). Counters never go down, even when a row is deleted. A failed row is retried with `POST /agent-runs/:id/retry`.
- Rows created by a batch start with the placeholders from "Classification while the run works", and carry `sku` when mapped.
- Any member of the workspace can view a batch. A batch lives until the cleanup finds it has no items left, expired or deleted. Until then it can be read, and its counters never go down.
- `pause` and `resume` return the updated `Batch`. Pausing a paused batch or resuming a running one returns 200 unchanged. On a `complete` batch they give 409 `invalid_state`.
- `POST /batches/:id/bulk-approve {minConfidence}` approves only the rows of this batch with status `needs_review` and confidence at or above the number, with the suggested code and one `approved` audit entry each. Other rows are counted in `skipped`. Reviewer and admin only.

## Review rules

`PUT /review-rules` replaces all fields (all required). `highlightAbove` and `requireReviewBelow` are numbers from 0 to 100 and `requireReviewBelow <= highlightAbove` (a violation is 422 with `path: "requireReviewBelow"`). Any number in the range is accepted, with no limit on decimals. `secondApproverChapters` are unique 2-digit strings `"01"` to `"97"`. Defaults for a new workspace: `highlightAbove 90`, `requireReviewBelow 80`, `requireClarifyingQuestion true`, `requireOverrideReason true`, `secondApproverChapters []`.

## Export

`GET /export/classifications` takes the same filters as `GET /classifications` (`search`, `status`, `expiring`, `sort`, no paging) and returns every non-expired match, at most 10,000 rows ("newest first" means most recently updated first: without `sort` the default is `-updatedAt`, the same as the list). If there are more, it sends `X-Export-Truncated: true`.

Columns, in order: `id, createdAt, updatedAt, sku, description, material, intendedUse, origin, jurisdiction, suggestedCode, finalCode, overridden, confidence, status, createdBy`. The frontend has no export button or mock yet, so these columns are a server proposal that can change when the UI adds it. UTF-8 with BOM, comma, CRLF line ends, quoting per RFC 4180. A cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a leading `'`. `Content-Type: text/csv; charset=utf-8`. `Content-Disposition: attachment; filename="hs-copilot-classifications-YYYY-MM-DD.csv"`. Codes are dotted, so Excel may show `8518.30.0000` as a number.

## Plans

`GET /plans` is public (no auth) and returns a fixed catalog - `{items: Plan[]}`, with no paging, unlike every other list endpoint. The catalog is constants in code, one source. The real backend has no "API access" field; the Pricing page shows "Planned" as static copy for that row, never a value from this data.

Sample catalog (`isSample: true` on every plan):

| Plan   | Price / month | Classifications | Seats | Batch                          | Second approver | Audit retention |
| ------ | ------------- | --------------- | ----- | ------------------------------ | --------------- | --------------- |
| `free` | $0            | 5 lifetime      | 1     | none                           | no              | 30 days         |
| `solo` | $14.99        | 500 / month     | 1     | 3 uploads/month, 50 rows max   | no              | 365 days        |
| `team` | $29.99        | 1300 / month    | 5     | 10 uploads/month, 500 rows max | yes             | 730 days        |

`GET /workspace` reflects the workspace's current plan as `plan: PlanId`, `limits: PlanLimits` (that plan's limits, denormalized onto the workspace response so the UI never has to cross-reference `/plans`), and `usage: PlanUsage`. The plan cannot be changed through the real API - see Mock-only below for how the mock switches it.

## Expiry

Every `Classification` carries `expiresAt`, computed as `createdAt` plus the workspace plan's `auditRetentionDays`. Only `createdAt` is stored: `expiresAt` is computed when a record is read, so a plan change moves it at once. Once past `expiresAt` a record (and its audit trail) is deleted: it is absent from every list (`GET /classifications`, `GET /batches/:id/items`) and `GET /classifications/:id`, the decision endpoint, and `DELETE /classifications/:id` all return 404 `not_found` for it. Expired records are hidden at once and removed later by a cleanup that runs on write requests.

`GET /classifications?expiring=true` returns only records whose `expiresAt` falls within the expiring window, `N = min(30, auditRetentionDays / 3)` days from now (10 days on Free, 30 days on Solo and Team - without this cap, every Free record would always count as expiring, since 30/3 = 10 but a naive "within auditRetentionDays" window would include everything). A banner showing how many records are expiring soon uses this same flag with `pageSize=1` and reads `total` - there is no separate endpoint for the count.

## Limit errors

A plan-limit violation returns 403 with the dedicated code `plan_limit_reached` and a `details` object:

```json
{
  "error": {
    "code": "plan_limit_reached",
    "message": string,
    "details": { "reason": string, "limit": number, "used": number }
  }
}
```

`reason` is one of `"classifications" | "batch_uploads" | "batch_rows" | "seats" | "feature"`. Every check happens before anything is created or changed, so a refusal leaves usage counters unchanged. For reason `feature` there is no counter, so `limit` and `used` are both 0. The limit check and the usage increment happen in one database transaction with a lock, so two requests at the same moment can never pass the limit.

| Endpoint                | Checks (in order)                                                                                                                                                                                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /classifications` | `classifications` once `classificationsUsed >= limits.classifications.limit`                                                                                                                                                                                                                              |
| `POST /batches`         | `feature` if the plan allows no batch uploads at all (`uploadsPerMonth` and `maxRows` both 0); else `batch_uploads` if this period's uploads are used up; else `batch_rows` if the file's row count exceeds `maxRows`; else `classifications` if the row count exceeds the remaining classification quota |
| `POST /members/invite`  | `seats` once active members plus unexpired invites meet `limits.seats` - checked only after the idempotent existing-email case (an existing active member or an unexpired invite, including a "Resend invite" of it, never counts against seats; a resend of an expired invite is checked)                |
| `PUT /review-rules`     | `feature` when `secondApproverChapters` is non-empty and the plan's `secondApprover` is `false`                                                                                                                                                                                                           |

## Usage rules

`classificationsUsed` counts creations in the current period (lifetime for the Free plan). A month is a calendar month in UTC: `periodEnd` is the first instant of the next month, and on a new month `classificationsUsed` and `batchUploadsUsed` reset to 0 for monthly plans. The Free plan never resets. Batch rows count toward `classificationsUsed` when the batch starts (`POST /batches`, on success), not as each row finishes processing; the same success also increments `batchUploadsUsed` by 1. `seatsUsed` counts active members and invites that have not expired. An expired invite stays `invited` and is not counted until it is resent. Deleting a classification never reduces usage. After a downgrade, `used` may exceed the new plan's `limit` - the UI should not assume `used <= limit`. A new workspace starts on `free`.

## Mock-only

Not part of the real API. `PUT /__mock/plan` with body `{plan: PlanId}` switches the mock workspace's current plan, so every limit, usage figure and expiry calculation on `GET /workspace` and the classification endpoints immediately reflects the new plan. The mock's default plan is `team`. The mock also advances an agent run one step per poll and returns a full classification from creation; the real API does neither.

## Frontend follow-ups

Changes the frontend makes after the backend works. Contract-level changes are made first.

1. Real sign-in: send `credentials: "include"`, drop the mock session, and call `GET /me` to restore the session after a reload (no frontend caller yet). In production the API calls use a relative base URL through the rewrite, see item 17.
2. Handle `unauthenticated` (401): clear the session and go to sign-in. Handle `forbidden` and `rate_limited` (use `Retry-After`). Other codes keep the generic messages.
3. Reset page: change "We'll send a reset link to your work email." and "If that email matches a workspace, we've sent a reset link." to say password reset is disabled in this demo.
4. Invite: show the invite link built from `Member.inviteToken` (shown once), and add an accept-invite page that calls `POST /auth/accept-invite`.
5. Role gating for analysts: disable decide (approve, reject, override, ask for more info, undo), delete and bulk approve. Reviewer and admin stay as they are. Admin-only settings stay admin-only.
6. Field limits the server enforces: names 1 to 100, workspace name 1 to 80, sign-up password 8 to 128, email 254, material, intended use and origin 200 each, `sku` 100, description 1000. Add client checks where the UI has none. `requireReviewBelow` must not be above `highlightAbove`. Send no unknown request fields (for example on `PATCH /workspace`).
7. Compare override codes after normalising them (digits only). The server returns dotted codes, and `CodeText` must not format them again.
8. In-progress classification: a record can have `suggestedCode: ""`, empty arrays and `agentRunId`. The detail page already shows "No candidates yet" for this.
9. Agent run: add step state `failed` and the `error` object to the zod schema, stop polling when a step has failed, and add a retry button that calls `POST /agent-runs/:id/retry`.
10. Batch upload: build a cleaned CSV without empty-description rows before sending. Verify the real upload sends the cleaned file, not the original (recon did not show this). Show `invalid_csv` issues (row and message) from the server instead of the generic text.
11. Batch: the mapping `sku` is optional on the server even though the UI config requires it. Show the `failed` count and treat `complete` as `classified + failed = total`. Bulk approve: the server approves only `needs_review` rows, so the UI count (all rows that are not approved) must change to match. Read the `{approved, skipped}` response.
12. Lists: default `pageSize` is 20 on the server (the UI always sends its own), maximum 500. `sort` accepts `updatedAt`, `createdAt`, `confidence` with a `-` prefix. `confidenceBand` is later.
13. Zod: add `sku?`, `agentRunId?`, `inviteToken?` and `failed`. Check that the `Classification` zod schema is not strict, so the new optional keys do not break parsing.
14. MSW mocks follow the error code table and keep `PUT /__mock/plan`.
15. Still without a frontend caller: `GET /export/classifications` (no button and no mock, so the columns are a proposal), `GET /me` and `GET /evaluation/summary`.
16. Members and ids (contract version 3): removing an active member deletes their account and sessions, so the confirm text should say so. An expired invite stays `invited`, so keep "Resend invite" for every invited member. `seatsUsed` no longer counts expired invites. `lastActiveAt` can be up to 5 minutes old. The workspace name made at sign-up can be cut to 80 characters. `createdBy` is a display name: check that no code compares it with `userId`.
17. Same-origin rewrite (contract version 4): add a rewrite of `/api/*` to the API on the frontend host (Vercel rewrites) and use the relative base URL `/api/v1` in production. In development, `http://localhost:3000/api/v1` works because localhost ports are the same site.
18. Rate limits: `POST /auth/sign-in`, `/auth/sign-up`, `/auth/reset` and `/auth/accept-invite` return 429 with `Retry-After`. Show the wait time on those four forms.
19. Send the password exactly as typed, with no trimming. Removing or demoting yourself, even as the only admin, returns `cannot_modify_self`: handle it with the existing message.
20. Copy this file to the frontend repo and keep the version number the same in both.
