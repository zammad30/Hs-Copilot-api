---
description: Plan one backend module or task. No code, no file changes.
argument-hint: <module-slug or short task description>
---

Plan this backend task: $ARGUMENTS

This is a planning step only. Do not create, edit or delete any file. Do not install anything. Do not run git.

1. Read CLAUDE.md, docs/architecture.md, docs/workflow.md, docs/decisions.md and the parts of docs/api-contract.md that cover this task. Read the existing code that this task touches.
2. If the task needs something from the "Open" list in docs/decisions.md, stop and propose options with pros, cons and a recommendation. Do not plan around a guess.
3. Write the plan with these headings:
   - **Goal**: one or two sentences.
   - **Contract**: the endpoints, request and response shapes, status codes and error codes this task covers. Quote the contract rules. List every gap, contradiction or question about the contract.
   - **Files**: every file to create or modify, one line each saying why.
   - **Rules**: the business rules and state transitions, in plain steps.
   - **Authorization**: for each route, which roles may call it, and how workspace isolation is enforced.
   - **Validation and errors**: what is validated, and which error code each failure returns.
   - **Tests**: the exact list of test cases (unit and e2e).
   - **Dependencies**: any new or changed package (needs my approval), or "none".
   - **Risks**: free tier, Windows, ESM, anything that may not work.
4. Explain any new Nest idea you use in two simple sentences.
5. Stop and wait for my approval. End with "Waiting for your approval."

Never use the long dash anywhere; use a plain hyphen.
