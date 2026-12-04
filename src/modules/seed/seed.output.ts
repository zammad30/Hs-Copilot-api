import type { ConfigProblem } from "../../config/load-env.js";
import { SEED_REFUSAL_MESSAGES } from "../../config/seed-guard.js";
import type { SeedRefusalReason } from "../../config/seed-guard.js";
import { DEMO_PEOPLE, DEMO_PLAN, DEMO_WORKSPACE_NAME } from "./seed.plan.js";
import { SAMPLE_COUNT } from "./seed.samples.js";

// The text db:seed prints. Every function returns fixed text plus, at most, the
// description of the target (host, port, database, NODE_ENV), a refusal reason
// code, config problems (a variable name and a fixed rule text, never a value)
// or an error code. No function takes an error message, an error object, the
// password, a hash or a token, so none of them can print one.

const SAFE_CODE = /^[A-Za-z0-9]{1,16}$/;
const MISSING_TABLE_CODE = "42P01";

export function formatTargetLine(description: string): string {
  return `db:seed target: ${description}\n`;
}

export function formatSeeded(description: string): string {
  const lines = DEMO_PEOPLE.map((person) =>
    person.status === "active"
      ? `  ${person.name} <${person.email}> ${person.role}, active`
      : `  ${person.name} <${person.email}> ${person.role}, invited (no token is shown, an admin can resend the invite)`,
  );
  return [
    `Seeded the demo workspace "${DEMO_WORKSPACE_NAME}" (plan ${DEMO_PLAN}) on ${description}.`,
    ...lines,
    "Every active user has the password from SEED_PASSWORD. It is not shown.",
    sampleLine(),
    "",
  ].join("\n");
}

function sampleLine(): string {
  return `Added ${SAMPLE_COUNT} sample classifications (sample data, not real tariff codes) and the matching usage.`;
}

// A complete demo that had no classifications: only the samples were added.
export function formatToppedUp(description: string): string {
  return [
    `The demo workspace "${DEMO_WORKSPACE_NAME}" already exists on ${description}. Its members were not changed.`,
    sampleLine(),
    "",
  ].join("\n");
}

export function formatAlreadySeeded(description: string): string {
  return `The demo data already exists on ${description}, with sample classifications. Nothing was changed.\n`;
}

export function formatPartial(): string {
  return [
    "Refusing to seed: some demo emails already exist but they are not one complete demo workspace.",
    "Nothing was changed. Use an empty database or remove them.",
    "",
  ].join("\n");
}

export function formatRefusal(reason: SeedRefusalReason): string {
  return `db:seed refused: ${SEED_REFUSAL_MESSAGES[reason]}\n`;
}

// The problems of a ConfigError: variable names and the fixed rule texts of the
// env schemas, which never contain the value that was read.
export function formatConfigProblems(problems: readonly ConfigProblem[]): string {
  const lines = problems.map((problem) => `  - ${problem.variable}: ${problem.message}`);
  return ["db:seed refused: invalid environment configuration:", ...lines, ""].join("\n");
}

export function formatCloseFailure(): string {
  return "The database connection could not be closed cleanly. Check the data before you run db:seed again.\n";
}

// The code is printed only when it looks like a database or system code (letters
// and digits, at most 16), so nothing else can get in through it.
export function formatFailure(code: string | undefined): string {
  const shown = code !== undefined && SAFE_CODE.test(code) ? code : "none";
  const lines = [`Seeding failed (code ${shown}). Nothing was written.`];
  if (shown === MISSING_TABLE_CODE) {
    lines.push("Run npm run db:migrate first.");
  }
  lines.push("");
  return lines.join("\n");
}
