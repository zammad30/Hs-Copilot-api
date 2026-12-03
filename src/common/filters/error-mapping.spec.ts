import { BadRequestException, HttpException, NotFoundException } from "@nestjs/common";
import {
  AppError,
  PlanLimitReachedError,
  RateLimitedError,
  ValidationFailedError,
} from "../errors/app-error.js";
import { mapException } from "./error-mapping.js";

describe("mapException", () => {
  it("maps an AppError with its own status, code and details", () => {
    const mapped = mapException(new AppError(409, "last_admin", "Cannot remove", { a: 1 }));
    expect(mapped).toEqual({
      status: 409,
      body: { error: { code: "last_admin", message: "Cannot remove", details: { a: 1 } } },
      isUnexpected: false,
    });
  });

  it("omits details when there are none", () => {
    const mapped = mapException(new AppError(409, "conflict", "Conflict"));
    expect(mapped.body.error).not.toHaveProperty("details");
  });

  it("maps a ValidationFailedError to 422 with issues", () => {
    const mapped = mapException(new ValidationFailedError([{ path: "name", message: "Bad" }]));
    expect(mapped.status).toBe(422);
    expect(mapped.body.error.code).toBe("validation_error");
    expect(mapped.body.error.details).toEqual({ issues: [{ path: "name", message: "Bad" }] });
  });

  it("maps NotFoundException to 404 not_found and ignores its message", () => {
    const mapped = mapException(new NotFoundException("Cannot GET /secret/path"));
    expect(mapped.status).toBe(404);
    expect(mapped.body).toEqual({ error: { code: "not_found", message: "Resource not found" } });
  });

  it("maps a 400 caused by a SyntaxError to malformed JSON", () => {
    const mapped = mapException(
      new BadRequestException("Unexpected token", { cause: new SyntaxError("x") }),
    );
    expect(mapped.status).toBe(400);
    expect(mapped.body.error).toEqual({ code: "bad_request", message: "Malformed JSON body" });
  });

  it("maps a 413 to payload_too_large", () => {
    const mapped = mapException(new HttpException("too big", 413));
    expect(mapped.status).toBe(413);
    expect(mapped.body.error.code).toBe("payload_too_large");
  });

  it("maps an unlisted 4xx status to bad_request and keeps the status", () => {
    const mapped = mapException(new HttpException("nope", 418));
    expect(mapped.status).toBe(418);
    expect(mapped.body.error.code).toBe("bad_request");
  });

  it("maps a 5xx HttpException to a generic 500", () => {
    const mapped = mapException(new HttpException("db password is x", 502));
    expect(mapped.status).toBe(500);
    expect(mapped.body.error).toEqual({ code: "internal_error", message: "Something went wrong" });
    expect(mapped.isUnexpected).toBe(true);
  });

  it("maps an unknown Error to a generic 500 with no internal text", () => {
    const mapped = mapException(new Error("secret detail at C:\\app\\file.ts"));
    expect(mapped.status).toBe(500);
    expect(JSON.stringify(mapped.body)).not.toContain("secret");
    expect(mapped.isUnexpected).toBe(true);
  });

  it("maps a thrown non-error value to a generic 500", () => {
    expect(mapException("boom").status).toBe(500);
    expect(mapException(undefined).status).toBe(500);
  });

  describe("a database that cannot be reached", () => {
    const HOST_TEXT = "connect ECONNREFUSED 10.1.2.3:5432 postgresql://user:s3cret@db.internal/app";

    it("maps a connection error to 503 service_unavailable with a fixed body and a label", () => {
      const error = Object.assign(new Error(HOST_TEXT), { code: "ECONNREFUSED" });
      const mapped = mapException(error);
      expect(mapped).toEqual({
        status: 503,
        body: { error: { code: "service_unavailable", message: "Service unavailable" } },
        isUnexpected: false,
        databaseUnavailableLabel: "ECONNREFUSED",
      });
    });

    it("never puts the original message in the body or the label", () => {
      const error = Object.assign(new Error(HOST_TEXT), { code: "ECONNREFUSED" });
      const mapped = mapException(new Error(`Failed query: ${HOST_TEXT}`, { cause: error }));
      const everything = JSON.stringify(mapped);
      for (const text of ["10.1.2.3", "5432", "s3cret", "db.internal", "Failed query"]) {
        expect(everything).not.toContain(text);
      }
      expect(mapped.body.error).not.toHaveProperty("details");
      expect(mapped).not.toHaveProperty("headers");
    });

    it("maps a pool timeout by its label", () => {
      const mapped = mapException(new Error("timeout exceeded when trying to connect"));
      expect(mapped.status).toBe(503);
      expect(mapped.databaseUnavailableLabel).toBe("pool_timeout");
    });

    it("keeps a unique violation, an undefined table and a closed pool as 500", () => {
      for (const error of [
        Object.assign(new Error("dup"), { code: "23505" }),
        Object.assign(new Error("no table"), { code: "42P01" }),
        new Error("Cannot use a pool after calling end on the pool"),
      ]) {
        const mapped = mapException(error);
        expect(mapped.status).toBe(500);
        expect(mapped.body.error.code).toBe("internal_error");
        expect(mapped.isUnexpected).toBe(true);
        expect(mapped).not.toHaveProperty("databaseUnavailableLabel");
      }
    });

    it("leaves an AppError 503 and an HttpException 503 as they are", () => {
      const app = mapException(new AppError(503, "service_unavailable", "Service unavailable"));
      expect(app.status).toBe(503);
      expect(app.databaseUnavailableLabel).toBeUndefined();
      expect(mapException(new HttpException("x", 503)).status).toBe(503);
    });
  });

  describe("headers", () => {
    it("passes the headers of an AppError through", () => {
      const mapped = mapException(
        new AppError(409, "conflict", "Conflict", undefined, { "X-Test": "1" }),
      );
      expect(mapped.headers).toEqual({ "X-Test": "1" });
    });

    it("has no headers key for an AppError without headers or with an empty set", () => {
      expect(mapException(new AppError(409, "conflict", "Conflict"))).not.toHaveProperty("headers");
      expect(
        mapException(new AppError(409, "conflict", "Conflict", undefined, {})),
      ).not.toHaveProperty("headers");
    });

    it("has no headers key for other errors", () => {
      expect(mapException(new NotFoundException())).not.toHaveProperty("headers");
      expect(mapException(new Error("x"))).not.toHaveProperty("headers");
    });

    it("maps a RateLimitedError to the contract 429 body and Retry-After", () => {
      const mapped = mapException(new RateLimitedError(120));
      expect(mapped).toEqual({
        status: 429,
        body: {
          error: {
            code: "rate_limited",
            message: "Too many requests",
            details: { retryAfterSeconds: 120 },
          },
        },
        isUnexpected: false,
        headers: { "Retry-After": "120" },
      });
    });

    it("maps a PlanLimitReachedError to the contract 403 body", () => {
      const mapped = mapException(new PlanLimitReachedError("seats", 5, 5));
      expect(mapped).toEqual({
        status: 403,
        body: {
          error: {
            code: "plan_limit_reached",
            message: "Plan limit reached",
            details: { reason: "seats", limit: 5, used: 5 },
          },
        },
        isUnexpected: false,
      });
    });
  });
});
