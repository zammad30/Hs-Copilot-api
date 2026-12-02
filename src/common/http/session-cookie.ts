import type { Response } from "express";
import type { NodeEnv } from "../../config/app-config.js";

export const SESSION_COOKIE_NAME = "hs_session";

// 32 random bytes in base64url without padding.
export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

// A real Cookie header is far smaller. A longer one is not parsed at all.
const MAX_COOKIE_HEADER_LENGTH = 8192;

const EPOCH = new Date(0);

// Reads only hs_session. Never throws and never logs. Everything that is not a
// single, exactly well-formed token counts as "no session":
// - a value in quotes or with percent-encoding is not decoded, because we never
//   send one, so accepting it only adds ways in;
// - a name that appears twice gives no session even when the values are equal.
//   A sibling subdomain can plant a second cookie, and taking the first or the
//   last would let an attacker's own session reach a victim.
export function readSessionToken(cookieHeader: string | undefined): string | undefined {
  if (cookieHeader === undefined || cookieHeader.length > MAX_COOKIE_HEADER_LENGTH) {
    return undefined;
  }
  const values: string[] = [];
  for (const pair of cookieHeader.split(";")) {
    const trimmed = pair.trim();
    const separator = trimmed.indexOf("=");
    if (separator > 0 && trimmed.slice(0, separator) === SESSION_COOKIE_NAME) {
      values.push(trimmed.slice(separator + 1));
    }
  }
  const [value] = values;
  if (values.length !== 1 || value === undefined || !SESSION_TOKEN_PATTERN.test(value)) {
    return undefined;
  }
  return value;
}

export interface SessionCookieOptions {
  // True only in production (see isSecureCookie).
  readonly isSecure: boolean;
}

export interface SetSessionCookieOptions extends SessionCookieOptions {
  // From the Clock, so tests control the expiry date.
  readonly now: Date;
}

// Set and clear come from this one function, so name, Path, HttpOnly, SameSite
// and Secure cannot drift apart. There is never a Domain. Express's own
// res.cookie and res.clearCookie are not used: clearCookie drops maxAge, and
// res.cookie reads the system time for Expires instead of our Clock.
function serialize(
  value: string,
  maxAgeSeconds: number,
  expires: Date,
  { isSecure }: SessionCookieOptions,
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    `Max-Age=${maxAgeSeconds}`,
    "Path=/",
    `Expires=${expires.toUTCString()}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isSecure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildSessionCookie(token: string, options: SetSessionCookieOptions): string {
  if (!SESSION_TOKEN_PATTERN.test(token)) {
    // The message must not hold the token.
    throw new Error("Session token must be 43 base64url characters");
  }
  const expires = new Date(options.now.getTime() + SESSION_MAX_AGE_SECONDS * 1000);
  return serialize(token, SESSION_MAX_AGE_SECONDS, expires, options);
}

// Max-Age=0 and an epoch Expires: the contract asks for an expired date, and
// Max-Age=0 is honored by older clients too.
export function buildClearingCookie(options: SessionCookieOptions): string {
  return serialize("", 0, EPOCH, options);
}

export function setSessionCookie(
  res: Response,
  token: string,
  options: SetSessionCookieOptions,
): void {
  res.append("Set-Cookie", buildSessionCookie(token, options));
}

export function clearSessionCookie(res: Response, options: SessionCookieOptions): void {
  res.append("Set-Cookie", buildClearingCookie(options));
}

// Derived from NODE_ENV, there is no config variable for it.
export function isSecureCookie(nodeEnv: NodeEnv): boolean {
  return nodeEnv === "production";
}
