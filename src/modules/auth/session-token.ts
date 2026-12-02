import { createHash, randomBytes } from "node:crypto";

const TOKEN_BYTES = 32;

// 32 random bytes in base64url without padding: 43 characters, which is exactly
// what the cookie reader accepts. It goes into the cookie and nowhere else.
export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

// The table stores only this hash, so a leaked table cannot be used as a cookie.
// The token is 32 random bytes, so a fast hash is enough (no salt needed).
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
