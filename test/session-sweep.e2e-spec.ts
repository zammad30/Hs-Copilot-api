import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { SessionRepository } from "../src/modules/auth/session.repository.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser, createUserWithoutSession } from "./support/signed-in-user.js";
import type { UserWithoutSession } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const SIGN_IN = "/api/v1/auth/sign-in";
const START = "2026-03-01T12:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD = "correct horse battery";
const EMAIL = "mina@example.test";
const SETTLE_MS = 100;

describe("sweep of expired sessions (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;
  let clock: FakeClock;
  let user: UserWithoutSession;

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
    user = await createUserWithoutSession(database, {
      now: clock.now(),
      password: PASSWORD,
      email: EMAIL,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function signIn(body: unknown = { email: EMAIL, password: PASSWORD }): request.Test {
    return testRequest(app)
      .post(SIGN_IN)
      .send(body as object);
  }

  // Many sessions of one user in one statement, each with its own hash.
  async function insertSessions(
    owner: UserWithoutSession,
    count: number,
    tag: string,
    expiresAt: Date,
  ): Promise<void> {
    await database.pool.query(
      `INSERT INTO sessions (id, workspace_id, user_id, token_hash, created_at, last_used_at, expires_at)
       SELECT gen_random_uuid(), $1::uuid, $2::uuid,
              encode(sha256(convert_to($3::text || g::text, 'UTF8')), 'hex'),
              $4::timestamptz, $4::timestamptz, $5::timestamptz
       FROM generate_series(1, $6::int) AS g`,
      [
        owner.workspaceId,
        owner.userId,
        tag,
        new Date(expiresAt.getTime() - DAY_MS),
        expiresAt,
        count,
      ],
    );
  }

  async function countSessions(): Promise<number> {
    const result = await database.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM sessions",
    );
    return result.rows[0]?.count ?? -1;
  }

  async function countExpired(): Promise<number> {
    const result = await database.pool.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM sessions WHERE expires_at <= $1",
      [clock.now()],
    );
    return result.rows[0]?.count ?? -1;
  }

  function spyOnDeleteExpired() {
    const repository = app.get(SessionRepository, { strict: false });
    return vi.spyOn(repository, "deleteExpired");
  }

  function settle(): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, SETTLE_MS);
    });
  }

  function spyOnAllLogs() {
    return (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
  }

  it("deletes expired sessions and keeps valid ones, after a successful sign-in", async () => {
    const other = await createSignedInUser(database, { now: clock.now() });
    await insertSessions(user, 3, "expired", new Date(clock.now().getTime() - DAY_MS));
    await insertSessions(user, 2, "valid", new Date(clock.now().getTime() + DAY_MS));
    expect(await countSessions()).toBe(1 + 3 + 2);

    await signIn().expect(200);

    await vi.waitFor(async () => {
      expect(await countExpired()).toBe(0);
    });
    // 2 valid of the user, the new one, and the session of the other workspace.
    expect(await countSessions()).toBe(2 + 1 + 1);
    const kept = await database.pool.query<{ id: string }>(
      "SELECT id FROM sessions WHERE id = $1",
      [other.sessionId],
    );
    expect(kept.rows).toHaveLength(1);
  });

  it("deletes a session that expires exactly now and keeps one that expires a millisecond later", async () => {
    await insertSessions(user, 1, "at-now", clock.now());
    await insertSessions(user, 1, "just-after", new Date(clock.now().getTime() + 1));

    await signIn().expect(200);

    await vi.waitFor(async () => {
      expect(await countSessions()).toBe(2);
    });
    const left = await database.pool.query<{ expires_at: Date }>(
      "SELECT expires_at FROM sessions ORDER BY expires_at",
    );
    expect(left.rows[0]?.expires_at).toEqual(new Date(clock.now().getTime() + 1));
  });

  it("deletes at most 100 per run and finishes on a later run", async () => {
    const spy = spyOnDeleteExpired();
    await insertSessions(user, 150, "old", new Date(clock.now().getTime() - DAY_MS));

    await signIn().expect(200);
    await vi.waitFor(async () => {
      expect(await countExpired()).toBe(50);
    });
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await countExpired()).toBe(50);

    clock.advance(60_000);
    await signIn().expect(200);
    await vi.waitFor(async () => {
      expect(await countExpired()).toBe(0);
    });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  // A plain `IN (select ... limit ... for update skip locked)` runs the subquery
  // again for each row and removed more rows than the limit. Called directly, so
  // the test does not depend on the sign-in that triggers the sweep.
  it("never deletes more rows than its limit", async () => {
    await insertSessions(user, 40, "old", new Date(clock.now().getTime() - DAY_MS));
    const repository = app.get(SessionRepository, { strict: false });

    const removed = await repository.deleteExpired(clock.now(), 5);

    expect(removed).toBe(5);
    expect(await countExpired()).toBe(35);
  });

  it("starts after the response is finished and does not hold it back", async () => {
    const events: string[] = [];
    let release: (count: number) => void = () => undefined;
    const spy = spyOnDeleteExpired().mockImplementation(() => {
      events.push("sweep");
      return new Promise<number>((resolve) => {
        release = resolve;
      });
    });
    // Registered after the app's own listener, so its finish listener comes
    // before the one the sign-in handler adds later.
    app.getHttpServer().on("request", (_request: unknown, response: NodeJS.EventEmitter) => {
      response.once("finish", () => {
        events.push("finish");
      });
    });

    const response = await signIn();

    expect(response.status).toBe(200);
    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1);
    });
    expect(events).toEqual(["finish", "sweep"]);
    release(0);
  });

  it("runs at most once a minute per process", async () => {
    const spy = spyOnDeleteExpired();

    await signIn().expect(200);
    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1);
    });

    clock.advance(59_999);
    await signIn().expect(200);
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);

    clock.advance(1);
    await signIn().expect(200);
    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(2);
    });
  });

  it("never changes the response when the sweep fails, and logs only the code", async () => {
    const secretText = "password authentication failed for user db_admin";
    const spy = spyOnDeleteExpired().mockRejectedValue(
      Object.assign(new Error(secretText), { code: "28P01" }),
    );
    const logs = spyOnAllLogs();

    const response = await signIn();

    expect(response.status).toBe(200);
    expect(response.body.session.email).toBe(EMAIL);
    expect(response.headers["set-cookie"]).toHaveLength(1);
    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(logs.map((log) => log.mock.calls))).toContain("28P01");
    });
    const logged = JSON.stringify(logs.map((log) => log.mock.calls));
    expect(logged).not.toContain(secretText);
    expect(logged).not.toContain(PASSWORD);
    expect(await countSessions()).toBe(1);
  });

  it("does not start for a failed sign-in, a bad body or a refused request", async () => {
    const spy = spyOnDeleteExpired();

    await signIn({ email: EMAIL, password: "wrong password" }).expect(401);
    await signIn({ email: "nobody@example.test", password: "wrong password" }).expect(401);
    await signIn({ email: "not-an-email" }).expect(422);
    await request(app.getHttpServer())
      .post(SIGN_IN)
      .send({ email: EMAIL, password: PASSWORD })
      .expect(403);
    await settle();
    expect(spy).not.toHaveBeenCalled();

    await signIn().expect(200);
    await vi.waitFor(() => {
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  it("is not started by any other route", async () => {
    const signedIn = await createSignedInUser(database, { now: clock.now() });
    const spy = spyOnDeleteExpired();

    await testRequest(app).get("/api/v1/me").set("Cookie", signedIn.cookie).expect(200);
    await testRequest(app).post("/api/v1/auth/sign-out").set("Cookie", signedIn.cookie).expect(204);
    await testRequest(app).post("/api/v1/auth/reset").send({ email: EMAIL }).expect(200);
    await settle();

    expect(spy).not.toHaveBeenCalled();
  });
});
