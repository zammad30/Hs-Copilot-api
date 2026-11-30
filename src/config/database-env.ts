import { z } from "zod";
import { NODE_ENVS, type NodeEnv } from "./app-config.js";
import { hasVerifyFull } from "./database-url.js";
import { databaseUrlSchema } from "./env.schema.js";
import { ConfigError } from "./load-env.js";

export interface DatabaseToolingEnv {
  readonly nodeEnv: NodeEnv;
  // Holds the password. Never log it.
  readonly directUrl: string;
}

// Messages never contain the value that was read (same rule as env.schema.ts).
const databaseEnvSchema = z
  .object({
    NODE_ENV: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.enum(NODE_ENVS, { error: `must be one of ${NODE_ENVS.join(", ")}` }).default("development"),
    ),
    DATABASE_DIRECT_URL: databaseUrlSchema,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production" && !hasVerifyFull(env.DATABASE_DIRECT_URL)) {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_DIRECT_URL"],
        message: "must use sslmode=verify-full in production",
      });
    }
  });

// The direct (non-pooled) URL is read by the migration tooling only. It is not
// part of AppConfig.
export function loadDatabaseEnv(raw: NodeJS.ProcessEnv): DatabaseToolingEnv {
  const result = databaseEnvSchema.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => ({
        variable: String(issue.path[0] ?? "environment"),
        message: issue.message,
      })),
    );
  }
  return { nodeEnv: result.data.NODE_ENV, directUrl: result.data.DATABASE_DIRECT_URL };
}
