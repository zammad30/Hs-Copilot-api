// The "database-imports" rule: only repositories and the database folder may
// import the database driver, the ORM or anything inside src/database.
// A pure function (no file reads, no process), so a Vitest test can call it.
// docs/architecture.md, module rule 4. Used by scripts/check-rules.mjs.
import { posix } from "node:path";

export const DATABASE_IMPORT_RULE = "database-imports";

const DATABASE_DIR = "src/database";
// The seed context and the tariff import context wire the database around their
// module the way app.factory.ts does. Only these exact paths, no other file of those
// folders.
const EXEMPT_FILES = new Set([
  "src/main.ts",
  "src/app.factory.ts",
  "src/app.module.ts",
  "src/modules/seed/seed.context.ts",
  "src/modules/tariff/tariff-import.context.ts",
]);
// Packages that only repositories may import (also their sub paths).
const FORBIDDEN_PACKAGE = /^(?:drizzle-orm|drizzle-kit|pg)(?:\/|$)/;
// Inside src/database, services may import these two files and nothing else.
// The runner in any form (it is the injected provider). The Transaction handle
// only as "import type", so a service cannot call executorOf or openTransaction.
const ANY_FORM_ALLOWED = new Set(["src/database/transaction-runner.js"]);
const TYPE_ONLY_ALLOWED = new Set(["src/database/transaction.js"]);

const STATEMENT_START = /^\s*(?:import|export)\b/;
const TYPE_ONLY_START = /^\s*(?:import|export)\s+type\b/;
const FROM_SPECIFIER = /\bfrom\s+["']([^"']+)["']/;
const SIDE_EFFECT_SPECIFIER = /^\s*import\s+["']([^"']+)["']/;
const DYNAMIC_SPECIFIER = /\bimport\(\s*["']([^"']+)["']\s*\)/;

function isCovered(file) {
  return file.startsWith("src/") && file.endsWith(".ts");
}

function isExempt(file) {
  return (
    !isCovered(file) ||
    file.startsWith(`${DATABASE_DIR}/`) ||
    file.endsWith(".repository.ts") ||
    file.endsWith(".spec.ts") ||
    EXEMPT_FILES.has(file)
  );
}

function isCommentLine(line) {
  const trimmed = line.trim();
  return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*");
}

function readSpecifier(line) {
  const from = FROM_SPECIFIER.exec(line);
  if (from?.[1] !== undefined) return { specifier: from[1], isDynamic: false };
  const sideEffect = SIDE_EFFECT_SPECIFIER.exec(line);
  if (sideEffect?.[1] !== undefined) return { specifier: sideEffect[1], isDynamic: false };
  const dynamic = DYNAMIC_SPECIFIER.exec(line);
  if (dynamic?.[1] !== undefined) return { specifier: dynamic[1], isDynamic: true };
  return undefined;
}

function resolveRelative(file, specifier) {
  return posix.normalize(posix.join(posix.dirname(file), specifier));
}

function isInsideDatabaseDir(resolved) {
  return resolved === DATABASE_DIR || resolved.startsWith(`${DATABASE_DIR}/`);
}

// Returns the reason text, or undefined when the import is allowed.
function describeProblem(file, specifier, isTypeOnly) {
  if (FORBIDDEN_PACKAGE.test(specifier)) {
    return `imports "${specifier}"; only repositories may use the database`;
  }
  if (!specifier.startsWith(".")) return undefined;
  const resolved = resolveRelative(file, specifier);
  if (!isInsideDatabaseDir(resolved) || ANY_FORM_ALLOWED.has(resolved)) return undefined;
  if (TYPE_ONLY_ALLOWED.has(resolved)) {
    return isTypeOnly
      ? undefined
      : `imports "${specifier}" as a value; outside repositories only "import type { ... }" is allowed from it`;
  }
  return `imports "${specifier}" (src/database); only repositories may use the database`;
}

// filePath is relative to the repository root. Returns one entry per bad import:
// { file, line, rule, message }. The message holds only the file, the line, the
// rule and the import specifier, never other text of the file.
export function findDatabaseImportViolations(filePath, text) {
  const file = filePath.replaceAll("\\", "/");
  if (isExempt(file)) return [];

  const violations = [];
  // A multi-line import has its "from" on a later line, so the line that starts
  // the statement decides whether it is "import type".
  let statementStart = "";
  text.split(/\r?\n/).forEach((line, index) => {
    if (isCommentLine(line)) return;
    if (STATEMENT_START.test(line)) statementStart = line;
    const found = readSpecifier(line);
    if (found === undefined) return;
    const isTypeOnly = !found.isDynamic && TYPE_ONLY_START.test(statementStart);
    const reason = describeProblem(file, found.specifier, isTypeOnly);
    if (reason === undefined) return;
    violations.push({
      file,
      line: index + 1,
      rule: DATABASE_IMPORT_RULE,
      message: `${file}:${index + 1}  rule "${DATABASE_IMPORT_RULE}": ${reason}`,
    });
  });
  return violations;
}
