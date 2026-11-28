export const NODE_ENVS = ["development", "test", "production"] as const;

export type NodeEnv = (typeof NODE_ENVS)[number];

export interface DatabaseConfig {
  // Holds the password. Never log it.
  readonly url: string;
  readonly poolMax: number;
  readonly connectionTimeoutMs: number;
  readonly idleTimeoutMs: number;
}

export interface AppConfig {
  readonly nodeEnv: NodeEnv;
  readonly port: number;
  readonly corsOrigins: readonly string[];
  readonly database: DatabaseConfig;
}

export const APP_CONFIG = Symbol("APP_CONFIG");
