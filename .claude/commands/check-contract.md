---
description: Compare one module with docs/api-contract.md. Report only.
argument-hint: <module-slug>
---

Compare the module "$ARGUMENTS" with docs/api-contract.md. This is a report only. Do not change any file.

For every endpoint of this module in the contract, check the code and report:

1. Method and path match exactly (after the `/api/v1` prefix).
2. Request: every field, its type, required or optional, and the validation rules the contract states.
3. Response: every field name, type and optional field. Status codes (200, 201, 204, 4xx) match.
4. Business rules the contract states (limits, state transitions, idempotency, ordering of checks). Quote the rule and show where the code enforces it.
5. Error codes and statuses match the contract. The error shape is `{ error: { code, message, details? } }`.
6. Lists use `{ items, total, page, pageSize }` and comma-separated array params.
7. Anything the code does that the contract does not describe, and anything the contract describes that the code does not do.
8. Contract gaps: places where the contract is unclear and you had to guess. List each as a question for me.

Output a table: item, contract says, code does, status (ok, drift, missing, extra). End with a short summary. Do not fix anything unless I ask. If a fix means changing the contract, say so: the contract is changed first, by me.

Never use the long dash anywhere; use a plain hyphen.
