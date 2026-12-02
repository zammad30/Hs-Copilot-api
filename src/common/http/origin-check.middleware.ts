import type { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/app-error.js";

// The methods the contract names. Nest answers no other method on any route.
const CHECKED_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// CSRF defense for the cookie session (docs/decisions.md, 2026-11-29). A request
// that changes state must carry an Origin header equal to one configured
// frontend origin. The match is exact: the configured origins are already in
// the canonical form (the env schema checks it) and a browser sends the
// canonical form, so any difference is a real mismatch. No wildcard, no prefix
// or substring test, no normalization of the incoming value. Node joins
// duplicate Origin headers with ", ", so a duplicate never matches.
//
// Unknown paths are checked too: the check runs before routing. The error says
// nothing about the allowed origins or the received value.
export function createOriginCheckMiddleware(allowedOrigins: readonly string[]) {
  const allowed = new Set(allowedOrigins);
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!CHECKED_METHODS.has(req.method)) {
      next();
      return;
    }
    const origin: unknown = req.headers.origin;
    if (typeof origin === "string" && allowed.has(origin)) {
      next();
      return;
    }
    next(new AppError(403, "forbidden", "Forbidden"));
  };
}
