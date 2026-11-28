// Driver errors (pg, Node sockets) carry a short code such as ECONNREFUSED. The
// code is safe to log. The message is not: it can hold hosts or user names.
export function readErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : undefined;
  }
  return undefined;
}
