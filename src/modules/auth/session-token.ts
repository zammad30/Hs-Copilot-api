import { createHash } from "node:crypto";

// The table stores only this hash, so a leaked table cannot be used as a cookie.
// The token is 32 random bytes, so a fast hash is enough (no salt needed).
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
