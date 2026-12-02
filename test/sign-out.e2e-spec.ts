import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { sessions } from "../src/database/schema/sessions.table.js";
import { SessionRepository } from "../src/modules/auth/session.repository.js";
import { RateLimitModule } from "../src/modules/rate-limit/rate-limit.module.js";
import { AuthProbeRoutesModule } from "./support/auth-probe-routes.module.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const SIGN_OUT = "/api/v1/auth/sign-out";
const ANY = "/api/v1/auth-probe/any";
const CLEARING_COOKIE =
  "hs_session=; Max-Age=0; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax";

describe("POST /auth/sign-out (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;
  let clock: FakeClock;

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    clock = new FakeClock("2026-03-01T12:00:00.000Z");
    app = await createTestApp({
      databaseUrl: database.url,
      clock,
      extraModules: [RateLimitModule, AuthProbeRoutesModule],
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function signedIn(overrides: { workspaceId?: string; role?: "admin" | "reviewer" } = {}) {
    return createSignedInUser(database, { now: clock.now(), ...overrides });
  }

  async function countSessions(user: SignedInUser): Promise<number> {
    const db = drizzle({ client: database.pool });
    const rows = await db.select().from(sessions).where(eq(sessions.id, user.sessionId));
    return rows.length;
  }

  function expectClearingCookie(response: { status: number; headers: Record<string, unknown> }) {
    expect(response.status).toBe(204);
    expect(response.headers["set-cookie"]).toEqual([CLEARING_COOKIE]);
  }

  it("deletes the session, clears the cookie and ends the session for good", async () => {
    const user = await signedIn();
    const response = await testRequest(app).post(SIGN_OUT).set("Cookie", user.cookie);
    expectClearingCookie(response);
    expect(response.text).toBe("");
    expect(await countSessions(user)).toBe(0);

    const after = await request(app.getHttpServer()).get(ANY).set("Cookie", user.cookie);
    expect(after.status).toBe(401);
  });

  it("answers 204 and clears the cookie with no cookie at all", async () => {
    expectClearingCookie(await testRequest(app).post(SIGN_OUT));
  });

  it("answers 204 and clears the cookie for a bad format and an unknown token", async () => {
    expectClearingCookie(await testRequest(app).post(SIGN_OUT).set("Cookie", "hs_session=short"));
    expectClearingCookie(
      await testRequest(app)
        .post(SIGN_OUT)
        .set("Cookie", `hs_session=${"A".repeat(43)}`),
    );
  });

  it("answers 204, clears the cookie and removes the row of an expired session", async () => {
    const user = await signedIn();
    clock.advance(8 * 24 * 60 * 60 * 1000);
    expectClearingCookie(await testRequest(app).post(SIGN_OUT).set("Cookie", user.cookie));
    expect(await countSessions(user)).toBe(0);
  });

  it("leaves other sessions of the same user and of other users alone", async () => {
    const user = await signedIn();
    const other = await signedIn();
    await testRequest(app).post(SIGN_OUT).set("Cookie", user.cookie);
    expect(await countSessions(other)).toBe(1);
    const stillIn = await request(app.getHttpServer()).get(ANY).set("Cookie", other.cookie);
    expect(stillIn.status).toBe(200);
  });

  it("does not need a session and does not count against the rate limit", async () => {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      expectClearingCookie(await testRequest(app).post(SIGN_OUT));
    }
  });

  it("answers 403 without the allowed Origin, like every other write", async () => {
    const response = await request(app.getHttpServer()).post(SIGN_OUT);
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: { code: "forbidden", message: "Forbidden" } });
  });

  it("answers 503, still clears the cookie and logs only the code when the delete fails", async () => {
    const secretText = "password authentication failed for user db_admin";
    const user = await signedIn();
    const repository = app.get(SessionRepository, { strict: false });
    vi.spyOn(repository, "deleteByTokenHash").mockRejectedValue(
      Object.assign(new Error(secretText), { code: "28P01" }),
    );
    const warn = vi.spyOn(Logger.prototype, "warn");
    const error = vi.spyOn(Logger.prototype, "error");

    const response = await testRequest(app).post(SIGN_OUT).set("Cookie", user.cookie);
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: { code: "service_unavailable", message: "Service unavailable" },
    });
    expect(response.headers["set-cookie"]).toEqual([CLEARING_COOKIE]);

    const everything = JSON.stringify([response.body, warn.mock.calls, error.mock.calls]);
    expect(everything).toContain("28P01");
    expect(everything).not.toContain(secretText);
    expect(everything).not.toContain(user.token);
  });
});
