// PreToolUse hook for the Bash and PowerShell tools.
// Exit code 2 blocks the call and sends the message back to Claude.
// It reads the whole command text, so wrappers such as cmd /c, bash -c or
// powershell -Command are caught too.
//
// Rules:
// 1. Only read-only git subcommands are allowed (allowlist: unknown ones are blocked).
//    Git options that run programs or write files (-c, --output, --exec-path) are blocked.
// 2. The gh CLI is blocked.
// 3. No shell command may touch .claude/settings*, .claude/hooks or the .git folder.
// 4. No shell command may touch env files (.env, .env.local ...). .env.example is allowed.
// This stops accidents and casual workarounds. It is not a wall against a determined bypass.

const READ_ONLY_GIT = new Set([
  "status", "diff", "log", "show", "blame", "ls-files",
  "rev-parse", "describe", "shortlog", "grep", "ls-tree",
]);

// Git options that take a separate value, so the value is not mistaken for the subcommand.
const GIT_VALUE_FLAGS = new Set([
  "-C", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env",
]);

function block(reason) {
  console.error(`Blocked: ${reason} The user does all git and GitHub work.`);
  process.exit(2);
}

const baseName = (word) => word.replace(/^.*[\\/]/, "").replace(/\.exe$/, "");

function checkGit(text) {
  // Remove quotes first, so git "push" and g""it push look like git push.
  // Keep the case: git -C (path, safe) is not the same as git -c (runs config).
  const cleaned = text.replace(/["'`^]/g, "");
  const segments = cleaned.split(/[;&|()<>{}\r\n]+/);
  for (const segment of segments) {
    const words = segment.split(/\s+/).filter(Boolean);
    words.forEach((word, i) => {
      if (baseName(word).toLowerCase() !== "git") return;
      const rest = words.slice(i + 1);
      const lower = (w) => w.toLowerCase();
      if (rest.some((w) => w === "-c" || lower(w).startsWith("--output") || lower(w).startsWith("--exec-path"))) {
        block("git options that run programs or write files are not allowed.");
      }
      let j = 0;
      while (j < rest.length && rest[j].startsWith("-")) {
        j += GIT_VALUE_FLAGS.has(rest[j]) ? 2 : 1;
      }
      const sub = rest[j]?.toLowerCase();
      if (sub === undefined) return;
      const isBranchRead = sub === "branch" && rest.includes("--show-current");
      if (!READ_ONLY_GIT.has(sub) && !isBranchRead) {
        block(`"git ${sub}" is not a read-only git command.`);
      }
    });
  }
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (raw += chunk));
process.stdin.on("end", () => {
  let text = "";
  try {
    const input = JSON.parse(raw).tool_input ?? {};
    text = typeof input.command === "string" ? input.command : JSON.stringify(input);
  } catch {
    block("the hook could not read its input.");
  }

  // 1. git.
  checkGit(text);

  // 2. gh CLI (any path, any quoting).
  const noQuotes = text.toLowerCase().replace(/["'`^]/g, "");
  if (noQuotes.split(/[\s;&|()<>{}]+/).some((w) => baseName(w) === "gh")) {
    block("the gh CLI is not allowed.");
  }

  // 3. Protected paths.
  if (/\.claude[\\/]+(settings|hooks)/i.test(text)) {
    block("the Claude settings and hooks are protected.");
  }
  if (/\.claude(?=$|[\s"'`;|&)])/i.test(text)) {
    block("the .claude folder is protected.");
  }
  if (/(^|[\s"'`=\\/])\.git(?=$|[\s"'`\\/;|&)])/i.test(text)) {
    block("the .git folder is protected.");
  }

  // 4. Env files. .env.example is the only one allowed.
  const envFile = /(^|[\s"'`=\\/])\.env(?!\.example(?=$|[\s"'`\\/;|&)]))(?=$|\.[\w.-]+|[\s"'`\\/;|&)])/i;
  if (envFile.test(text)) {
    block("env files are protected.");
  }
});
