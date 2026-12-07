import { createHash } from "node:crypto";
import type { Type } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { Logger } from "@nestjs/common";
import { RateLimitRepository } from "../src/modules/rate-limit/rate-limit.repository.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { AlwaysUnauthenticatedGuardModule } from "./support/rate-limit-routes.module.js";
import { createTestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

// The generic limit tests use the real POST /auth/reset: public, always 200 for
// a valid body, and it needs no user. Sign-in has its own limit tests in
// test/sign-in.e2e-spec.ts. Sign-up and accept-invite are real: an empty body
// gives 422 and still counts.
const RESET = "/api/v1/auth/reset";
const SIGN_IN = "/api/v1/auth/sign-in";
const VALID_BODY = { email: "person@example.test" };
const INVALID_BODY = { email: "not-an-email" };
const LIMIT = 10;
const WINDOW_MS = 15 * 60 * 1000;

describe("rate limit on the auth routes (e2e)", () => {
  let database: TestDatabase;
  const apps: NestExpressApplication[] = [];

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  // RateLimitModule is the first import of AppModule, so it is always there.
  async function build(
    options: {
      clock?: FakeClock;
      trustProxyHops?: number;
      modules?: Type<unknown>[];
    } = {},
  ): Promise<NestExpressApplication> {
    const app = await createTestApp({
      databaseUrl: database.url,
      clock: options.clock,
      trustProxyHops: options.trustProxyHops,
      extraModules: options.modules,
    });
    apps.push(app);
    return app;
  }

  function reset(app: NestExpressApplication, forwardedFor?: string): request.Test {
    const call = testRequest(app).post(RESET).send(VALID_BODY);
    return forwardedFor === undefined ? call : call.set("X-Forwarded-For", forwardedFor);
  }

  async function statuses(calls: Promise<{ status: number }>[]): Promise<number[]> {
    return (await Promise.all(calls)).map((response) => response.status);
  }

  describe("the limit", () => {
    it("lets 10 requests through and answers the 11th with 429 and Retry-After", async () => {
      const app = await build({ clock: new FakeClock() });
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app).expect(200, { ok: true });
      }

      const response = await reset(app).expect(429);

      expect(response.headers["retry-after"]).toBe("900");
      expect(response.headers["x-request-id"]).toBeDefined();
      expect(response.body).toEqual({
        error: {
          code: "rate_limited",
          message: "Too many requests",
          details: { retryAfterSeconds: 900 },
        },
      });
    });

    it("counts down Retry-After and opens a new window when the old one ends", async () => {
      const clock = new FakeClock();
      const app = await build({ clock });
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app).expect(200);
      }

      clock.advance(300_000);
      const middle = await reset(app).expect(429);
      expect(middle.headers["retry-after"]).toBe("600");
      expect(middle.body.error.details).toEqual({ retryAfterSeconds: 600 });

      clock.advance(WINDOW_MS - 300_000 - 1_000);
      expect((await reset(app).expect(429)).headers["retry-after"]).toBe("1");

      clock.advance(1_000);
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app).expect(200);
      }
      await reset(app).expect(429);
    });

    it("counts a request that the route rejects as well as one that succeeds", async () => {
      const app = await build();
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await testRequest(app).post(RESET).send(INVALID_BODY).expect(422);
      }
      await reset(app).expect(429);
    });

    it("does not count a request that the Origin check refused", async () => {
      const app = await build();
      for (let attempt = 1; attempt <= LIMIT + 5; attempt += 1) {
        await request(app.getHttpServer())
          .post(RESET)
          .set("Origin", "https://evil.example.test")
          .send(VALID_BODY)
          .expect(403);
      }
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app).expect(200);
      }
      await reset(app).expect(429);
    });

    it("keeps one bucket per route", async () => {
      const app = await build();
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app).expect(200);
      }
      await reset(app).expect(429);

      // Sign-in is real: an unknown email gives 401 every time, and still counts.
      const others: [string, object, number][] = [
        [SIGN_IN, { email: "person@example.test", password: "x" }, 401],
        ["/api/v1/auth/sign-up", {}, 422],
        ["/api/v1/auth/accept-invite", {}, 422],
      ];
      for (const [path, body, status] of others) {
        for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
          await testRequest(app).post(path).send(body).expect(status);
        }
        await testRequest(app).post(path).send(body).expect(429);
      }
    });

    it("lets exactly 10 of 20 parallel requests through", async () => {
      const app = await build();
      const results = await statuses(Array.from({ length: 20 }, () => reset(app)));
      expect(results.filter((status) => status === 200)).toHaveLength(LIMIT);
      expect(results.filter((status) => status === 429)).toHaveLength(LIMIT);
    });

    it("does not count a GET, and does not limit routes outside the four", async () => {
      const app = await build();
      for (let attempt = 1; attempt <= LIMIT + 2; attempt += 1) {
        await testRequest(app).get(RESET).expect(404);
      }
      await reset(app).expect(200);
    });
  });

  describe("order of checks", () => {
    it("answers 429 before 422 on a bad body", async () => {
      const app = await build();
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await testRequest(app).post(RESET).send(INVALID_BODY).expect(422);
      }
      const response = await testRequest(app).post(RESET).send(INVALID_BODY);
      expect(response.status).toBe(429);
      expect(response.body.error.code).toBe("rate_limited");
    });

    // RateLimitModule is always imported before the extra modules, so this test
    // covers one import order only. createApp always builds AppModule, so an app
    // with the guard first cannot be built (docs/architecture.md, section 12).
    it("answers 429 before 401 when a guard answers 401 to every request", async () => {
      const app = await build({
        modules: [AlwaysUnauthenticatedGuardModule],
      });
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        const response = await reset(app);
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe("unauthenticated");
      }
      const response = await reset(app);
      expect(response.status).toBe(429);
      expect(response.body.error.code).toBe("rate_limited");
    });

    it("answers 400 and 413 from the body parser first, and does not count those requests", async () => {
      const app = await build();
      for (let attempt = 1; attempt < LIMIT; attempt += 1) {
        await reset(app).expect(200);
      }

      await testRequest(app)
        .post(RESET)
        .set("Content-Type", "application/json")
        .send("{bad")
        .expect(400);
      await testRequest(app)
        .post(RESET)
        .send({ email: "a@example.test", filler: "x".repeat(200_000) })
        .expect(413);

      await reset(app).expect(200);
      await reset(app).expect(429);
    });
  });

  describe("client address and TRUST_PROXY_HOPS", () => {
    it("ignores X-Forwarded-For with 0 hops, so one client cannot make new buckets", async () => {
      const app = await build({ trustProxyHops: 0 });
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app, `198.51.100.${attempt}`).expect(200);
      }
      await reset(app, "198.51.100.99").expect(429);
    });

    it("uses the address from the proxy with 1 hop, one bucket per address", async () => {
      const app = await build({ trustProxyHops: 1 });
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app, "198.51.100.1").expect(200);
      }
      await reset(app, "198.51.100.1").expect(429);
      await reset(app, "198.51.100.2").expect(200);
    });

    it("cannot be moved to another bucket by a spoofed header", async () => {
      const app = await build({ trustProxyHops: 1 });
      // The proxy appends the real address (198.51.100.1) on the right.
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app, `10.0.0.${attempt}, 198.51.100.1`).expect(200);
      }
      await reset(app, "203.0.113.50, 198.51.100.1").expect(429);
      await reset(app, "198.51.100.1").expect(429);
      await reset(app, "10.0.0.1, 198.51.100.2").expect(200);
    });

    it("keeps the same bucket for the IPv4 and the mapped IPv6 spelling of an address", async () => {
      const app = await build({ trustProxyHops: 1 });
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app, attempt % 2 === 0 ? "198.51.100.1" : "::ffff:198.51.100.1").expect(200);
      }
      await reset(app, "198.51.100.1").expect(429);
    });

    it("shares one bucket per IPv6 /64", async () => {
      const app = await build({ trustProxyHops: 1 });
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app, `2001:db8:1:2::${attempt.toString(16)}`).expect(200);
      }
      await reset(app, "2001:db8:1:2:ffff::1").expect(429);
      await reset(app, "2001:db8:1:3::1").expect(200);
    });

    // The deploy value: Vercel rewrite, then the host proxy. The host proxy appends
    // the address it saw (the Vercel one) and the socket is the host proxy itself,
    // so with 2 hops the client is the second entry from the right.
    const CLIENT = "198.51.100.1";
    const VERCEL = "203.0.113.9";
    it.each([
      {
        name: "a changed spoofed prefix stays in the client bucket",
        exhaust: (attempt: number) => `10.0.0.${attempt}, ${CLIENT}, ${VERCEL}`,
        probe: `192.0.2.77, ${CLIENT}, ${VERCEL}`,
        status: 429,
      },
      {
        name: "another client gets its own bucket",
        exhaust: (attempt: number) => `10.0.0.${attempt}, ${CLIENT}, ${VERCEL}`,
        probe: `10.0.0.1, 198.51.100.2, ${VERCEL}`,
        status: 200,
      },
      {
        name: "a one entry header uses a stable bucket",
        exhaust: () => CLIENT,
        probe: CLIENT,
        status: 429,
      },
      {
        name: "a one entry header of another address uses another bucket",
        exhaust: () => CLIENT,
        probe: "198.51.100.2",
        status: 200,
      },
    ])("with 2 hops, $name", async ({ exhaust, probe, status }) => {
      const app = await build({ trustProxyHops: 2 });
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await reset(app, exhaust(attempt)).expect(200);
      }
      await reset(app, probe).expect(status);
    });
  });

  describe("what is stored", () => {
    it("keeps only hashes, never an address", async () => {
      const app = await build({ trustProxyHops: 1 });
      await reset(app, "203.0.113.7").expect(200);
      await reset(app).expect(200);
      await testRequest(app)
        .post("/api/v1/auth/sign-up")
        .set("X-Forwarded-For", "2001:db8:1:2::9")
        .send({})
        .expect(422);

      const result = await database.pool.query<{
        key_hash: string;
        window_start: Date;
        count: number;
      }>("SELECT key_hash, window_start, count FROM rate_limits");

      expect(result.rows).toHaveLength(3);
      for (const row of result.rows) {
        expect(row.key_hash).toMatch(/^[0-9a-f]{64}$/);
        expect(row.count).toBe(1);
      }
      const everything = JSON.stringify(result.rows);
      for (const address of ["203.0.113.7", "127.0.0.1", "2001", "db8", "::ffff"]) {
        expect(everything).not.toContain(address);
      }
      const expectedKey = createHash("sha256").update("reset:203.0.113.7").digest("hex");
      expect(result.rows.map((row) => row.key_hash)).toContain(expectedKey);
    });
  });

  describe("cleanup of old rows", () => {
    async function countRows(): Promise<number> {
      const result = await database.pool.query<{ count: string }>(
        "SELECT count(*) AS count FROM rate_limits",
      );
      return Number(result.rows[0]?.count);
    }

    it("removes rows whose window ended and keeps the live ones, after the response", async () => {
      const clock = new FakeClock();
      const app = await build({ clock, trustProxyHops: 1 });
      await reset(app, "198.51.100.1").expect(200);
      expect(await countRows()).toBe(1);

      clock.advance(WINDOW_MS + 60_000);
      await reset(app, "198.51.100.2").expect(200);

      await vi.waitFor(async () => {
        expect(await countRows()).toBe(1);
      });
      const remaining = await database.pool.query<{ key_hash: string }>(
        "SELECT key_hash FROM rate_limits",
      );
      expect(remaining.rows[0]?.key_hash).toBe(
        createHash("sha256").update("reset:198.51.100.2").digest("hex"),
      );
    });

    it("keeps a row whose window has not ended", async () => {
      const clock = new FakeClock();
      const app = await build({ clock, trustProxyHops: 1 });
      await reset(app, "198.51.100.1").expect(200);
      clock.advance(WINDOW_MS - 1_000);
      await reset(app, "198.51.100.2").expect(200);
      const repository = app.get(RateLimitRepository, { strict: false });
      // The cutoff the service uses: one window before now.
      const deleted = await repository.deleteExpired(
        new Date(clock.now().getTime() - WINDOW_MS),
        100,
      );
      expect(deleted).toBe(0);
      expect(await countRows()).toBe(2);
    });

    it("never changes the response when the cleanup fails, and logs only the code", async () => {
      const clock = new FakeClock();
      const app = await build({ clock });
      const repository = app.get(RateLimitRepository, { strict: false });
      const failing = vi
        .spyOn(repository, "deleteExpired")
        .mockRejectedValue(Object.assign(new Error("password=hunter2"), { code: "57P01" }));
      const errorLog = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      await reset(app).expect(200, { ok: true });

      await vi.waitFor(() => {
        expect(failing).toHaveBeenCalledTimes(1);
        expect(errorLog).toHaveBeenCalledTimes(1);
      });
      expect(JSON.stringify(errorLog.mock.calls)).toContain("57P01");
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain("hunter2");
    });
  });

  describe("when the counter cannot be updated", () => {
    it("does not serve the route (fail closed) and leaks nothing", async () => {
      const app = await build();
      const repository = app.get(RateLimitRepository, { strict: false });
      vi.spyOn(repository, "hit").mockRejectedValue(new Error("password=hunter2 host=db.internal"));
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      const response = await reset(app);

      // 500 until open item 12 maps database failures to 503 for every repository.
      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        error: { code: "internal_error", message: "Something went wrong" },
      });
      expect(JSON.stringify(response.body)).not.toContain("hunter2");
    });
  });
});
