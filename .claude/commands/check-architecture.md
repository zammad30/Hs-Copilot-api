---
description: Audit the code against CLAUDE.md and docs/architecture.md. Report only.
---

Audit the backend. This is a report only. Do not change any file. Do not run git write commands.

Check the current code against CLAUDE.md and docs/architecture.md and report every problem with file and line:

1. **Layers**: business rules inside controllers, database access outside repositories, deep imports between modules, circular imports, `forwardRef`.
2. **Authorization**: any route without an explicit guard or explicit public marker. Role checks that happen only in the controller. Any `workspaceId` or `userId` taken from the request instead of the session.
3. **Isolation**: any query on workspace data without a `workspaceId` filter. Any response that could reveal a record from another workspace.
4. **Validation**: any input (body, query, params, headers, files) not validated at the boundary. Any response not built from a schema or mapper.
5. **Errors**: any error that does not use the contract shape, any leaked internal detail, any empty catch, any floating promise.
6. **Secrets and logs**: hard-coded secrets, `.env` reads, logging of secrets or personal data, `console` use.
7. **Types and style**: `any`, `!`, enums, suppression comments, `export *`, barrel files, commented-out code, long dash.
8. **Dependencies and config**: packages or config changes that were not approved.
9. **Tests**: routes or rules without tests for success, validation, unauthenticated, wrong role, wrong workspace, not found.
10. **Free tier and Windows**: state kept only in memory, files written to disk, bash-only scripts.

Output a table: severity (high, medium, low), place, problem, suggested fix. End with a short summary and the three most important fixes. Do not fix anything unless I ask.

Never use the long dash anywhere; use a plain hyphen.
