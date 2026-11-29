import { isPostgresUrl } from "./database-url.js";
import { ConfigError } from "./load-env.js";
import type { ConfigProblem } from "./load-env.js";

// Matches docker-compose.yml. A throwaway credential for a database that only
// listens on 127.0.0.1, so tests need no .env file.
export const DEFAULT_TEST_DATABASE_URL =
  "postgresql://hs_copilot:hs_copilot_local@127.0.0.1:5433/hs_copilot_test";

const VARIABLE = "TEST_DATABASE_URL";
const ALLOWED_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const TEST_DATABASE_NAME = /^[a-z0-9_]*test[a-z0-9_]*$/;

// Used by the test harness only. Never import it from main.ts or an app module.
// Messages never contain the value that was read.
export function loadTestDatabaseUrl(raw: NodeJS.ProcessEnv): string {
  const value = raw[VARIABLE];
  const url = value === undefined || value === "" ? DEFAULT_TEST_DATABASE_URL : value;
  const problems: ConfigProblem[] = [];
  const fail = (message: string): void => {
    problems.push({ variable: VARIABLE, message });
  };

  if (!isPostgresUrl(url)) {
    fail("must be a postgres:// or postgresql:// connection URL");
  } else {
    const parsed = new URL(url);
    if (url.toLowerCase().includes("neon")) {
      fail("must not point at Neon, tests only use the local Docker database");
    }
    if (!ALLOWED_HOSTS.has(parsed.hostname)) {
      fail("host must be localhost, 127.0.0.1 or ::1");
    }
    if (!TEST_DATABASE_NAME.test(decodeURIComponent(parsed.pathname.slice(1)))) {
      fail('database name must contain "test" and use only a-z, 0-9 and _');
    }
  }
  if (problems.length > 0) {
    throw new ConfigError(problems);
  }
  return url;
}

export function readTestDatabaseUrl(): string {
  return loadTestDatabaseUrl(process.env);
}
