import type { AppConfig } from "./app-config.js";
import {
  databaseNameOf,
  describeDatabaseTarget,
  isPooledHost,
  isTestEnv,
} from "./database-target.js";
import { loadDatabaseEnv } from "./database-env.js";
import type { DatabaseToolingEnv } from "./database-env.js";

export type TariffImportRefusalReason = "test_env" | "pooled_host" | "test_database";

// Fixed texts. They never contain a value that was read.
export const TARIFF_IMPORT_REFUSAL_MESSAGES: Readonly<Record<TariffImportRefusalReason, string>> =
  Object.freeze({
    test_env: "db:tariff-import refuses to run when NODE_ENV is test.",
    pooled_host:
      "DATABASE_DIRECT_URL points at a pooled host. The import needs the direct (non-pooled) URL.",
    test_database: "The database name looks like a test database. db:tariff-import refuses it.",
  });

export class TariffImportGuardError extends Error {
  readonly reason: TariffImportRefusalReason;

  constructor(reason: TariffImportRefusalReason) {
    super(TARIFF_IMPORT_REFUSAL_MESSAGES[reason]);
    this.name = "TariffImportGuardError";
    this.reason = reason;
  }
}

export interface TariffImportTarget {
  // Holds the URL password. Never log or print it.
  readonly env: DatabaseToolingEnv;
  // Host, port, database and NODE_ENV only. Safe to print.
  readonly description: string;
}

// Runs before anything connects, the same checks as db:seed: NODE_ENV test, an
// invalid environment (a ConfigError), a pooled host, and a database whose name
// contains "test" in any case.
export function resolveTariffImportTarget(raw: NodeJS.ProcessEnv): TariffImportTarget {
  if (isTestEnv(raw)) {
    throw new TariffImportGuardError("test_env");
  }
  const env = loadDatabaseEnv(raw);
  const url = new URL(env.directUrl);
  if (isPooledHost(url)) {
    throw new TariffImportGuardError("pooled_host");
  }
  if (databaseNameOf(url).toLowerCase().includes("test")) {
    throw new TariffImportGuardError("test_database");
  }
  return { env, description: describeDatabaseTarget(url, env.nodeEnv) };
}

// The AppConfig the command's Nest context needs: the database slice points at the
// direct URL, the other fields are neutral because no HTTP server is started.
export function buildTariffImportAppConfig(env: DatabaseToolingEnv): AppConfig {
  return Object.freeze({
    nodeEnv: env.nodeEnv,
    port: 3000,
    corsOrigins: Object.freeze([]),
    // A long connection timeout, so a sleeping free-tier database can wake.
    database: Object.freeze({
      url: env.directUrl,
      poolMax: 2,
      connectionTimeoutMs: 30000,
      idleTimeoutMs: 10000,
    }),
    passwordHash: Object.freeze({ logN: 10 }),
    trustProxyHops: 0,
  });
}
