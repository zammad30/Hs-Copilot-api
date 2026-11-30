import { EventEmitter } from "node:events";
import { Logger } from "@nestjs/common";
import type { Request, Response } from "express";
import { RateLimitedError } from "../../common/errors/app-error.js";
import { createRateLimitMiddleware } from "./rate-limit.middleware.js";
import { RateLimitService } from "./rate-limit.service.js";

function createService(
  overrides: Partial<Record<"hit" | "cleanUpIfDue", ReturnType<typeof vi.fn>>>,
) {
  return {
    hit: overrides.hit ?? vi.fn(),
    cleanUpIfDue: overrides.cleanUpIfDue ?? vi.fn().mockResolvedValue(undefined),
  };
}

async function run(service: ReturnType<typeof createService>) {
  const res = new EventEmitter() as EventEmitter & Response;
  const next = vi.fn();
  const middleware = createRateLimitMiddleware(service as unknown as RateLimitService, "sign-in");
  middleware({ ip: "203.0.113.7" } as Request, res, next);
  await vi.waitFor(() => {
    expect(next).toHaveBeenCalled();
  });
  return { res, next };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createRateLimitMiddleware", () => {
  it("counts the request IP in the scope and calls next() when allowed", async () => {
    const service = createService({
      hit: vi.fn().mockResolvedValue({ isAllowed: true, retryAfterSeconds: 900 }),
    });
    const { next } = await run(service);
    expect(service.hit).toHaveBeenCalledWith("sign-in", "203.0.113.7");
    expect(next).toHaveBeenCalledWith();
  });

  it("passes a RateLimitedError with the seconds when the limit is over", async () => {
    const service = createService({
      hit: vi.fn().mockResolvedValue({ isAllowed: false, retryAfterSeconds: 42 }),
    });
    const { next } = await run(service);
    const error: unknown = next.mock.calls[0]?.[0];
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ status: 429, details: { retryAfterSeconds: 42 } });
  });

  it("passes a counter failure on and does not allow the request", async () => {
    const failure = new Error("db down");
    const service = createService({ hit: vi.fn().mockRejectedValue(failure) });
    const { next } = await run(service);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith(failure);
  });

  it("starts the cleanup only after the response is finished", async () => {
    const service = createService({
      hit: vi.fn().mockResolvedValue({ isAllowed: true, retryAfterSeconds: 900 }),
    });
    const { res } = await run(service);
    expect(service.cleanUpIfDue).not.toHaveBeenCalled();
    res.emit("finish");
    expect(service.cleanUpIfDue).toHaveBeenCalledTimes(1);
  });

  it("logs only the error code when the cleanup fails", async () => {
    const errorLog = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const service = createService({
      hit: vi.fn().mockResolvedValue({ isAllowed: true, retryAfterSeconds: 900 }),
      cleanUpIfDue: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error("password=hunter2"), { code: "57P01" })),
    });
    const { res } = await run(service);
    res.emit("finish");
    await vi.waitFor(() => {
      expect(errorLog).toHaveBeenCalledTimes(1);
    });
    expect(JSON.stringify(errorLog.mock.calls)).toContain("57P01");
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("hunter2");
  });
});
