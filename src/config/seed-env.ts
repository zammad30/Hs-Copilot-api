import { z } from "zod";
import type { AppConfig, NodeEnv } from "./app-config.js";
import { loadDatabaseEnv } from "./database-env.js";
import type { DatabaseToolingEnv } from "./database-env.js";
import { boundedIntSchema } from "./env.schema.js";
import { ConfigError } from "./load-env.js";
import type { ConfigProblem } from "./load-env.js";
import {
  PASSWORD_HASH_LOG_N_DEFAULT,
  PASSWORD_HASH_LOG_N_MAX,
  PASSWORD_HASH_LOG_N_MIN,
  PASSWORD_HASH_LOG_N_PRODUCTION_MIN,
} from "./password-hash-limits.js";

export const SEED_PASSWORD_MIN = 8;
export const SEED_PASSWORD_MAX = 128;

export interface SeedEnv {
  readonly nodeEnv: NodeEnv;
  // Holds the password. Never log it.
  readonly directUrl: string;
  // The password of every seeded user. Never log it, print it or return it.
  readonly password: string;
  readonly passwordHashLogN: number;
}

// Messages never contain the value that was read (same rule as env.schema.ts).
const PASSWORD_MESSAGE = `must be ${SEED_PASSWORD_MIN} to ${SEED_PASSWORD_MAX} characters`;

const seedOnlySchema = z.object({
  SEED_PASSWORD: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .string({ error: "is required" })
      .min(SEED_PASSWORD_MIN, { error: PASSWORD_MESSAGE })
      .max(SEED_PASSWORD_MAX, { error: PASSWORD_MESSAGE }),
  ),
  PASSWORD_HASH_LOG_N: boundedIntSchema(
    `must be an integer from ${PASSWORD_HASH_LOG_N_MIN} to ${PASSWORD_HASH_LOG_N_MAX}`,
    PASSWORD_HASH_LOG_N_MIN,
    PASSWORD_HASH_LOG_N_MAX,
    String(PASSWORD_HASH_LOG_N_DEFAULT),
  ),
});

// Reads what db:seed needs: the database variables of db:migrate (through
// loadDatabaseEnv, not copied), SEED_PASSWORD and PASSWORD_HASH_LOG_N. Every
// problem is reported at once. SEED_PASSWORD is not part of AppConfig.
export function loadSeedEnv(raw: NodeJS.ProcessEnv): SeedEnv {
  const problems: ConfigProblem[] = [];

  let database: DatabaseToolingEnv | undefined;
  try {
    database = loadDatabaseEnv(raw);
  } catch (error) {
    if (!(error instanceof ConfigError)) {
      throw error;
    }
    problems.push(...error.problems);
  }

  const own = seedOnlySchema.safeParse(raw);
  if (!own.success) {
    for (const issue of own.error.issues) {
      problems.push({ variable: String(issue.path[0] ?? "environment"), message: issue.message });
    }
  } else if (
    database?.nodeEnv === "production" &&
    own.data.PASSWORD_HASH_LOG_N < PASSWORD_HASH_LOG_N_PRODUCTION_MIN
  ) {
    problems.push({
      variable: "PASSWORD_HASH_LOG_N",
      message: `must be at least ${PASSWORD_HASH_LOG_N_PRODUCTION_MIN} in production`,
    });
  }

  if (database === undefined || !own.success || problems.length > 0) {
    throw new ConfigError(problems);
  }
  return {
    nodeEnv: database.nodeEnv,
    directUrl: database.directUrl,
    password: own.data.SEED_PASSWORD,
    passwordHashLogN: own.data.PASSWORD_HASH_LOG_N,
  };
}

// The AppConfig the seed's Nest context needs: the database slice points at the
// direct URL, and the hasher gets the configured cost. The other fields are
// neutral because no HTTP server is started. The seed password is left out.
export function buildSeedAppConfig(env: SeedEnv): AppConfig {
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
    passwordHash: Object.freeze({ logN: env.passwordHashLogN }),
    trustProxyHops: 0,
  });
}
