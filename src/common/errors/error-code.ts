// Driver errors (pg, Node sockets) carry a short code such as ECONNREFUSED. The
// code is safe to log. The message is not: it can hold hosts or user names.
export function readErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : undefined;
  }
  return undefined;
}

const MAX_CAUSE_DEPTH = 3;

// Drizzle wraps the pg error of a failed query in its own error and keeps the
// original as cause, so the code (for example 23505, a unique violation) sits one
// level down. This looks at the error and then at its causes. Use it where a
// service maps a database error to an application error.
export function readDatabaseErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    const code = readErrorCode(current);
    if (code !== undefined) {
      return code;
    }
    if (typeof current !== "object" || current === null || !("cause" in current)) {
      return undefined;
    }
    current = current.cause;
  }
  return undefined;
}

// The name of the violated constraint of a pg error (set for unique, check and
// foreign key violations). Follows the cause chain like readDatabaseErrorCode,
// for the same reason. The name is a schema identifier, not user data, but it is
// only used to choose an error here and is not logged.
export function readDatabaseConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) {
      return undefined;
    }
    if ("constraint" in current && typeof current.constraint === "string") {
      return current.constraint;
    }
    if (!("cause" in current)) {
      return undefined;
    }
    current = current.cause;
  }
  return undefined;
}
