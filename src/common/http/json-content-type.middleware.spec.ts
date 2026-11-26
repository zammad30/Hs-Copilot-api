import type { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/app-error.js";
import { jsonContentTypeMiddleware } from "./json-content-type.middleware.js";

function run(method: string, headers: Record<string, string>) {
  const next = vi.fn();
  const req = { method, headers } as unknown as Request;
  jsonContentTypeMiddleware(req, {} as Response, next as NextFunction);
  return next;
}

describe("jsonContentTypeMiddleware", () => {
  it("passes a JSON body, also with a charset", () => {
    const next = run("POST", {
      "content-type": "application/json; charset=utf-8",
      "content-length": "10",
    });
    expect(next).toHaveBeenCalledWith();
  });

  it("passes multipart", () => {
    const next = run("POST", {
      "content-type": "multipart/form-data; boundary=x",
      "content-length": "10",
    });
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects another content type on POST, PUT and PATCH with a body", () => {
    for (const method of ["POST", "PUT", "PATCH"]) {
      const next = run(method, { "content-type": "text/plain", "content-length": "5" });
      const error: unknown = next.mock.calls[0]?.[0];
      expect(error).toBeInstanceOf(AppError);
      expect(error).toMatchObject({ status: 400, code: "bad_request" });
    }
  });

  it("rejects a body with no content type", () => {
    const next = run("POST", { "content-length": "5" });
    expect(next.mock.calls[0]?.[0]).toBeInstanceOf(AppError);
  });

  it("rejects a chunked body that is not JSON", () => {
    const next = run("POST", { "content-type": "text/plain", "transfer-encoding": "chunked" });
    expect(next.mock.calls[0]?.[0]).toBeInstanceOf(AppError);
  });

  it("ignores a request with no body", () => {
    expect(run("POST", { "content-length": "0" })).toHaveBeenCalledWith();
    expect(run("POST", {})).toHaveBeenCalledWith();
  });

  it("ignores methods that carry no body", () => {
    expect(
      run("GET", { "content-type": "text/plain", "content-length": "5" }),
    ).toHaveBeenCalledWith();
    expect(
      run("DELETE", { "content-type": "text/plain", "content-length": "5" }),
    ).toHaveBeenCalledWith();
  });
});
