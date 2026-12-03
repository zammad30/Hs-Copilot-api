import { Logger, NotFoundException } from "@nestjs/common";
import type { ArgumentsHost } from "@nestjs/common";
import { RateLimitedError } from "../errors/app-error.js";
import { AllExceptionsFilter } from "./all-exceptions.filter.js";

function createHost(headersSent = false) {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const setHeader = vi.fn();
  const response = {
    headersSent,
    status,
    setHeader,
    getHeader: vi.fn(() => "req-id-12345"),
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;
  return { host, status, json, setHeader };
}

describe("AllExceptionsFilter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes the contract error body with the mapped status", () => {
    const { host, status, json } = createHost();
    new AllExceptionsFilter().catch(new NotFoundException(), host);
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith({
      error: { code: "not_found", message: "Resource not found" },
    });
  });

  it("does not log an expected error", () => {
    const logSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    new AllExceptionsFilter().catch(new NotFoundException(), createHost().host);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("logs an unexpected error with the request id and answers 500", () => {
    const logSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const { host, status, json } = createHost();
    new AllExceptionsFilter().catch(new Error("db down"), host);
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      error: { code: "internal_error", message: "Something went wrong" },
    });
    expect(logSpy).toHaveBeenCalledOnce();
    expect(String(logSpy.mock.calls[0]?.[0])).toContain("req-id-12345");
  });

  it("logs a database error by class and code only, never its message or stack", () => {
    const logSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const pgError = Object.assign(new Error('key "alice@example.test" is bad'), {
      code: "23505",
      severity: "ERROR",
      constraint: "users_email_key",
    });
    const error = new Error("Failed query: insert ... params: alice@example.test,$scrypt$x", {
      cause: pgError,
    });
    new AllExceptionsFilter().catch(error, createHost().host);
    expect(logSpy).toHaveBeenCalledOnce();
    const logged = logSpy.mock.calls[0]?.map(String).join(" | ") ?? "";
    expect(logged).toContain("code=23505");
    expect(logged).toContain("constraint=users_email_key");
    expect(logged).not.toContain("alice@example.test");
    expect(logged).not.toContain("Failed query");
  });

  it("answers 503 for a connection error and logs a fixed label, no message and no stack", () => {
    const errorSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const { host, status, json } = createHost();
    const error = Object.assign(new Error("connect ECONNREFUSED 10.1.2.3:5432"), {
      code: "ECONNREFUSED",
      syscall: "connect",
    });
    new AllExceptionsFilter().catch(error, host);
    expect(status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      error: { code: "service_unavailable", message: "Service unavailable" },
    });
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledOnce();
    const logged = warnSpy.mock.calls[0]?.map(String).join(" | ") ?? "";
    expect(logged).toBe("Database unavailable (ECONNREFUSED), request req-id-12345");
  });

  it("writes nothing when the headers are already sent", () => {
    const { host, status, setHeader } = createHost(true);
    new AllExceptionsFilter().catch(new RateLimitedError(30), host);
    expect(status).not.toHaveBeenCalled();
    expect(setHeader).not.toHaveBeenCalled();
  });

  it("sets the headers of the error before it writes the body", () => {
    const { host, status, json, setHeader } = createHost();
    const order: string[] = [];
    setHeader.mockImplementation((name: string) => order.push(`header:${name}`));
    status.mockImplementation(() => {
      order.push("status");
      return { json };
    });
    new AllExceptionsFilter().catch(new RateLimitedError(30), host);
    expect(setHeader).toHaveBeenCalledWith("Retry-After", "30");
    expect(order).toEqual(["header:Retry-After", "status"]);
    expect(status).toHaveBeenCalledWith(429);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: "rate_limited",
        message: "Too many requests",
        details: { retryAfterSeconds: 30 },
      },
    });
  });

  it("sets no header for an error without headers", () => {
    const { host, setHeader } = createHost();
    new AllExceptionsFilter().catch(new NotFoundException(), host);
    expect(setHeader).not.toHaveBeenCalled();
  });
});
