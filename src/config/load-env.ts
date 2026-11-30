import type { AppConfig } from "./app-config.js";
import { envSchema } from "./env.schema.js";

export interface ConfigProblem {
  variable: string;
  message: string;
}

export class ConfigError extends Error {
  readonly problems: readonly ConfigProblem[];

  // No cause is attached: a schema error may hold the values that were read.
  constructor(problems: readonly ConfigProblem[]) {
    const lines = problems.map((problem) => `  - ${problem.variable}: ${problem.message}`);
    super(["Invalid environment configuration:", ...lines].join("\n"));
    this.name = "ConfigError";
    this.problems = problems;
  }
}

export function loadEnv(raw: NodeJS.ProcessEnv): AppConfig {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => ({
        variable: String(issue.path[0] ?? "environment"),
        message: issue.message,
      })),
    );
  }
  return Object.freeze({
    nodeEnv: result.data.nodeEnv,
    port: result.data.port,
    corsOrigins: Object.freeze([...result.data.corsOrigins]),
    database: Object.freeze({ ...result.data.database }),
    passwordHash: Object.freeze({ ...result.data.passwordHash }),
    trustProxyHops: result.data.trustProxyHops,
  });
}
