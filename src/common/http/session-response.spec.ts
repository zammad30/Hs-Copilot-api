import { EventEmitter } from "node:events";
import { Logger } from "@nestjs/common";
import type { Response } from "express";
import { attachSession } from "./session-response.js";

const TOKEN = "A".repeat(43);
const ISSUED_AT = new Date("2026-03-01T12:00:00.000Z");
const EXPIRES = "Sun, 08 Mar 2026 12:00:00 GMT";

function fakeResponse() {
  const emitter = new EventEmitter();
  const append = vi.fn();
  const response = {
    append,
    once: (event: string, listener: () => void) => emitter.once(event, listener),
  } as unknown as Response;
  return { response, append, finish: () => emitter.emit("finish") };
}

describe("attachSession", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sets the cookie from the token and the time of the session row", () => {
    const { response, append } = fakeResponse();

    attachSession(
      response,
      { token: TOKEN, issuedAt: ISSUED_AT },
      { isSecure: false, sweep: vi.fn().mockResolvedValue(undefined) },
    );

    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith(
      "Set-Cookie",
      `hs_session=${TOKEN}; Max-Age=604800; Path=/; Expires=${EXPIRES}; HttpOnly; SameSite=Lax`,
    );
  });

  it("adds Secure only when isSecure is true", () => {
    const { response, append } = fakeResponse();

    attachSession(
      response,
      { token: TOKEN, issuedAt: ISSUED_AT },
      { isSecure: true, sweep: vi.fn().mockResolvedValue(undefined) },
    );

    expect(append).toHaveBeenCalledWith(
      "Set-Cookie",
      `hs_session=${TOKEN}; Max-Age=604800; Path=/; Expires=${EXPIRES}; HttpOnly; SameSite=Lax; Secure`,
    );
  });

  it("does not sweep before the response is finished, and sweeps once after it", () => {
    const { response, finish } = fakeResponse();
    const sweep = vi.fn().mockResolvedValue(undefined);

    attachSession(response, { token: TOKEN, issuedAt: ISSUED_AT }, { isSecure: false, sweep });
    expect(sweep).not.toHaveBeenCalled();

    finish();
    finish();

    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it("logs a rejecting sweep by error code only and never throws", async () => {
    const { response, finish } = fakeResponse();
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    const failure = Object.assign(new Error("secret host and user name"), { code: "ECONNRESET" });
    const sweep = vi.fn().mockRejectedValue(failure);

    attachSession(response, { token: TOKEN, issuedAt: ISSUED_AT }, { isSecure: false, sweep });
    expect(() => finish()).not.toThrow();
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));

    expect(error).toHaveBeenCalledWith("Session sweep failed (code ECONNRESET)");
  });

  it("logs code none for an error without a code", async () => {
    const { response, finish } = fakeResponse();
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    attachSession(
      response,
      { token: TOKEN, issuedAt: ISSUED_AT },
      { isSecure: false, sweep: vi.fn().mockRejectedValue(new Error("x")) },
    );
    finish();
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith("Session sweep failed (code none)"));
  });
});
