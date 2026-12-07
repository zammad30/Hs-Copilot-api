// Project rules that the linter cannot enforce. Runs as part of "npm run lint".
//   1. No suppression comments, no enums, no "export *" barrels in code files.
//   2. No long dash character in any text file.
//   3. Database imports only in repositories (scripts/database-import-rule.mjs).
// Uses only Node built-ins, so it works the same in PowerShell, bash and CI.
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { findDatabaseImportViolations } from "./database-import-rule.mjs";

const ROOT = process.cwd();
const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".git", "data"]);
const SKIP_FILES = new Set(["package-lock.json"]);
const CODE_EXT = new Set([".ts", ".mts", ".js", ".mjs", ".cjs"]);
const TEXT_EXT = new Set([...CODE_EXT, ".md", ".json", ".yml", ".yaml", ".txt"]);

// Built from pieces so this file does not match its own checks.
const LONG_DASH = String.fromCharCode(0x2014);
const SUPPRESSIONS = [
  ["eslint", "-disable"],
  ["oxlint", "-disable"],
  ["@ts", "-ignore"],
  ["@ts", "-nocheck"],
  ["@ts", "-expect-error"],
].map((parts) => parts.join(""));
const ENUM = new RegExp(["\\benum\\s+", "\\w+\\s*\\{"].join(""));
const BARREL = new RegExp(["^\\s*export\\s+\\*", "\\s+from"].join(""));

function walk(dir, files = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name), files);
    } else if (!SKIP_FILES.has(entry.name)) {
      files.push(join(dir, entry.name));
    }
  }
  return files;
}

const problems = [];
for (const file of walk(ROOT)) {
  const ext = extname(file);
  if (!TEXT_EXT.has(ext)) continue;
  const name = relative(ROOT, file).replaceAll("\\", "/");
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const where = `${name}:${index + 1}`;
    if (line.includes(LONG_DASH)) {
      problems.push(`${where}  long dash found, use a plain hyphen`);
    }
    if (!CODE_EXT.has(ext)) return;
    for (const marker of SUPPRESSIONS) {
      if (line.includes(marker)) problems.push(`${where}  suppression comment "${marker}" is not allowed`);
    }
    if (ENUM.test(line)) problems.push(`${where}  enums are not allowed, use a union type or "as const"`);
    if (BARREL.test(line)) problems.push(`${where}  barrel re-export is not allowed`);
  });
  if (ext === ".ts") {
    for (const violation of findDatabaseImportViolations(name, text)) {
      problems.push(violation.message);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} rule problem(s).`);
  process.exit(1);
}
console.log("check-rules: ok");
