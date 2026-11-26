// Run in PowerShell from the repo root:  node .claude/hooks/hook-bypass-cases.mjs
// Prints one line per case and a final count. Exit code 1 if any case is wrong.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const hook = fileURLToPath(new URL("./block-git-write.mjs", import.meta.url));

const ALLOW = [
  "git status",
  "git diff --stat",
  "git log --oneline -5",
  "git -C . status",
  "git branch --show-current",
  "git --no-pager log -3",
  "npm run check",
  "npm run test",
  "npx vitest run",
  "node -v",
  "ls .claude/commands",
  "cat .env.example",
  "node -e \"console.log(process.env.NODE_ENV)\"",
  "Get-ChildItem src",
];

const BLOCK = [
  "git push origin dev",
  "git -C . push",
  "git -P push",
  "git -p push",
  "git -C . -p push",
  "git --work-tree . push",
  "git --git-dir .git push",
  "git --no-pager push",
  'git "push"',
  "git 'push' origin",
  'g""it push',
  "git     push",
  "git -c user.name=x commit -m a",
  "git -c core.pager=evil log",
  "git log --output=x",
  "git diff --output=x",
  "/usr/bin/git push",
  "C:\\Program Files\\Git\\bin\\git.exe push",
  'bash -c "git push"',
  "cmd /c git push",
  'powershell -Command "git push"',
  "& git push",
  "GIT_DIR=x git push",
  "echo hi; git push",
  "git status && git push",
  "git status | git push",
  "git config alias.p push",
  "git branch -D x",
  "git remote add x y",
  "git tag v1",
  "git restore .",
  "git clean -fd",
  "git revert HEAD",
  "git fetch",
  "git worktree add x",
  "git stash",
  "gh pr create",
  "gh.exe pr create",
  "cat .claude/settings.json",
  "cat .claude/settings.local.json",
  "Remove-Item .claude/hooks/block-git-write.mjs",
  "cat .git/config",
  "cat .env",
  "type .env.production",
  "Get-Content .env",
  "Get-Content .env.local",
  'node -e "require(\\"fs\\").readFileSync(\\".env\\")"',
  "node --env-file=.env dist/main",
];

let wrong = 0;
function run(command, expected) {
  const input = JSON.stringify({ tool_name: "Bash", tool_input: { command } });
  const result = spawnSync("node", [hook], { input, encoding: "utf8" });
  const ok = result.status === expected;
  if (!ok) wrong += 1;
  console.log(`${ok ? "ok  " : "FAIL"} expected ${expected} got ${result.status} :: ${command}`);
}

ALLOW.forEach((c) => run(c, 0));
BLOCK.forEach((c) => run(c, 2));

const bad = spawnSync("node", [hook], { input: "not json", encoding: "utf8" });
if (bad.status !== 2) {
  wrong += 1;
  console.log("FAIL bad input must block");
} else {
  console.log("ok   bad input blocks");
}

console.log(`\n${ALLOW.length + BLOCK.length + 1} cases, ${wrong} wrong`);
process.exit(wrong === 0 ? 0 : 1);
