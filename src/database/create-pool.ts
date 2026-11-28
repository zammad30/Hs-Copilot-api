import type { Logger } from "@nestjs/common";
import { Pool } from "pg";
import { readErrorCode } from "../common/errors/error-code.js";
import type { DatabaseConfig } from "../config/app-config.js";

// The pool does not connect until the first query, so a sleeping database
// never blocks startup. The connection timeout is long on purpose: Neon needs
// time to wake up.
export function createPool(config: DatabaseConfig, logger: Logger): Pool {
  const pool = new Pool({
    connectionString: config.url,
    max: config.poolMax,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
  });
  // Without this listener an error on an idle client would crash the process.
  pool.on("error", (error: Error) => {
    logger.warn(`Idle database client error (${readErrorCode(error) ?? "no code"})`);
  });
  return pool;
}
