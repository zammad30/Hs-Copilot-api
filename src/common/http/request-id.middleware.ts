import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const VALID_REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;

export function resolveRequestId(incoming: string | undefined): string {
  if (incoming !== undefined && VALID_REQUEST_ID.test(incoming)) {
    return incoming;
  }
  return randomUUID();
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers["x-request-id"];
  res.setHeader("X-Request-Id", resolveRequestId(typeof header === "string" ? header : undefined));
  next();
}
