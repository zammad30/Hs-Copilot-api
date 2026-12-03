import { Logger } from "@nestjs/common";
import type { Response } from "express";
import { readDatabaseErrorCode } from "../errors/error-code.js";
import { setSessionCookie } from "./session-cookie.js";

const logger = new Logger("SessionResponse");

// The part of a freshly created session that the response needs. The token goes
// into the cookie once, so never log it or put it in a body.
export interface IssuedSession {
  readonly token: string;
  readonly issuedAt: Date;
}

export interface AttachSessionOptions {
  // True only in production (see isSecureCookie).
  readonly isSecure: boolean;
  // Removes expired session rows. It does not reject, the catch below is a last
  // resort.
  readonly sweep: () => Promise<void>;
}

// What every route that creates a session does with the response: set the cookie
// with the time of the session row, then sweep expired sessions after the
// response is sent, so the sweep can never slow or change it. Call it only after
// the session exists, so a failed request neither sets a cookie nor sweeps.
export function attachSession(
  response: Response,
  issued: IssuedSession,
  options: AttachSessionOptions,
): void {
  setSessionCookie(response, issued.token, { isSecure: options.isSecure, now: issued.issuedAt });
  response.once("finish", () => {
    options.sweep().catch((error: unknown) => {
      logger.error(`Session sweep failed (code ${readDatabaseErrorCode(error) ?? "none"})`);
    });
  });
}
