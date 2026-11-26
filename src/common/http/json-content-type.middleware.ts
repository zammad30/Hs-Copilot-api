import type { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/app-error.js";

const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH"]);
const ALLOWED_MEDIA_TYPES = new Set(["application/json", "multipart/form-data"]);

function hasBody(req: Request): boolean {
  if (req.headers["transfer-encoding"] !== undefined) {
    return true;
  }
  const length = req.headers["content-length"];
  return length !== undefined && Number(length) > 0;
}

function mediaTypeOf(header: string | undefined): string {
  return (header ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

export function jsonContentTypeMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (!METHODS_WITH_BODY.has(req.method) || !hasBody(req)) {
    next();
    return;
  }
  if (ALLOWED_MEDIA_TYPES.has(mediaTypeOf(req.headers["content-type"]))) {
    next();
    return;
  }
  next(new AppError(400, "bad_request", "Content-Type must be application/json"));
}
