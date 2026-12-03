import { readDatabaseConstraint, readDatabaseErrorCode } from "./error-code.js";

const MAX_CAUSE_DEPTH = 3;

// What a log line may contain from a database error. Everything else (message,
// stack, cause text) can hold the SQL text and its parameters, which are emails,
// hashes and tokens (Drizzle 0.45 puts both in the message of a failed query,
// and pg puts the offending value in the message of some errors).
const SAFE_CLASS_NAME = /^[A-Za-z0-9_$]{1,64}$/;
const SAFE_CODE = /^[A-Za-z0-9_]{1,32}$/;
const SAFE_CONSTRAINT = /^[A-Za-z0-9_]{1,63}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;

// The one check for "this code is a plain identifier, so it may be logged or
// chosen as a label". Shared with the database-unavailable detection.
export function isSafeErrorCode(code: string): boolean {
  return SAFE_CODE.test(code);
}

function hasDatabaseMarker(error: object): boolean {
  if ("query" in error && typeof error.query === "string") {
    return true;
  }
  if ("params" in error && Array.isArray(error.params)) {
    return true;
  }
  if ("severity" in error && typeof error.severity === "string") {
    return true;
  }
  if ("constraint" in error && typeof error.constraint === "string") {
    return true;
  }
  if ("syscall" in error && typeof error.syscall === "string") {
    return true;
  }
  return "code" in error && typeof error.code === "string" && SQLSTATE.test(error.code);
}

// True when the error or one of its causes (to a bounded depth, safe against a
// cause that points back to itself) looks like a driver or Drizzle error.
function isDatabaseError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) {
      return false;
    }
    if (hasDatabaseMarker(current)) {
      return true;
    }
    if (!("cause" in current)) {
      return false;
    }
    current = current.cause;
  }
  return false;
}

function classNameOf(error: unknown): string {
  const name = typeof error === "object" && error !== null ? error.constructor.name : "";
  return SAFE_CLASS_NAME.test(name) ? name : "Error";
}

// The text a logger gets for an unexpected error. A database error is described
// by its class, its code and its constraint only, never by its message, stack or
// cause text. Any other error keeps its stack, as before.
export function describeErrorForLog(error: unknown): string {
  if (isDatabaseError(error)) {
    const parts = [`${classNameOf(error)} (database error)`];
    const code = readDatabaseErrorCode(error);
    if (code !== undefined && isSafeErrorCode(code)) {
      parts.push(`code=${code}`);
    }
    const constraint = readDatabaseConstraint(error);
    if (constraint !== undefined && SAFE_CONSTRAINT.test(constraint)) {
      parts.push(`constraint=${constraint}`);
    }
    return parts.join(" ");
  }
  if (error instanceof Error) {
    return error.stack ?? String(error);
  }
  return String(error);
}
