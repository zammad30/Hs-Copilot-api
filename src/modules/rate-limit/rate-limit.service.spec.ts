import { createHash } from "node:crypto";
import { FakeClock } from "../../../test/support/fake-clock.js";
import { RateLimitRepository } from "./rate-limit.repository.js";
import { RATE_LIMIT_SCOPES } from "./rate-limit.routes.js";
import { RateLimitService, buildRateLimitKey } from "./rate-limit.service.js";

const START = "2026-01-01T00:00:00.000Z";

function createService(clock = new FakeClock(START)) {
  const hit = vi.fn<RateLimitRepository["hit"]>();
  const deleteExpired = vi.fn<RateLimitRepository["deleteExpired"]>().mockResolvedValue(0);
  const repository = { hit, deleteExpired } as unknown as RateLimitRepository;
  return { service: new RateLimitService(repository, clock), hit, deleteExpired, clock };
}

describe("buildRateLimitKey", () => {
  it("is the SHA-256 hex of scope and normalized address", () => {
    expect(buildRateLimitKey("sign-in", "203.0.113.7")).toBe(
      createHash("sha256").update("sign-in:203.0.113.7").digest("hex"),
    );
  });

  it("is 64 lowercase hex characters and holds no readable address", () => {
    const key = buildRateLimitKey("reset", "203.0.113.7");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("203");
  });

  it("differs per scope and per address", () => {
    const keys = new Set(RATE_LIMIT_SCOPES.map((scope) => buildRateLimitKey(scope, "203.0.113.7")));
    expect(keys.size).toBe(RATE_LIMIT_SCOPES.length);
    expect(buildRateLimitKey("sign-in", "203.0.113.7")).not.toBe(
      buildRateLimitKey("sign-in", "203.0.113.8"),
    );
  });

  it("gives a mapped IPv6 address and the IPv4 address the same key", () => {
    expect(buildRateLimitKey("sign-in", "::ffff:203.0.113.7")).toBe(
      buildRateLimitKey("sign-in", "203.0.113.7"),
    );
  });

  it("puts a missing address in one shared bucket", () => {
    expect(buildRateLimitKey("sign-in", undefined)).toBe(buildRateLimitKey("sign-in", "nonsense"));
  });
});

describe("RateLimitService.hit", () => {
  it("allows counts 1 to 10 and refuses 11", async () => {
    const { service, hit, clock } = createService();
    for (const [count, isAllowed] of [
      [1, true],
      [10, true],
      [11, false],
      [500, false],
    ] as const) {
      hit.mockResolvedValueOnce({ windowStart: clock.now(), count });
      expect((await service.hit("sign-in", "203.0.113.7")).isAllowed).toBe(isAllowed);
    }
  });

  it("passes the clock time, a 900 second window and the hashed key to the repository", async () => {
    const { service, hit, clock } = createService();
    hit.mockResolvedValue({ windowStart: clock.now(), count: 1 });
    await service.hit("sign-up", "203.0.113.7");
    expect(hit).toHaveBeenCalledWith(
      buildRateLimitKey("sign-up", "203.0.113.7"),
      new Date(START),
      900,
    );
  });

  it("reports the seconds left in the window, rounded up, at least 1", async () => {
    const { service, hit, clock } = createService();
    const windowStart = clock.now();
    hit.mockResolvedValue({ windowStart, count: 11 });

    expect((await service.hit("sign-in", "1.1.1.1")).retryAfterSeconds).toBe(900);
    clock.advance(299_100);
    expect((await service.hit("sign-in", "1.1.1.1")).retryAfterSeconds).toBe(601);
    clock.advance(600_000);
    expect((await service.hit("sign-in", "1.1.1.1")).retryAfterSeconds).toBe(1);
    clock.advance(5_000);
    expect((await service.hit("sign-in", "1.1.1.1")).retryAfterSeconds).toBe(1);
  });

  it("does not catch a repository failure", async () => {
    const { service, hit } = createService();
    hit.mockRejectedValue(new Error("connection refused"));
    await expect(service.hit("sign-in", "1.1.1.1")).rejects.toThrow("connection refused");
  });
});

describe("RateLimitService.cleanUpIfDue", () => {
  it("deletes at most 100 rows older than the window", async () => {
    const { service, deleteExpired } = createService();
    await service.cleanUpIfDue();
    expect(deleteExpired).toHaveBeenCalledWith(new Date("2025-12-31T23:45:00.000Z"), 100);
  });

  it("runs at most once a minute", async () => {
    const { service, deleteExpired, clock } = createService();
    await service.cleanUpIfDue();
    clock.advance(59_999);
    await service.cleanUpIfDue();
    expect(deleteExpired).toHaveBeenCalledTimes(1);
    clock.advance(1);
    await service.cleanUpIfDue();
    expect(deleteExpired).toHaveBeenCalledTimes(2);
  });

  it("waits a minute before it tries again after a failure", async () => {
    const { service, deleteExpired, clock } = createService();
    deleteExpired.mockRejectedValueOnce(new Error("boom"));
    await expect(service.cleanUpIfDue()).rejects.toThrow("boom");
    await service.cleanUpIfDue();
    expect(deleteExpired).toHaveBeenCalledTimes(1);
    clock.advance(60_000);
    await service.cleanUpIfDue();
    expect(deleteExpired).toHaveBeenCalledTimes(2);
  });
});
