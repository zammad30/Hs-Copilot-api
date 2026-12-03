import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { members } from "../src/database/schema/members.table.js";
import { sessions } from "../src/database/schema/sessions.table.js";
import { users } from "../src/database/schema/users.table.js";
import { workspaces } from "../src/database/schema/workspaces.table.js";
import { SessionRepository } from "../src/modules/auth/session.repository.js";
import { drizzle } from "drizzle-orm/node-postgres";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const RESET = "/api/v1/auth/reset";
const LIMIT = 10;

describe("POST /auth/reset (e2e)", () => {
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
    app = await createTestApp({ databaseUrl: database.url, clock });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function post(body: unknown, cookie?: string): request.Test {
    const call = testRequest(app)
      .post(RESET)
      .send(body as object);
    return cookie === undefined ? call : call.set("Cookie", cookie);
  }

  async function snapshotTenantTables(): Promise<string> {
    const db = drizzle({ client: database.pool });
    const rows = {
      workspaces: await db.select().from(workspaces),
      members: await db.select().from(members),
      users: await db.select().from(users),
      sessions: await db.select().from(sessions),
    };
    return JSON.stringify(rows);
  }

  it("answers 200 {ok:true} for an existing and for an unknown email, with the same body and headers", async () => {
    const existing = await createSignedInUser(database, { now: clock.now() });
    const known = await post({ email: existing.email });
    const unknown = await post({ email: "nobody@example.test" });

    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.body).toEqual({ ok: true });
    expect(unknown.body).toEqual(known.body);
    expect(known.text).toBe(unknown.text);
    for (const response of [known, unknown]) {
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(response.headers["cache-control"]).toBe("no-store");
    }
    const ignored = new Set(["x-request-id", "date", "etag"]);
    const comparable = (headers: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(headers).filter(([name]) => !ignored.has(name)));
    expect(comparable(unknown.headers)).toEqual(comparable(known.headers));
  });

  it("never echoes the email", async () => {
    const response = await post({ email: "Secret.Person@Example.test" });
    expect(response.text).not.toContain("ecret");
  });

  it("works without a session, with a bad cookie and with a valid one", async () => {
    const signedIn = await createSignedInUser(database, { now: clock.now() });
    const body = { email: "person@example.test" };
    expect((await post(body)).status).toBe(200);
    expect((await post(body, "hs_session=garbage")).status).toBe(200);
    expect((await post(body, signedIn.cookie)).status).toBe(200);
  });

  it("accepts the email in any case and with spaces around it", async () => {
    expect((await post({ email: "  Person@Example.TEST  " })).status).toBe(200);
  });

  it("calls no method of the session repository and changes no tenant table", async () => {
    await createSignedInUser(database, { now: clock.now(), email: "person@example.test" });
    const repository = app.get(SessionRepository, { strict: false });
    const spies = Object.getOwnPropertyNames(SessionRepository.prototype)
      .filter((name) => name !== "constructor")
      .map((name) => vi.spyOn(repository, name as keyof SessionRepository));
    expect(spies.length).toBeGreaterThan(0);
    const before = await snapshotTenantTables();

    await post({ email: "person@example.test" }).expect(200);
    await post({ email: "nobody@example.test" }).expect(200);

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
    expect(await snapshotTenantTables()).toBe(before);
  });

  describe("validation", () => {
    it.each([
      ["a missing email", {}],
      ["an empty email", { email: "" }],
      ["a bad format", { email: "not-an-email" }],
      ["a non-string", { email: 5 }],
      ["null", { email: null }],
      ["an email over 254 characters", { email: `${"a".repeat(250)}@example.test` }],
      ["a NUL character in the local part", { email: "per\u0000son@example.test" }],
      ["a NUL character at the end", { email: "person@example.test\u0000" }],
    ])("answers 422 for %s", async (_name, body) => {
      const response = await post(body);
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("validation_error");
    });

    it("accepts an email of exactly 254 characters", async () => {
      const local = "a".repeat(64);
      const domain = `${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(56)}.test`;
      const email = `${local}@${domain}`;
      expect(email).toHaveLength(254);
      expect((await post({ email })).status).toBe(200);
    });

    it("answers 422 for an unknown field, one issue per field", async () => {
      const response = await post({ email: "person@example.test", password: "x", extra: 1 });
      expect(response.status).toBe(422);
      expect(response.body.error.details.issues).toEqual(
        expect.arrayContaining([
          { path: "password", message: "Unknown field" },
          { path: "extra", message: "Unknown field" },
        ]),
      );
    });

    it("answers 400 for a wrong content type and for malformed JSON", async () => {
      const wrongType = await testRequest(app)
        .post(RESET)
        .set("Content-Type", "text/plain")
        .send("email=a@example.test");
      expect(wrongType.status).toBe(400);
      const malformed = await testRequest(app)
        .post(RESET)
        .set("Content-Type", "application/json")
        .send("{bad");
      expect(malformed.status).toBe(400);
      expect(malformed.body.error.code).toBe("bad_request");
    });
  });

  describe("Origin and rate limit", () => {
    it("answers 403 without the allowed Origin", async () => {
      const response = await request(app.getHttpServer())
        .post(RESET)
        .send({ email: "person@example.test" });
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: { code: "forbidden", message: "Forbidden" } });
    });

    it("answers 429 on the 11th attempt, before validation, and 403 requests are not counted", async () => {
      for (let attempt = 1; attempt <= LIMIT + 3; attempt += 1) {
        await request(app.getHttpServer()).post(RESET).send({}).expect(403);
      }
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await post({ email: "person@example.test" }).expect(200);
      }
      const limited = await post({ email: "not-an-email" });
      expect(limited.status).toBe(429);
      expect(limited.headers["retry-after"]).toBe("900");
      expect(limited.body.error.code).toBe("rate_limited");
    });
  });
});
