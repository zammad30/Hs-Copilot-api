import type { NodeEnv } from "./app-config.js";

const DEFAULT_PG_PORT = "5432";

// The checks that db:migrate and db:seed share. Each tool keeps its own error
// class and its own message text, so only the conditions live here.

export function isTestEnv(raw: NodeJS.ProcessEnv): boolean {
  return raw.NODE_ENV === "test";
}

export function isPooledHost(url: URL): boolean {
  return url.hostname.includes("-pooler");
}

export function databaseNameOf(url: URL): string {
  return decodeURIComponent(url.pathname.slice(1));
}

// Host, port, database and NODE_ENV only, never the user or the password.
export function describeDatabaseTarget(url: URL, nodeEnv: NodeEnv): string {
  const port = url.port === "" ? DEFAULT_PG_PORT : url.port;
  return `${url.hostname}:${port}/${databaseNameOf(url)} (NODE_ENV=${nodeEnv})`;
}
