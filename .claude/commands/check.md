---
description: Run the full check in PowerShell and report the result.
---

Run the project check.

1. Run `npm run check` through PowerShell, not the bash shell. If you only have the bash tool, run it as `powershell -NoProfile -Command "npm run check"`.
2. If it passes, say so in one line and list which steps ran.
3. If it fails, show the failing step and the relevant lines of output. Then:
   - If the failure was caused by the current task, fix it and run the check again.
   - If it was not caused by the current task, do not fix it. Report it and ask me.
4. Format only the files you changed with `npx prettier --write <files>`. Never run `npm run format`.
5. Do not add suppression comments, `any`, or `@ts-ignore` to make the check pass.
6. When the check passes, end with a suggested Conventional Commit message and nothing else git-related.

Never use the long dash anywhere; use a plain hyphen.
