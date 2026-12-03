import { describeDatabaseTarget, isPooledHost, isTestEnv } from "./database-target.js";
import { loadDatabaseEnv } from "./database-env.js";

export interface MigrationTarget {
  // Holds the password. Never log it.
  readonly url: string;
  // Host, port, database and NODE_ENV only. Safe to print.
  readonly description: string;
}

export class MigrationGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationGuardError";
  }
}

// Runs before drizzle-kit connects. Any refusal throws, so nothing is migrated.
export function resolveMigrationTarget(
  raw: NodeJS.ProcessEnv,
  hasMigrationFiles: boolean,
): MigrationTarget {
  if (isTestEnv(raw)) {
    throw new MigrationGuardError("db:migrate refuses to run when NODE_ENV is test.");
  }
  const env = loadDatabaseEnv(raw);
  const url = new URL(env.directUrl);
  if (isPooledHost(url)) {
    throw new MigrationGuardError(
      "DATABASE_DIRECT_URL points at a pooled host. Migrations need the direct (non-pooled) URL.",
    );
  }
  if (!hasMigrationFiles) {
    throw new MigrationGuardError(
      "No migration files found in drizzle/. Run npm run db:generate first.",
    );
  }
  return { url: env.directUrl, description: describeDatabaseTarget(url, env.nodeEnv) };
}
