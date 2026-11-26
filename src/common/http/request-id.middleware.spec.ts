import type { NextFunction, Request, Response } from "express";
import { requestIdMiddleware, resolveRequestId } from "./request-id.middleware.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("resolveRequestId", () => {
  it("reuses a valid incoming id", () => {
    expect(resolveRequestId("abc-123_DEF.456")).toBe("abc-123_DEF.456");
  });

  it("creates a UUID when there is no id", () => {
    expect(resolveRequestId(undefined)).toMatch(UUID_PATTERN);
  });

  it("replaces an id that is too short, too long or has bad characters", () => {
    expect(resolveRequestId("short")).toMatch(UUID_PATTERN);
    expect(resolveRequestId("a".repeat(129))).toMatch(UUID_PATTERN);
    expect(resolveRequestId("has space in it")).toMatch(UUID_PATTERN);
    expect(resolveRequestId("line\r\nbreak-12345")).toMatch(UUID_PATTERN);
  });
});

describe("requestIdMiddleware", () => {
  it("sets the header and calls next", () => {
    const setHeader = vi.fn();
    const next = vi.fn();
    const req = { headers: { "x-request-id": "client-id-12345" } } as unknown as Request;
    const res = { setHeader } as unknown as Response;
    requestIdMiddleware(req, res, next as NextFunction);
    expect(setHeader).toHaveBeenCalledWith("X-Request-Id", "client-id-12345");
    expect(next).toHaveBeenCalledOnce();
  });
});
