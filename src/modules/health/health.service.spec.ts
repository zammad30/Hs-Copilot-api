import { Logger } from "@nestjs/common";
import { AppError } from "../../common/errors/app-error.js";
import type { Database } from "../../database/database.tokens.js";
import { HealthRepository } from "./health.repository.js";
import { DATABASE_PING_TIMEOUT_MS, HealthService } from "./health.service.js";

const SECRET_TEXT = "password authentication failed for user hunter2 at db.secret.test";

function createService(execute: () => Promise<unknown>) {
  const executeSpy = vi.fn(execute);
  const repository = new HealthRepository({ execute: executeSpy } as unknown as Database);
  return { service: new HealthService(repository), execute: executeSpy };
}

async function catchError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

describe("HealthService", () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("reports ok when the database answers", async () => {
    const { service, execute } = createService(() => Promise.resolve([]));
    await expect(service.check()).resolves.toEqual({ status: "ok" });
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("retries the ping once and reports ok if the second try works", async () => {
    const execute = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValue([]);
    const { service } = createService(execute);
    await expect(service.check()).resolves.toEqual({ status: "ok" });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("throws 503 service_unavailable without the driver text when both tries fail", async () => {
    const { service, execute } = createService(() => Promise.reject(new Error(SECRET_TEXT)));
    const error = await catchError(service.check());
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({
      status: 503,
      code: "service_unavailable",
      message: "Service unavailable",
    });
    expect(JSON.stringify(error)).not.toContain("hunter2");
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("logs the error code but never the driver message", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const failure = Object.assign(new Error(SECRET_TEXT), { code: "ECONNREFUSED" });
    const { service } = createService(() => Promise.reject(failure));
    await catchError(service.check());
    const logged = warn.mock.calls.map((call) => String(call[0])).join(" ");
    expect(logged).toContain("ECONNREFUSED");
    expect(logged).not.toContain("hunter2");
  });

  it("throws 503 when the ping does not finish within the limit", async () => {
    vi.useFakeTimers();
    const { service } = createService(() => new Promise<unknown>(() => undefined));
    const outcome = catchError(service.check());
    await vi.advanceTimersByTimeAsync(DATABASE_PING_TIMEOUT_MS - 1);
    let isSettled = false;
    void outcome.then(() => {
      isSettled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(isSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ status: 503, code: "service_unavailable" });
  });

  it("shares one ping between requests that arrive together", async () => {
    let finish: () => void = () => undefined;
    const { service, execute } = createService(
      () =>
        new Promise<unknown>((resolve) => {
          finish = () => {
            resolve([]);
          };
        }),
    );
    const first = service.check();
    const second = service.check();
    finish();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { status: "ok" },
      { status: "ok" },
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a ping that timed out", async () => {
    vi.useFakeTimers();
    const execute = vi
      .fn<() => Promise<unknown>>()
      .mockReturnValueOnce(new Promise<unknown>(() => undefined))
      .mockResolvedValue([]);
    const { service } = createService(execute);
    const timedOut = catchError(service.check());
    await vi.advanceTimersByTimeAsync(DATABASE_PING_TIMEOUT_MS);
    await timedOut;
    await expect(service.check()).resolves.toEqual({ status: "ok" });
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
