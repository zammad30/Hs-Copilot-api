import type { NestExpressApplication } from "@nestjs/platform-express";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import request from "supertest";
import { members } from "../src/database/schema/members.table.js";
import { sessions } from "../src/database/schema/sessions.table.js";
import { CONTRACT_PLANS } from "./support/contract-plans.js";
import { createTestApp, TEST_ORIGIN } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const PLANS = "/api/v1/plans";
const START = "2026-03-01T12:00:00.000Z";
const MINUTE_MS = 60 * 1000;

describe("GET /plans (e2e)", () => {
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
    clock = new FakeClock(START);
    app = await createTestApp({ databaseUrl: database.url, clock });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function signedIn(role: SignedInUser["role"] = "analyst"): Promise<SignedInUser> {
    return createSignedInUser(database, { now: clock.now(), role });
  }

  async function rowCounts(): Promise<Record<string, number>> {
    const tables = await database.pool.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' order by tablename",
    );
    const counts: Record<string, number> = {};
    for (const { tablename } of tables.rows) {
      const result = await database.pool.query<{ count: string }>(
        `select count(*) as count from "${tablename}"`,
      );
      counts[tablename] = Number(result.rows[0]?.count);
    }
    return counts;
  }

  it("returns 200 with the contract catalog and no session", async () => {
    const response = await request(app.getHttpServer()).get(PLANS).expect(200);

    expect(response.body).toEqual({ items: CONTRACT_PLANS });
    expect(Object.keys(response.body)).toEqual(["items"]);
    expect(response.body.items.map((plan: { id: string }) => plan.id)).toEqual([
      "free",
      "solo",
      "team",
    ]);
  });

  it("sends exactly the public cache header and an X-Request-Id", async () => {
    const response = await request(app.getHttpServer()).get(PLANS).expect(200);

    expect(response.headers["cache-control"]).toBe("public, max-age=300");
    expect(response.headers["x-request-id"]).toBeTruthy();
  });

  it("sends Vary with Origin when the Origin is allowed", async () => {
    const response = await request(app.getHttpServer())
      .get(PLANS)
      .set("Origin", TEST_ORIGIN)
      .expect(200);

    expect(response.headers["vary"]).toMatch(/\bOrigin\b/);
    expect(response.headers["access-control-allow-origin"]).toBe(TEST_ORIGIN);
  });

  it("serves the same body for every role", async () => {
    for (const role of ["analyst", "reviewer", "admin"] as const) {
      const user = await signedIn(role);
      const response = await testRequest(app).get(PLANS).set("Cookie", user.cookie).expect(200);
      expect(response.body).toEqual({ items: CONTRACT_PLANS });
    }
  });

  it("does not run the session lookup or touch for a valid cookie", async () => {
    const user = await signedIn();
    const db = drizzle({ client: database.pool });
    const readState = async () => {
      const session = await db.select().from(sessions).where(eq(sessions.id, user.sessionId));
      const member = await db.select().from(members).where(eq(members.id, user.userId));
      return { session: session[0], member: member[0] };
    };
    const anonymous = await testRequest(app).get(PLANS).expect(200);
    const before = await readState();

    // Past the 5 minute mark, so a touch would happen if the guard ran one.
    clock.advance(10 * MINUTE_MS);
    const withCookie = await testRequest(app).get(PLANS).set("Cookie", user.cookie).expect(200);
    const after = await readState();

    expect(withCookie.headers["set-cookie"]).toBeUndefined();
    expect(anonymous.headers["set-cookie"]).toBeUndefined();
    expect(withCookie.body).toEqual(anonymous.body);
    expect(withCookie.headers["cache-control"]).toBe(anonymous.headers["cache-control"]);
    expect(after.session?.lastUsedAt).toEqual(before.session?.lastUsedAt);
    expect(after.session?.expiresAt).toEqual(before.session?.expiresAt);
    expect(after.member?.lastActiveAt).toEqual(before.member?.lastActiveAt);
  });

  it("control: a signed-in route does touch the session at the same clock", async () => {
    const user = await signedIn();
    const db = drizzle({ client: database.pool });
    clock.advance(10 * MINUTE_MS);

    await testRequest(app).get("/api/v1/me").set("Cookie", user.cookie).expect(200);

    const session = (await db.select().from(sessions).where(eq(sessions.id, user.sessionId)))[0];
    expect(session?.lastUsedAt).toEqual(clock.now());
  });

  it("writes no row anywhere, with or without a cookie", async () => {
    const user = await signedIn();
    const before = await rowCounts();

    await request(app.getHttpServer()).get(PLANS).expect(200);
    await testRequest(app).get(PLANS).set("Cookie", user.cookie).expect(200);

    const after = await rowCounts();
    expect(after).toEqual(before);
    expect(after["rate_limits"]).toBe(0);
  });

  it("does not check the Origin of a GET", async () => {
    await request(app.getHttpServer()).get(PLANS).expect(200);
    await request(app.getHttpServer())
      .get(PLANS)
      .set("Origin", "https://other.example.test")
      .expect(200);
  });

  it("refuses POST without Origin with 403 forbidden", async () => {
    const response = await request(app.getHttpServer()).post(PLANS).send({}).expect(403);
    expect(response.body.error.code).toBe("forbidden");
  });

  it("answers POST with an allowed Origin as an unknown method: 404 not_found, no-store", async () => {
    const response = await testRequest(app).post(PLANS).send({}).expect(404);

    expect(response.body.error.code).toBe("not_found");
    expect(response.headers["cache-control"]).toBe("no-store");
  });

  it("answers a conditional GET with 304 and keeps the cache header", async () => {
    const first = await request(app.getHttpServer()).get(PLANS).expect(200);
    const etag = first.headers["etag"];
    expect(typeof etag).toBe("string");

    const second = await request(app.getHttpServer())
      .get(PLANS)
      .set("If-None-Match", String(etag))
      .expect(304);
    expect(second.headers["cache-control"]).toBe("public, max-age=300");
  });
});
