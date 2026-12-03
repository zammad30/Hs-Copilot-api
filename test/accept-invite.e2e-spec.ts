import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Pool } from "pg";
import request from "supertest";
import { hashToken } from "../src/common/tokens/opaque-token.js";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { PasswordHasher } from "../src/modules/auth/password-hasher.service.js";
import { SessionRepository } from "../src/modules/auth/session.repository.js";
import { SessionService } from "../src/modules/auth/session.service.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser, removeMemberLikeTheService } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const ACCEPT = "/api/v1/auth/accept-invite";
const INVITE = "/api/v1/members/invite";
const MEMBERS = "/api/v1/members";
const SIGN_IN = "/api/v1/auth/sign-in";
const ME = "/api/v1/me";
const START = "2026-03-01T12:00:00.000Z";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const LIMIT = 10;
const PASSWORD = "correct horse battery";
const EMAIL = "invited@example.test";
const COOKIE_PATTERN =
  /^hs_session=([A-Za-z0-9_-]{43}); Max-Age=604800; Path=\/; Expires=([^;]+); HttpOnly; SameSite=Lax$/;
const INVALID_INVITE = {
  error: { code: "invalid_invite", message: "Invalid or expired invite" },
};
const UNKNOWN_TOKEN = "A".repeat(43);

interface Invite {
  readonly id: string;
  readonly token: string;
}

function field(body: unknown, key: string): string {
  if (typeof body === "object" && body !== null && key in body) {
    const value: unknown = (body as Record<string, unknown>)[key];
    if (typeof value === "string") {
      return value;
    }
  }
  throw new Error(`The response has no string field ${key}`);
}

describe("POST /auth/accept-invite (e2e)", () => {
  let database: TestDatabase;
  // Lock holder and polling use their own pool: the test database pool is small.
  let control: Pool;
  let app: NestExpressApplication;
  let clock: FakeClock;
  let admin: SignedInUser;

  beforeAll(async () => {
    database = await createTestDatabase();
    control = new Pool({ connectionString: database.url, max: 4 });
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await control.end();
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    clock = new FakeClock(START);
    app = await createTestApp({ databaseUrl: database.url, clock });
    admin = await createSignedInUser(database, {
      now: clock.now(),
      role: "admin",
      name: "Mina Lee",
      email: "mina@example.test",
    });
    await setPlan(admin.workspaceId, "team");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function setPlan(workspaceId: string, plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $2 WHERE id = $1", [workspaceId, plan]);
  }

  async function rows(sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
    return (await database.pool.query<Record<string, unknown>>(sql, params)).rows;
  }

  async function inviteAs(
    user: SignedInUser,
    email: string,
    role: "admin" | "reviewer" | "analyst" = "reviewer",
    expectedStatus = 201,
  ): Promise<Invite> {
    const response = await testRequest(app)
      .post(INVITE)
      .set("Cookie", user.cookie)
      .send({ email, role })
      .expect(expectedStatus);
    return { id: field(response.body, "id"), token: field(response.body, "inviteToken") };
  }

  function invite(email = EMAIL, role: "admin" | "reviewer" | "analyst" = "reviewer") {
    return inviteAs(admin, email, role);
  }

  // A resend of an existing invite answers 200 with a new token.
  function resendInvite(email = EMAIL) {
    return inviteAs(admin, email, "reviewer", 200);
  }

  function accept(body: unknown, cookie?: string): request.Test {
    const call = testRequest(app)
      .post(ACCEPT)
      .send(body as object);
    return cookie === undefined ? call : call.set("Cookie", cookie);
  }

  function validBody(token: string, overrides: Record<string, unknown> = {}) {
    return { token, name: "Sam Poe", password: PASSWORD, ...overrides };
  }

  function setCookies(response: request.Response): string[] {
    const header: unknown = response.headers["set-cookie"];
    return Array.isArray(header) ? header.map(String) : [];
  }

  function sessionTokenFrom(response: request.Response): string {
    const token = COOKIE_PATTERN.exec(setCookies(response)[0] ?? "")?.[1];
    if (token === undefined) {
      throw new Error("no session cookie in the response");
    }
    return token;
  }

  function spyOnAllLogs() {
    return (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
  }

  async function memberRow(id: string): Promise<Record<string, unknown> | undefined> {
    return (await rows("SELECT * FROM members WHERE id = $1", [id]))[0];
  }

  async function countOf(table: "users" | "sessions" | "members"): Promise<number> {
    return Number((await rows(`SELECT count(*) AS count FROM ${table}`))[0]?.count);
  }

  describe("success", () => {
    it("answers 201 with exactly the Session and sets the cookie", async () => {
      const { id, token } = await invite();

      const response = await accept(validBody(token));

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        session: {
          userId: id,
          email: EMAIL,
          workspaceId: admin.workspaceId,
          name: "Sam Poe",
          workspaceName: "Test workspace",
          role: "reviewer",
        },
      });
      expect(response.headers["cache-control"]).toBe("no-store");
      const cookies = setCookies(response);
      expect(cookies).toHaveLength(1);
      const match = COOKIE_PATTERN.exec(cookies[0] ?? "");
      expect(match).not.toBeNull();
      expect(new Date(match?.[2] ?? "").getTime()).toBe(clock.now().getTime() + WEEK_MS);
      expect(cookies[0]).not.toContain("Secure");
      expect(cookies[0]).not.toContain("Domain");
    });

    it("stores the user with the member id, activates the member and creates one session", async () => {
      const { id, token } = await invite();
      clock.advance(60_000);

      const response = await accept(validBody(token)).expect(201);

      const user = (await rows("SELECT * FROM users WHERE id = $1", [id]))[0];
      expect(user).toMatchObject({
        id,
        workspace_id: admin.workspaceId,
        email: EMAIL,
        name: "Sam Poe",
        created_at: clock.now(),
      });
      expect(String(user?.password_hash)).toMatch(/^\$scrypt\$ln=10,r=8,p=1\$/);
      expect(String(user?.password_hash)).not.toContain(PASSWORD);
      expect(await memberRow(id)).toMatchObject({
        id,
        workspace_id: admin.workspaceId,
        email: EMAIL,
        role: "reviewer",
        status: "active",
        invite_token_hash: null,
        invite_expires_at: null,
        last_active_at: clock.now(),
        updated_at: clock.now(),
        created_at: new Date(START),
      });
      const sessionRows = await rows("SELECT * FROM sessions WHERE user_id = $1", [id]);
      expect(sessionRows).toHaveLength(1);
      expect(sessionRows[0]).toMatchObject({
        workspace_id: admin.workspaceId,
        token_hash: hashToken(sessionTokenFrom(response)),
        created_at: clock.now(),
        expires_at: new Date(clock.now().getTime() + WEEK_MS),
      });
    });

    it("gives a cookie that works on GET /me and shows the member active on GET /members", async () => {
      const { id, token } = await invite();
      const response = await accept(validBody(token)).expect(201);
      const cookie = `hs_session=${sessionTokenFrom(response)}`;

      const me = await testRequest(app).get(ME).set("Cookie", cookie);
      expect(me.status).toBe(200);
      expect(me.body).toEqual({
        userId: id,
        email: EMAIL,
        name: "Sam Poe",
        workspaces: [{ id: admin.workspaceId, name: "Test workspace", role: "reviewer" }],
      });

      const list = await testRequest(app).get(MEMBERS).set("Cookie", cookie);
      expect(list.status).toBe(200);
      const item = (list.body.items as unknown[]).find(
        (candidate) => field(candidate, "id") === id,
      );
      expect(item).toEqual({
        id,
        name: "Sam Poe",
        email: EMAIL,
        role: "reviewer",
        status: "active",
        lastActiveAt: START,
      });
    });

    it("lets the new user sign in with the password afterwards", async () => {
      const { token } = await invite();
      await accept(validBody(token)).expect(201);

      const response = await testRequest(app)
        .post(SIGN_IN)
        .send({ email: EMAIL, password: PASSWORD });

      expect(response.status).toBe(200);
      expect(response.body.session.role).toBe("reviewer");
      expect(response.body.session.name).toBe("Sam Poe");
    });

    it("trims the name and keeps the password exactly as sent", async () => {
      const { token } = await invite();
      const response = await accept(
        validBody(token, { name: "  Sam Poe  ", password: "  spaced out  " }),
      ).expect(201);
      expect(response.body.session.name).toBe("Sam Poe");

      await testRequest(app)
        .post(SIGN_IN)
        .send({ email: EMAIL, password: "spaced out" })
        .expect(401);
      await testRequest(app)
        .post(SIGN_IN)
        .send({ email: EMAIL, password: "  spaced out  " })
        .expect(200);
    });

    it.each(["admin", "reviewer", "analyst"] as const)(
      "keeps the invited role %s",
      async (role) => {
        const { token } = await invite(EMAIL, role);
        const response = await accept(validBody(token)).expect(201);
        expect(response.body.session.role).toBe(role);
      },
    );

    it.each([
      ["a name of 1 character", { name: "n" }],
      ["a name of 100 characters", { name: "n".repeat(100) }],
      ["a password of 8 characters", { password: "12345678" }],
      ["a password of 128 characters", { password: "p".repeat(128) }],
    ])("accepts %s", async (_label, overrides) => {
      const { token } = await invite();
      await accept(validBody(token, overrides)).expect(201);
    });

    it("does not check seats: a workspace over its seat limit still accepts", async () => {
      const { token } = await invite();
      await setPlan(admin.workspaceId, "free");

      await accept(validBody(token)).expect(201);

      expect(await countOf("members")).toBe(2);
    });
  });

  describe("an invite that cannot be used", () => {
    it("is single use: the second accept gets 400", async () => {
      const { token } = await invite();
      await accept(validBody(token)).expect(201);

      const response = await accept(validBody(token, { name: "Other" }));

      expect(response.status).toBe(400);
      expect(response.body).toEqual(INVALID_INVITE);
      expect(await countOf("users")).toBe(2);
    });

    it("stops working when a resend replaces the token, and the new token works", async () => {
      const first = await invite();
      const second = await resendInvite();
      expect(second.id).toBe(first.id);
      expect(second.token).not.toBe(first.token);

      const old = await accept(validBody(first.token));
      expect(old.status).toBe(400);
      expect(old.body).toEqual(INVALID_INVITE);
      await accept(validBody(second.token)).expect(201);
    });

    it("is refused exactly when it expires now, and works one millisecond before", async () => {
      const { id, token } = await invite();
      await database.pool.query("UPDATE members SET invite_expires_at = $2 WHERE id = $1", [
        id,
        clock.now(),
      ]);
      const expired = await accept(validBody(token));
      expect(expired.status).toBe(400);
      expect(expired.body).toEqual(INVALID_INVITE);
      expect((await memberRow(id))?.status).toBe("invited");

      await database.pool.query("UPDATE members SET invite_expires_at = $2 WHERE id = $1", [
        id,
        new Date(clock.now().getTime() + 1),
      ]);
      await accept(validBody(token)).expect(201);
    });

    it("is refused after 7 days on the clock", async () => {
      const { token } = await invite();
      clock.advance(WEEK_MS);

      const response = await accept(validBody(token));

      expect(response.status).toBe(400);
      expect(response.body).toEqual(INVALID_INVITE);
    });

    it("works until just before the 7 days are over", async () => {
      const { token } = await invite();
      clock.advance(WEEK_MS - 1);
      await accept(validBody(token)).expect(201);
    });

    it("is refused after the invited member was deleted", async () => {
      const { id, token } = await invite();
      await testRequest(app).delete(`${MEMBERS}/${id}`).set("Cookie", admin.cookie).expect(204);

      const response = await accept(validBody(token));

      expect(response.status).toBe(400);
      expect(response.body).toEqual(INVALID_INVITE);
      expect(await countOf("users")).toBe(1);
    });

    it("gives the same answer for an unknown token as for a used one", async () => {
      const response = await accept(validBody(UNKNOWN_TOKEN));
      expect(response.status).toBe(400);
      expect(response.body).toEqual(INVALID_INVITE);
    });

    it("answers 400 and not 500 for odd token strings", async () => {
      for (const token of ["not a token", "\u0000", "x".repeat(256)]) {
        const response = await accept(validBody(token));
        expect(response.status).toBe(400);
        expect(response.body).toEqual(INVALID_INVITE);
      }
    });

    it("does not match the stored hash used as a token", async () => {
      const { id, token } = await invite();
      const hash = String((await memberRow(id))?.invite_token_hash);
      expect(hash).toBe(hashToken(token));

      await accept(validBody(hash)).expect(400);
    });

    it("costs no password hash and opens no transaction for a token that cannot work", async () => {
      const hasher = app.get(PasswordHasher, { strict: false });
      const runner = app.get(TransactionRunner, { strict: false });
      const hash = vi.spyOn(hasher, "hash");
      const run = vi.spyOn(runner, "run");

      await accept(validBody(UNKNOWN_TOKEN)).expect(400);

      expect(hash).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    });
  });

  describe("validation", () => {
    const BAD_BODIES: [string, (token: string) => unknown, string][] = [
      ["an empty body", () => ({}), ""],
      ["an empty token", (token) => validBody(token, { token: "" }), "token"],
      [
        "a token over 256 characters",
        (token) => validBody(token, { token: "t".repeat(257) }),
        "token",
      ],
      ["a token that is not a string", (token) => validBody(token, { token: 5 }), "token"],
      ["a missing name", (token) => validBody(token, { name: undefined }), "name"],
      ["a blank name", (token) => validBody(token, { name: "   " }), "name"],
      [
        "a name over 100 characters",
        (token) => validBody(token, { name: "n".repeat(101) }),
        "name",
      ],
      ["a name with a NUL character", (token) => validBody(token, { name: "Sa\u0000m" }), "name"],
      ["a name that is not a string", (token) => validBody(token, { name: 5 }), "name"],
      ["a missing password", (token) => validBody(token, { password: undefined }), "password"],
      [
        "a password of 7 characters",
        (token) => validBody(token, { password: "1234567" }),
        "password",
      ],
      [
        "a password of 129 characters",
        (token) => validBody(token, { password: "p".repeat(129) }),
        "password",
      ],
      [
        "an unknown field email",
        (token) => validBody(token, { email: "other@example.test" }),
        "email",
      ],
      ["an unknown field role", (token) => validBody(token, { role: "admin" }), "role"],
    ];

    it.each(BAD_BODIES)("answers 422 and changes nothing for %s", async (_label, build, path) => {
      const { id, token } = await invite();

      const response = await accept(build(token));

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("validation_error");
      if (path !== "") {
        expect(JSON.stringify(response.body.error.details)).toContain(`"path":"${path}"`);
      }
      expect((await memberRow(id))?.status).toBe("invited");
      expect(await countOf("users")).toBe(1);
    });

    it("answers 422 before 400: a bad body with a bad token is a validation error", async () => {
      const response = await accept(validBody(UNKNOWN_TOKEN, { password: "short" }));
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("validation_error");
    });

    it("answers 400 bad_request for a malformed JSON body", async () => {
      const response = await testRequest(app)
        .post(ACCEPT)
        .set("Content-Type", "application/json")
        .send("{bad");
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("bad_request");
    });
  });

  describe("an email that already has an account", () => {
    it("answers 409, rolls back, and leaves the invite valid", async () => {
      const { id, token } = await invite();
      const hashBefore = (await memberRow(id))?.invite_token_hash;
      const other = await createSignedInUser(database, {
        now: clock.now(),
        role: "analyst",
        email: EMAIL,
        name: "Someone Else",
      });
      const usersBefore = await countOf("users");
      const sessionsBefore = await countOf("sessions");

      const response = await accept(validBody(token));

      expect(response.status).toBe(409);
      expect(response.body).toEqual({
        error: { code: "email_taken", message: "Email is already in use" },
      });
      expect(setCookies(response)).toHaveLength(0);
      expect(await memberRow(id)).toMatchObject({
        status: "invited",
        invite_token_hash: hashBefore,
        last_active_at: null,
      });
      expect(await countOf("users")).toBe(usersBefore);
      expect(await countOf("sessions")).toBe(sessionsBefore);

      // The token still works once the other account is gone.
      await removeMemberLikeTheService(database, other);
      await accept(validBody(token)).expect(201);
    });

    it("lets an email that is only an invited member of another workspace accept", async () => {
      const secondAdmin = await createSignedInUser(database, {
        now: clock.now(),
        role: "admin",
        email: "admin2@example.test",
      });
      await setPlan(secondAdmin.workspaceId, "team");
      const first = await invite();
      const second = await inviteAs(secondAdmin, EMAIL, "analyst");

      const response = await accept(validBody(first.token)).expect(201);

      expect(response.body.session.workspaceId).toBe(admin.workspaceId);
      const other = await accept(validBody(second.token));
      expect(other.status).toBe(409);
      expect((await memberRow(second.id))?.status).toBe("invited");
    });

    it("answers 409 when the same email signs up first through sign-up", async () => {
      const { token } = await invite();
      await testRequest(app)
        .post("/api/v1/auth/sign-up")
        .send({ name: "Sam Poe", email: EMAIL, password: PASSWORD })
        .expect(201);

      await accept(validBody(token)).expect(409);
    });
  });

  describe("a cookie that came with the request", () => {
    it("revokes the old session after a successful accept", async () => {
      const old = await createSignedInUser(database, {
        now: clock.now(),
        email: "old@example.test",
      });
      const { token } = await invite();

      const response = await accept(validBody(token), old.cookie).expect(201);

      const stale = await testRequest(app).get(ME).set("Cookie", old.cookie);
      expect(stale.status).toBe(401);
      const fresh = await testRequest(app)
        .get(ME)
        .set("Cookie", `hs_session=${sessionTokenFrom(response)}`);
      expect(fresh.status).toBe(200);
    });

    it("revokes nothing when the token is bad, the body is bad or the email is taken", async () => {
      const old = await createSignedInUser(database, {
        now: clock.now(),
        email: "old@example.test",
      });
      const { token } = await invite();
      await createSignedInUser(database, { now: clock.now(), role: "analyst", email: EMAIL });

      await accept(validBody(UNKNOWN_TOKEN), old.cookie).expect(400);
      await accept({}, old.cookie).expect(422);
      await accept(validBody(token), old.cookie).expect(409);

      await testRequest(app).get(ME).set("Cookie", old.cookie).expect(200);
    });

    it("still answers 201 when the revoke fails, and logs only the code", async () => {
      const old = await createSignedInUser(database, {
        now: clock.now(),
        email: "old@example.test",
      });
      const { token } = await invite();
      vi.spyOn(
        app.get(SessionRepository, { strict: false }),
        "deleteByTokenHash",
      ).mockRejectedValue(Object.assign(new Error("password=hunter2"), { code: "57P01" }));
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

      const response = await accept(validBody(token), old.cookie);

      expect(response.status).toBe(201);
      expect(setCookies(response)).toHaveLength(1);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain("57P01");
      expect(logged).not.toContain("hunter2");
    });
  });

  describe("the session sweep", () => {
    it("runs once after a successful accept", async () => {
      const { token } = await invite();
      const sweep = vi.spyOn(app.get(SessionService, { strict: false }), "sweepExpiredIfDue");

      await accept(validBody(token)).expect(201);

      await vi.waitFor(() => {
        expect(sweep).toHaveBeenCalledTimes(1);
      });
    });

    it("never runs after a failed accept", async () => {
      const { token } = await invite();
      await createSignedInUser(database, { now: clock.now(), role: "analyst", email: EMAIL });
      const sweep = vi.spyOn(app.get(SessionService, { strict: false }), "sweepExpiredIfDue");

      await accept(validBody(UNKNOWN_TOKEN)).expect(400);
      await accept({}).expect(422);
      await accept(validBody(token)).expect(409);
      await new Promise<void>((resolve) => setTimeout(resolve, 100));

      expect(sweep).not.toHaveBeenCalled();
    });
  });

  describe("transactions and secrets", () => {
    it("hashes the password before the transaction starts, not inside it", async () => {
      const { token } = await invite();
      const hasher = app.get(PasswordHasher, { strict: false });
      const runner = app.get(TransactionRunner, { strict: false });
      const events: string[] = [];
      const originalHash = hasher.hash.bind(hasher);
      const originalRun = runner.run.bind(runner);
      vi.spyOn(hasher, "hash").mockImplementation(async (password) => {
        events.push("hash:start");
        const hash = await originalHash(password);
        events.push("hash:end");
        return hash;
      });
      vi.spyOn(runner, "run").mockImplementation((work) => {
        events.push("run:start");
        return originalRun(work);
      });

      await accept(validBody(token)).expect(201);

      expect(events).toEqual(["hash:start", "hash:end", "run:start"]);
    });

    it("keeps the pool healthy after failures", async () => {
      const { token } = await invite();
      await accept(validBody(UNKNOWN_TOKEN)).expect(400);
      await createSignedInUser(database, { now: clock.now(), role: "analyst", email: EMAIL });
      await accept(validBody(token)).expect(409);
      expect(database.pool.waitingCount).toBe(0);
      const next = await invite("next@example.test");
      await accept(validBody(next.token)).expect(201);
    });

    it("never returns or logs the password, the hash, the session token or the invite token", async () => {
      const { id, token } = await invite();
      const logs = spyOnAllLogs();

      const response = await accept(validBody(token));
      const refused = await accept(validBody(token));

      expect(response.status).toBe(201);
      expect(refused.status).toBe(400);
      const sessionToken = sessionTokenFrom(response);
      const hash = String(
        (await rows("SELECT password_hash FROM users WHERE id = $1", [id]))[0]?.password_hash,
      );
      const secrets = [
        PASSWORD,
        hash,
        sessionToken,
        token,
        hashToken(token),
        hashToken(sessionToken),
      ];
      const sent = JSON.stringify([response.body, refused.body]);
      const logged = JSON.stringify(logs.map((spy) => spy.mock.calls));
      for (const secret of secrets) {
        expect(sent).not.toContain(secret);
        expect(logged).not.toContain(secret);
      }
    });
  });

  describe("the rate limit", () => {
    it("lets 10 requests through and answers the 11th with 429 before any other check", async () => {
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await accept(validBody(UNKNOWN_TOKEN)).expect(400);
      }

      const refused = await accept(validBody(UNKNOWN_TOKEN));
      expect(refused.status).toBe(429);
      expect(refused.body.error.code).toBe("rate_limited");
      expect(refused.headers["retry-after"]).toBeDefined();

      const invalidBody = await accept({});
      expect(invalidBody.status).toBe(429);
    });

    it("counts a request that fails validation", async () => {
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await accept({}).expect(422);
      }
      await accept({}).expect(429);
    });
  });

  describe("at the same moment", () => {
    async function waitForLockWaiters(expected: number): Promise<void> {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const result = await control.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (result.rows[0]?.waiting === expected) {
          return;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`Expected ${expected} requests to wait for a lock`);
    }

    // A test client holds the member row. The calls are sent one at a time and the
    // next is sent only when the previous one waits for a lock (seen in
    // pg_stat_activity), so the order in the queue is known. Then the holder lets go.
    async function runQueuedOnMember(
      memberId: string,
      calls: (() => request.Test)[],
    ): Promise<request.Response[]> {
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM members WHERE id = $1 FOR UPDATE", [memberId]);
        const pending: Promise<request.Response>[] = [];
        for (const [index, call] of calls.entries()) {
          pending.push(Promise.resolve(call()));
          await waitForLockWaiters(index + 1);
        }
        await blocker.query("ROLLBACK");
        return await Promise.all(pending);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    }

    function neverDeadlocksOrFails(responses: request.Response[]): void {
      for (const response of responses) {
        expect(response.status).toBeLessThan(500);
      }
    }

    it("lets exactly one of two accepts of one token win", async () => {
      const { id, token } = await invite();

      const responses = await runQueuedOnMember(id, [
        () => accept(validBody(token, { name: "First" })),
        () => accept(validBody(token, { name: "Second" })),
      ]);

      neverDeadlocksOrFails(responses);
      expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([
        201, 400,
      ]);
      const loser = responses.find((response) => response.status === 400);
      expect(loser?.body).toEqual(INVALID_INVITE);
      expect(await rows("SELECT id FROM users WHERE id = $1", [id])).toHaveLength(1);
      expect(await rows("SELECT id FROM sessions WHERE user_id = $1", [id])).toHaveLength(1);
      expect((await memberRow(id))?.status).toBe("active");
    });

    describe("an accept and a resend", () => {
      async function checkInvariant(
        id: string,
        acceptResponse: request.Response,
        resendResponse: request.Response,
      ): Promise<void> {
        const member = await memberRow(id);
        const userRows = await rows("SELECT id FROM users WHERE id = $1", [id]);
        const sessionRows = await rows("SELECT id FROM sessions WHERE user_id = $1", [id]);
        expect(resendResponse.status).toBe(200);
        if (acceptResponse.status === 201) {
          // The accept won: the member is active and the resend saw an active member.
          expect(member).toMatchObject({
            status: "active",
            invite_token_hash: null,
            invite_expires_at: null,
          });
          expect(userRows).toHaveLength(1);
          expect(sessionRows).toHaveLength(1);
          expect(resendResponse.body.status).toBe("active");
          expect(resendResponse.body.inviteToken).toBeUndefined();
        } else {
          // The resend won: the member is invited with exactly the new token.
          expect(acceptResponse.status).toBe(400);
          expect(acceptResponse.body).toEqual(INVALID_INVITE);
          expect(member).toMatchObject({
            status: "invited",
            invite_token_hash: hashToken(field(resendResponse.body, "inviteToken")),
          });
          expect(userRows).toHaveLength(0);
          expect(sessionRows).toHaveLength(0);
        }
      }

      function resend() {
        return testRequest(app)
          .post(INVITE)
          .set("Cookie", admin.cookie)
          .send({ email: EMAIL, role: "reviewer" });
      }

      it("leaves exactly one state when the accept queues first", async () => {
        const { id, token } = await invite();
        const responses = await runQueuedOnMember(id, [
          () => accept(validBody(token)),
          () => resend(),
        ]);
        neverDeadlocksOrFails(responses);
        const [acceptResponse, resendResponse] = responses;
        if (acceptResponse === undefined || resendResponse === undefined) {
          throw new Error("missing response");
        }
        await checkInvariant(id, acceptResponse, resendResponse);
      });

      it("leaves exactly one state when the resend queues first", async () => {
        const { id, token } = await invite();
        const responses = await runQueuedOnMember(id, [
          () => resend(),
          () => accept(validBody(token)),
        ]);
        neverDeadlocksOrFails(responses);
        const [resendResponse, acceptResponse] = responses;
        if (acceptResponse === undefined || resendResponse === undefined) {
          throw new Error("missing response");
        }
        await checkInvariant(id, acceptResponse, resendResponse);
      });
    });

    describe("an accept and a removal of the invited member", () => {
      function remove(id: string) {
        return testRequest(app).delete(`${MEMBERS}/${id}`).set("Cookie", admin.cookie);
      }

      async function expectNothingLeft(id: string): Promise<void> {
        expect(await memberRow(id)).toBeUndefined();
        expect(await rows("SELECT id FROM users WHERE id = $1", [id])).toHaveLength(0);
        expect(await rows("SELECT id FROM sessions WHERE user_id = $1", [id])).toHaveLength(0);
      }

      it("leaves no member, no user and no session when the accept queues first", async () => {
        const { id, token } = await invite();
        const responses = await runQueuedOnMember(id, [
          () => accept(validBody(token)),
          () => remove(id),
        ]);
        neverDeadlocksOrFails(responses);
        expect(responses.map((response) => response.status)).toEqual([201, 204]);
        await expectNothingLeft(id);
      });

      it("leaves no member, no user and no session when the removal queues first", async () => {
        const { id, token } = await invite();
        const responses = await runQueuedOnMember(id, [
          () => remove(id),
          () => accept(validBody(token)),
        ]);
        neverDeadlocksOrFails(responses);
        expect(responses.map((response) => response.status)).toEqual([204, 400]);
        expect(responses[1]?.body).toEqual(INVALID_INVITE);
        await expectNothingLeft(id);
      });
    });

    it(
      "is not held up by a lock on the workspace row of the kind an invite takes (KEY SHARE is compatible)",
      async () => {
        const { id, token } = await invite();
        const blocker = await control.connect();
        try {
          await blocker.query("BEGIN");
          await blocker.query("SELECT 1 FROM workspaces WHERE id = $1 FOR NO KEY UPDATE", [
            admin.workspaceId,
          ]);

          const response = await accept(validBody(token));

          expect(response.status).toBe(201);
          const waiting = await control.query<{ waiting: number }>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          expect(waiting.rows[0]?.waiting).toBe(0);
          expect((await memberRow(id))?.status).toBe("active");
        } finally {
          await blocker.query("ROLLBACK");
          blocker.release();
        }
      },
      DATABASE_TEST_TIMEOUT_MS,
    );
  });
});
