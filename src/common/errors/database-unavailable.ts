import { isSafeErrorCode } from "./describe-error-for-log.js";

const MAX_CAUSE_DEPTH = 3;

// Node socket errors for "cannot reach the server" and "the connection broke".
const NODE_CONNECTION_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
]);

// Postgres SQLSTATE codes besides class 08 (connection exception): admin
// shutdown, crash shutdown, cannot connect now, too many connections.
const SERVER_UNAVAILABLE_SQLSTATES: ReadonlySet<string> = new Set([
  "57P01",
  "57P02",
  "57P03",
  "53300",
]);

const SQLSTATE_CONNECTION_CLASS = "08";

// Errors of the pg driver and of pg-pool that carry no code, known only by their
// message (checked in pg 8.23.1 and pg-pool: lib/client.js and index.js). They
// are used for comparison only: the text is never put in a response or a log,
// the label next to it is. A closed pool ("Cannot use a pool after calling end
// on the pool") is deliberately not here: that is a bug in the app, not an
// unreachable database.
const UNAVAILABLE_MESSAGE_LABELS: ReadonlyMap<string, string> = new Map([
  ["timeout exceeded when trying to connect", "pool_timeout"],
  ["Connection terminated due to connection timeout", "connect_timeout"],
  ["timeout expired", "connect_timeout"],
  ["Connection terminated unexpectedly", "connection_terminated"],
]);

function readCode(error: object): string | undefined {
  return "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function labelOfCode(code: string): string | undefined {
  if (!isSafeErrorCode(code)) {
    return undefined;
  }
  if (NODE_CONNECTION_CODES.has(code) || SERVER_UNAVAILABLE_SQLSTATES.has(code)) {
    return code;
  }
  if (code.length === 5 && code.startsWith(SQLSTATE_CONNECTION_CLASS)) {
    return code;
  }
  return undefined;
}

// Decides whether an error means "the database cannot be reached right now".
// Returns a short fixed label that is safe to log (an error code or a name from
// this file), or undefined when the error is something else. Looks at the error
// and its causes to a bounded depth, because Drizzle wraps the driver error.
export function classifyDatabaseUnavailable(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    const code = readCode(current);
    if (code !== undefined) {
      const label = labelOfCode(code);
      if (label !== undefined) {
        return label;
      }
    }
    if (current instanceof Error) {
      const label = UNAVAILABLE_MESSAGE_LABELS.get(current.message);
      if (label !== undefined) {
        return label;
      }
    }
    if (!("cause" in current)) {
      return undefined;
    }
    current = current.cause;
  }
  return undefined;
}
