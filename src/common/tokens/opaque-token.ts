import { createHash, randomBytes } from "node:crypto";

const TOKEN_BYTES = 32;

// 32 random bytes in base64url without padding: 43 characters, which is exactly
// what the cookie reader accepts. Used for session tokens and invite tokens. A
// token is shown to its holder once and never stored or logged.
export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

// The tables store only this hash, so a leaked table cannot be used as a cookie
// or an invite link. The token is 32 random bytes, so a fast hash is enough (no
// salt needed).
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
