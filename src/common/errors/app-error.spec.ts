import {
  AppError,
  PlanLimitReachedError,
  RateLimitedError,
  ValidationFailedError,
} from "./app-error.js";

describe("PlanLimitReachedError", () => {
  it("is a 403 plan_limit_reached AppError with reason, limit and used", () => {
    const error = new PlanLimitReachedError("seats", 5, 5);
    expect(error).toBeInstanceOf(AppError);
    expect(error.status).toBe(403);
    expect(error.code).toBe("plan_limit_reached");
    expect(error.message).toBe("Plan limit reached");
    expect(error.details).toEqual({ reason: "seats", limit: 5, used: 5 });
    expect(error.headers).toBeUndefined();
  });
});

describe("AppError", () => {
  it("keeps the status, code, message, details and headers", () => {
    const error = new AppError(409, "conflict", "Conflict", { a: 1 }, { "X-Test": "1" });
    expect(error).toMatchObject({
      status: 409,
      code: "conflict",
      message: "Conflict",
      details: { a: 1 },
      headers: { "X-Test": "1" },
    });
  });

  it("has no headers when none are given", () => {
    expect(new AppError(409, "conflict", "Conflict").headers).toBeUndefined();
    expect(new ValidationFailedError([]).headers).toBeUndefined();
  });
});

describe("RateLimitedError", () => {
  it("is a 429 rate_limited AppError with Retry-After and retryAfterSeconds from one number", () => {
    const error = new RateLimitedError(900);
    expect(error).toBeInstanceOf(AppError);
    expect(error.status).toBe(429);
    expect(error.code).toBe("rate_limited");
    expect(error.details).toEqual({ retryAfterSeconds: 900 });
    expect(error.headers).toEqual({ "Retry-After": "900" });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects %s as the wait time",
    (value) => {
      expect(() => new RateLimitedError(value)).toThrow(RangeError);
    },
  );
});
