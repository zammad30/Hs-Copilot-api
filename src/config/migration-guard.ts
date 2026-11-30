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

const DEFAULT_PG_PORT = "5432";

// Runs before drizzle-kit connects. Any refusal throws, so nothing is migrated.
export function resolveMigrationTarget(
  raw: NodeJS.ProcessEnv,
  hasMigrationFiles: boolean,
): MigrationTarget {
  if (raw.NODE_ENV === "test") {
    throw new MigrationGuardError("db:migrate refuses to run when NODE_ENV is test.");
  }
  const env = loadDatabaseEnv(raw);
  const url = new URL(env.directUrl);
  if (url.hostname.includes("-pooler")) {
    throw new MigrationGuardError(
      "DATABASE_DIRECT_URL points at a pooled host. Migrations need the direct (non-pooled) URL.",
    );
  }
  if (!hasMigrationFiles) {
    throw new MigrationGuardError(
      "No migration files found in drizzle/. Run npm run db:generate first.",
    );
  }
  const port = url.port === "" ? DEFAULT_PG_PORT : url.port;
  const database = decodeURIComponent(url.pathname.slice(1));
  return {
    url: env.directUrl,
    description: `${url.hostname}:${port}/${database} (NODE_ENV=${env.nodeEnv})`,
  };
}
