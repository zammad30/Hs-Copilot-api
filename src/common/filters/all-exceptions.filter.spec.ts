import { Logger, NotFoundException } from "@nestjs/common";
import type { ArgumentsHost } from "@nestjs/common";
import { AllExceptionsFilter } from "./all-exceptions.filter.js";

function createHost(headersSent = false) {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const response = {
    headersSent,
    status,
    getHeader: vi.fn(() => "req-id-12345"),
  };
  const host = {
    switchToHttp: () => ({ getResponse: () => response }),
  } as unknown as ArgumentsHost;
  return { host, status, json };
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

  it("writes nothing when the headers are already sent", () => {
    const { host, status } = createHost(true);
    new AllExceptionsFilter().catch(new NotFoundException(), host);
    expect(status).not.toHaveBeenCalled();
  });
});
