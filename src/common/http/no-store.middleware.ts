import type { NextFunction, Request, Response } from "express";

// Default for every response. A route that is allowed to be cached
// (for example GET /plans) overrides this header itself.
export function noStoreMiddleware(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  next();
}
