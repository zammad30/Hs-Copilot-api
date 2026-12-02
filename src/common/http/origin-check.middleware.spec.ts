import type { Request, Response } from "express";
import { AppError } from "../errors/app-error.js";
import { createOriginCheckMiddleware } from "./origin-check.middleware.js";

const ALLOWED = "https://app.example.test";
const OTHER_ALLOWED = "http://localhost:5173";

function run(
  method: string,
  origin: string | undefined,
  allowed: readonly string[] = [ALLOWED, OTHER_ALLOWED],
): unknown[] {
  const next = vi.fn();
  const headers: Record<string, string> = origin === undefined ? {} : { origin };
  createOriginCheckMiddleware(allowed)({ method, headers } as Request, {} as Response, next);
  expect(next).toHaveBeenCalledTimes(1);
  return next.mock.calls[0] ?? [];
}

function expectForbidden(args: unknown[]): void {
  expect(args).toHaveLength(1);
  const error = args[0];
  expect(error).toBeInstanceOf(AppError);
  expect(error).toMatchObject({
    status: 403,
    code: "forbidden",
    message: "Forbidden",
    details: undefined,
  });
}

describe("createOriginCheckMiddleware", () => {
  describe.each(["POST", "PUT", "PATCH", "DELETE"])("%s", (method) => {
    it.each([ALLOWED, OTHER_ALLOWED])("passes the allowed origin %s", (origin) => {
      expect(run(method, origin)).toEqual([]);
    });

    it.each([
      ["a missing Origin", undefined],
      ["an empty Origin", ""],
      ["the string null", "null"],
      ["another origin", "https://evil.example.test"],
      ["the same host on another port", "https://app.example.test:8443"],
      ["the default port written out", "https://app.example.test:443"],
      ["http instead of https", "http://app.example.test"],
      ["https instead of http", "https://localhost:5173"],
      ["a trailing slash", "https://app.example.test/"],
      ["a path", "https://app.example.test/path"],
      ["upper case host", "https://APP.example.test"],
      ["upper case scheme", "HTTPS://app.example.test"],
      ["a leading space", " https://app.example.test"],
      ["a trailing space", "https://app.example.test "],
      ["a longer host that starts like the allowed one", "https://app.example.test.evil.test"],
      ["a user info part", "https://app.example.test@evil.test"],
      ["the allowed origin inside a path", "https://evil.test/https://app.example.test"],
      ["the allowed origin as a suffix", "https://evil-app.example.test"],
      ["two origins in one header", `${ALLOWED}, https://evil.example.test`],
      ["two allowed origins in one header", `${ALLOWED}, ${OTHER_ALLOWED}`],
      ["the wildcard", "*"],
    ])("answers 403 for %s", (_name, origin) => {
      expectForbidden(run(method, origin));
    });

    it("answers 403 to every origin when the allowed list is empty", () => {
      expectForbidden(run(method, ALLOWED, []));
    });
  });

  describe.each(["GET", "HEAD", "OPTIONS"])("%s", (method) => {
    it.each([undefined, "", "null", "https://evil.example.test", ALLOWED])(
      "is not checked, Origin %j",
      (origin) => {
        expect(run(method, origin)).toEqual([]);
      },
    );
  });

  it("does not check other methods, which no route answers anyway", () => {
    expect(run("TRACE", undefined)).toEqual([]);
  });

  it("treats a header that is not a string as not allowed", () => {
    const next = vi.fn();
    createOriginCheckMiddleware([ALLOWED])(
      { method: "POST", headers: { origin: [ALLOWED] } } as unknown as Request,
      {} as Response,
      next,
    );
    expectForbidden(next.mock.calls[0] ?? []);
  });

  it("neither leaks an allowed origin nor repeats the received value", () => {
    const received = "https://secret-attacker.example.test";
    const error = run("POST", received)[0];
    const text = JSON.stringify({
      message: error instanceof Error ? error.message : "",
      details: error instanceof AppError ? error.details : undefined,
    });
    expect(text).not.toContain("example.test");
    expect(text).not.toContain("localhost");
  });

  it("is not changed by a later change to the list it was given", () => {
    const list = [ALLOWED];
    const middleware = createOriginCheckMiddleware(list);
    list.push("https://added-later.example.test");
    const next = vi.fn();
    middleware(
      { method: "POST", headers: { origin: "https://added-later.example.test" } } as Request,
      {} as Response,
      next,
    );
    expectForbidden(next.mock.calls[0] ?? []);
  });
});
