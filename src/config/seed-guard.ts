import {
  databaseNameOf,
  describeDatabaseTarget,
  isPooledHost,
  isTestEnv,
} from "./database-target.js";
import { loadSeedEnv } from "./seed-env.js";
import type { SeedEnv } from "./seed-env.js";

export type SeedRefusalReason = "test_env" | "pooled_host" | "test_database";

// Fixed texts. They never contain a value that was read.
export const SEED_REFUSAL_MESSAGES: Readonly<Record<SeedRefusalReason, string>> = Object.freeze({
  test_env: "db:seed refuses to run when NODE_ENV is test.",
  pooled_host:
    "DATABASE_DIRECT_URL points at a pooled host. Seeding needs the direct (non-pooled) URL.",
  test_database: "The database name looks like a test database. db:seed refuses it.",
});

export class SeedGuardError extends Error {
  readonly reason: SeedRefusalReason;

  constructor(reason: SeedRefusalReason) {
    super(SEED_REFUSAL_MESSAGES[reason]);
    this.name = "SeedGuardError";
    this.reason = reason;
  }
}

export interface SeedTarget {
  // Holds the URL password and the seed password. Never log or print it.
  readonly env: SeedEnv;
  // Host, port, database and NODE_ENV only. Safe to print.
  readonly description: string;
}

// Runs before anything connects. Any refusal throws, so nothing is seeded. The
// order: NODE_ENV test, invalid environment (a ConfigError), pooled host, a
// database whose name contains "test" in any case (so a name such as "latest"
// is refused too, which is the safe direction).
export function resolveSeedTarget(raw: NodeJS.ProcessEnv): SeedTarget {
  if (isTestEnv(raw)) {
    throw new SeedGuardError("test_env");
  }
  const env = loadSeedEnv(raw);
  const url = new URL(env.directUrl);
  if (isPooledHost(url)) {
    throw new SeedGuardError("pooled_host");
  }
  if (databaseNameOf(url).toLowerCase().includes("test")) {
    throw new SeedGuardError("test_database");
  }
  return { env, description: describeDatabaseTarget(url, env.nodeEnv) };
}
