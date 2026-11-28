import type { Request, Response } from "express";
import { AppError } from "../errors/app-error.js";
import { mapException } from "../filters/error-mapping.js";

// Nest only answers unknown paths under the global prefix. Anything outside it
// would get Express's HTML page, so this runs after every route is registered
// (see app.factory.ts) and answers with the contract error shape.
export function notFoundFallbackMiddleware(_req: Request, res: Response): void {
  const mapped = mapException(new AppError(404, "not_found", "Resource not found"));
  res.status(mapped.status).json(mapped.body);
}
