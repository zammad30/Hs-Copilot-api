import { z } from "zod";
import { NODE_ENVS } from "./app-config.js";
import { parseCorsOrigins } from "./cors.js";
import { hasVerifyFull, isPostgresUrl } from "./database-url.js";
import {
  PASSWORD_HASH_LOG_N_DEFAULT,
  PASSWORD_HASH_LOG_N_MAX,
  PASSWORD_HASH_LOG_N_MIN,
  PASSWORD_HASH_LOG_N_PRODUCTION_MIN,
} from "./password-hash-limits.js";

// Every message is written here on purpose. Messages never contain the value
// that was read, so a secret placed in the wrong variable cannot reach a log.
const NODE_ENV_MESSAGE = `must be one of ${NODE_ENVS.join(", ")}`;
const PORT_MESSAGE = "must be an integer from 1 to 65535";
const CORS_LIST_MESSAGE = "must be a comma separated list of origins";

function emptyToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

function isHttpOrigin(value: string): boolean {
  if (!URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return (url.protocol === "http:" || url.protocol === "https:") && url.origin === value;
}

export function boundedIntSchema(message: string, min: number, max: number, fallback: string) {
  return z.preprocess(
    emptyToUndefined,
    z
      .string({ error: message })
      .regex(/^\d+$/, { error: message })
      .default(fallback)
      .transform(Number)
      .pipe(z.number().min(min, message).max(max, message)),
  );
}

export const databaseUrlSchema = z.preprocess(
  emptyToUndefined,
  z
    .string({ error: "is required" })
    .refine(isPostgresUrl, { error: "must be a postgres:// or postgresql:// connection URL" }),
);

const nodeEnvSchema = z.preprocess(
  emptyToUndefined,
  z.enum(NODE_ENVS, { error: NODE_ENV_MESSAGE }).default("development"),
);

const portSchema = z.preprocess(
  emptyToUndefined,
  z
    .string({ error: PORT_MESSAGE })
    .regex(/^\d+$/, { error: PORT_MESSAGE })
    .default("3000")
    .transform(Number)
    .pipe(z.number().min(1, PORT_MESSAGE).max(65535, PORT_MESSAGE)),
);

const corsOriginsSchema = z
  .preprocess(emptyToUndefined, z.string({ error: CORS_LIST_MESSAGE }).optional())
  .transform((raw) => parseCorsOrigins(raw))
  .superRefine((origins, ctx) => {
    origins.forEach((origin, index) => {
      if (!isHttpOrigin(origin)) {
        ctx.addIssue({
          code: "custom",
          message: `entry ${index + 1} must be an http or https origin like https://app.example.com (no path, no trailing slash)`,
        });
      }
    });
  });

export const envSchema = z
  .object({
    NODE_ENV: nodeEnvSchema,
    PORT: portSchema,
    CORS_ORIGINS: corsOriginsSchema,
    DATABASE_URL: databaseUrlSchema,
    DATABASE_POOL_MAX: boundedIntSchema("must be an integer from 1 to 20", 1, 20, "5"),
    DATABASE_CONNECTION_TIMEOUT_MS: boundedIntSchema(
      "must be an integer from 1000 to 60000",
      1000,
      60000,
      "10000",
    ),
    DATABASE_IDLE_TIMEOUT_MS: boundedIntSchema(
      "must be an integer from 1000 to 600000",
      1000,
      600000,
      "10000",
    ),
    PASSWORD_HASH_LOG_N: boundedIntSchema(
      `must be an integer from ${PASSWORD_HASH_LOG_N_MIN} to ${PASSWORD_HASH_LOG_N_MAX}`,
      PASSWORD_HASH_LOG_N_MIN,
      PASSWORD_HASH_LOG_N_MAX,
      String(PASSWORD_HASH_LOG_N_DEFAULT),
    ),
    TRUST_PROXY_HOPS: boundedIntSchema("must be an integer from 0 to 10", 0, 10, "0"),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") {
      return;
    }
    if (env.PASSWORD_HASH_LOG_N < PASSWORD_HASH_LOG_N_PRODUCTION_MIN) {
      ctx.addIssue({
        code: "custom",
        path: ["PASSWORD_HASH_LOG_N"],
        message: `must be at least ${PASSWORD_HASH_LOG_N_PRODUCTION_MIN} in production`,
      });
    }
    if (!hasVerifyFull(env.DATABASE_URL)) {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_URL"],
        message: "must use sslmode=verify-full in production",
      });
    }
    if (env.CORS_ORIGINS.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["CORS_ORIGINS"],
        message: "is required in production",
      });
      return;
    }
    if (env.CORS_ORIGINS.some((origin) => !origin.startsWith("https://"))) {
      ctx.addIssue({
        code: "custom",
        path: ["CORS_ORIGINS"],
        message: "every origin must use https in production",
      });
    }
  })
  .transform((env) => ({
    nodeEnv: env.NODE_ENV,
    port: env.PORT,
    corsOrigins: env.CORS_ORIGINS,
    database: {
      url: env.DATABASE_URL,
      poolMax: env.DATABASE_POOL_MAX,
      connectionTimeoutMs: env.DATABASE_CONNECTION_TIMEOUT_MS,
      idleTimeoutMs: env.DATABASE_IDLE_TIMEOUT_MS,
    },
    passwordHash: { logN: env.PASSWORD_HASH_LOG_N },
    trustProxyHops: env.TRUST_PROXY_HOPS,
  }));
