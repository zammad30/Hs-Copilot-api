import { z } from "zod";
import { NODE_ENVS } from "./app-config.js";
import { parseCorsOrigins } from "./cors.js";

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
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") {
      return;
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
  }));
