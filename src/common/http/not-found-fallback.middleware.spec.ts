import type { Request, Response } from "express";
import { notFoundFallbackMiddleware } from "./not-found-fallback.middleware.js";

describe("notFoundFallbackMiddleware", () => {
  it("answers 404 with the contract error body", () => {
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    notFoundFallbackMiddleware({} as Request, { status } as unknown as Response);
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith({
      error: { code: "not_found", message: "Resource not found" },
    });
  });
});
