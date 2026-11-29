import { existsSync, readdirSync } from "node:fs";
import { defineConfig } from "drizzle-kit";
import { resolveMigrationTarget } from "./src/config/migration-guard.js";
import { readToolingEnv } from "./src/config/tooling-env.js";

const OUT = "./drizzle";

function hasSqlFiles(dir: string): boolean {
  return (
    existsSync(dir) &&
    readdirSync(dir, { recursive: true, encoding: "utf8" }).some((name) => name.endsWith(".sql"))
  );
}

// Used by db:migrate only. The guards run while this file loads, before
// drizzle-kit connects, and a refusal throws.
const target = resolveMigrationTarget(readToolingEnv(), hasSqlFiles(OUT));
process.stderr.write(`db:migrate target: ${target.description}\n`);

export default defineConfig({
  dialect: "postgresql",
  out: OUT,
  migrations: { table: "__drizzle_migrations", schema: "drizzle" },
  dbCredentials: { url: target.url },
});
