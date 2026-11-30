export const NODE_ENVS = ["development", "test", "production"] as const;

export type NodeEnv = (typeof NODE_ENVS)[number];

export interface DatabaseConfig {
  // Holds the password. Never log it.
  readonly url: string;
  readonly poolMax: number;
  readonly connectionTimeoutMs: number;
  readonly idleTimeoutMs: number;
}

export interface PasswordHashConfig {
  // scrypt cost as a power of two: N = 2^logN. Memory is about 128 * N * 8 bytes.
  readonly logN: number;
}

export interface AppConfig {
  readonly nodeEnv: NodeEnv;
  readonly port: number;
  readonly corsOrigins: readonly string[];
  readonly database: DatabaseConfig;
  readonly passwordHash: PasswordHashConfig;
  // Number of proxies in front of the API, applied as Express "trust proxy".
  // 0 means the socket address is the client, X-Forwarded-For is ignored.
  readonly trustProxyHops: number;
}

export const APP_CONFIG = Symbol("APP_CONFIG");
