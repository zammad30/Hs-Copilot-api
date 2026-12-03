import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { TransactionRunner } from "../src/database/transaction-runner.js";
import { PasswordHasher } from "../src/modules/auth/password-hasher.service.js";
import { hashToken } from "../src/common/tokens/opaque-token.js";
import { SessionRepository } from "../src/modules/auth/session.repository.js";
import { SessionService } from "../src/modules/auth/session.service.js";
import { ReviewRulesService } from "../src/modules/review-rules/review-rules.service.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const SIGN_UP = "/api/v1/auth/sign-up";
const SIGN_IN = "/api/v1/auth/sign-in";
const ME = "/api/v1/me";
const START = "2026-03-01T12:00:00.000Z";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const LIMIT = 10;
const PASSWORD = "correct horse battery";
const COOKIE_PATTERN =
  /^hs_session=([A-Za-z0-9_-]{43}); Max-Age=604800; Path=\/; Expires=([^;]+); HttpOnly; SameSite=Lax$/;
const VALID = { name: "Mina Lee", email: "mina@example.test", password: PASSWORD };
const TABLES = ["workspaces", "members", "review_rules", "users", "sessions"] as const;

describe("POST /auth/sign-up (e2e)", () => {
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

  function signUp(body: unknown, cookie?: string): request.Test {
    const call = testRequest(app)
      .post(SIGN_UP)
      .send(body as object);
    return cookie === undefined ? call : call.set("Cookie", cookie);
  }

  function setCookies(response: request.Response): string[] {
    const header: unknown = response.headers["set-cookie"];
    return Array.isArray(header) ? header.map(String) : [];
  }

  function tokenFrom(response: request.Response): string {
    const token = COOKIE_PATTERN.exec(setCookies(response)[0] ?? "")?.[1];
    if (token === undefined) {
      throw new Error("no session cookie in the response");
    }
    return token;
  }

  async function count(table: (typeof TABLES)[number]): Promise<number> {
    const result = await database.pool.query<{ count: string }>(
      `SELECT count(*) AS count FROM ${table}`,
    );
    return Number(result.rows[0]?.count);
  }

  async function expectNothingStored(): Promise<void> {
    for (const table of TABLES) {
      expect(await count(table)).toBe(0);
    }
  }

  async function rows(sql: string): Promise<Record<string, unknown>[]> {
    return (await database.pool.query<Record<string, unknown>>(sql)).rows;
  }

  function spyOnAllLogs() {
    return (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
  }

  describe("success", () => {
    it("answers 201 with exactly the Session and sets the cookie", async () => {
      const response = await signUp(VALID);

      expect(response.status).toBe(201);
      const worksp = await rows("SELECT id FROM workspaces");
      const userRows = await rows("SELECT id FROM users");
      expect(response.body).toEqual({
        session: {
          userId: userRows[0]?.id,
          email: "mina@example.test",
          workspaceId: worksp[0]?.id,
          name: "Mina Lee",
          workspaceName: "Mina Lee's workspace",
          role: "admin",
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

    it("stores the workspace, the admin member, the default rules, the user and the session", async () => {
      const response = await signUp(VALID);
      const workspaceId = response.body.session.workspaceId;
      const userId = response.body.session.userId;

      expect(await rows("SELECT * FROM workspaces")).toEqual([
        {
          id: workspaceId,
          name: "Mina Lee's workspace",
          default_jurisdiction: "US_HTS",
          plan: "free",
          created_at: clock.now(),
          updated_at: clock.now(),
        },
      ]);
      expect(await rows("SELECT * FROM members")).toEqual([
        {
          id: userId,
          workspace_id: workspaceId,
          email: "mina@example.test",
          role: "admin",
          status: "active",
          invite_token_hash: null,
          invite_expires_at: null,
          last_active_at: clock.now(),
          created_at: clock.now(),
          updated_at: clock.now(),
        },
      ]);
      expect(await rows("SELECT * FROM review_rules")).toEqual([
        {
          workspace_id: workspaceId,
          highlight_above: 90,
          require_review_below: 80,
          require_clarifying_question: true,
          require_override_reason: true,
          second_approver_chapters: [],
          created_at: clock.now(),
          updated_at: clock.now(),
        },
      ]);
      const user = (await rows("SELECT * FROM users"))[0];
      expect(user).toMatchObject({
        id: userId,
        workspace_id: workspaceId,
        email: "mina@example.test",
        name: "Mina Lee",
      });
      expect(String(user?.password_hash)).toMatch(/^\$scrypt\$ln=10,r=8,p=1\$/);
      expect(String(user?.password_hash)).not.toContain(PASSWORD);
      const sessionRows = await rows("SELECT * FROM sessions");
      expect(sessionRows).toHaveLength(1);
      expect(sessionRows[0]).toMatchObject({
        user_id: userId,
        workspace_id: workspaceId,
        token_hash: hashToken(tokenFrom(response)),
        created_at: clock.now(),
        last_used_at: clock.now(),
        expires_at: new Date(clock.now().getTime() + WEEK_MS),
      });
      expect(JSON.stringify(sessionRows)).not.toContain(tokenFrom(response));
    });

    it("gives a cookie that works on GET /me right away", async () => {
      const response = await signUp(VALID);
      const me = await testRequest(app)
        .get(ME)
        .set("Cookie", `hs_session=${tokenFrom(response)}`);
      expect(me.status).toBe(200);
      expect(me.body).toEqual({
        userId: response.body.session.userId,
        email: "mina@example.test",
        name: "Mina Lee",
        workspaces: [
          {
            id: response.body.session.workspaceId,
            name: "Mina Lee's workspace",
            role: "admin",
          },
        ],
      });
    });

    it("lets the new user sign in with the same password", async () => {
      await signUp(VALID).expect(201);
      const response = await testRequest(app)
        .post(SIGN_IN)
        .send({ email: "mina@example.test", password: PASSWORD });
      expect(response.status).toBe(200);
      expect(response.body.session.role).toBe("admin");
    });

    it("trims the name and lowercases and trims the email", async () => {
      const response = await signUp({
        name: "  Mina Lee  ",
        email: "  Mina@Example.TEST ",
        password: PASSWORD,
      }).expect(201);
      expect(response.body.session.name).toBe("Mina Lee");
      expect(response.body.session.email).toBe("mina@example.test");
      expect((await rows("SELECT email FROM users"))[0]?.email).toBe("mina@example.test");
    });

    it("cuts the workspace name to 80 characters", async () => {
      const name = "n".repeat(100);
      const response = await signUp({ ...VALID, name }).expect(201);
      expect(response.body.session.workspaceName).toBe("n".repeat(80));
      expect(response.body.session.name).toBe(name);
    });

    it("keeps the password exactly as sent, spaces included", async () => {
      const password = "  spaced out  ";
      await signUp({ ...VALID, password }).expect(201);
      await testRequest(app)
        .post(SIGN_IN)
        .send({ email: VALID.email, password: password.trim() })
        .expect(401);
      await testRequest(app).post(SIGN_IN).send({ email: VALID.email, password }).expect(200);
    });

    it("sweeps expired sessions after the response, once a session exists", async () => {
      const sweep = vi.spyOn(app.get(SessionService, { strict: false }), "sweepExpiredIfDue");
      await signUp(VALID).expect(201);
      await vi.waitFor(() => {
        expect(sweep).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("validation", () => {
    const BAD_BODIES: [string, unknown, string][] = [
      ["an empty body", {}, ""],
      ["a missing name", { email: VALID.email, password: PASSWORD }, "name"],
      ["a missing email", { name: "Mina", password: PASSWORD }, "email"],
      ["a missing password", { name: "Mina", email: VALID.email }, "password"],
      ["a blank name", { ...VALID, name: "   " }, "name"],
      ["a name over 100 characters", { ...VALID, name: "n".repeat(101) }, "name"],
      ["a name with a NUL character", { ...VALID, name: "Mi\u0000na" }, "name"],
      ["a bad email", { ...VALID, email: "not-an-email" }, "email"],
      ["a NUL character in the email", { ...VALID, email: "mi\u0000na@example.test" }, "email"],
      [
        "a NUL character at the end of the email",
        { ...VALID, email: "mina@example.test\u0000" },
        "email",
      ],
      ["an email over 254 characters", { ...VALID, email: `${"a".repeat(250)}@x.test` }, "email"],
      ["a password of 7 characters", { ...VALID, password: "1234567" }, "password"],
      ["a password of 129 characters", { ...VALID, password: "p".repeat(129) }, "password"],
      ["a name that is not a string", { ...VALID, name: 5 }, "name"],
    ];

    it.each(BAD_BODIES)("answers 422 and stores nothing for %s", async (_label, body, path) => {
      const response = await signUp(body);
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("validation_error");
      if (path !== "") {
        expect(JSON.stringify(response.body.error.details)).toContain(`"path":"${path}"`);
      }
      expect(setCookies(response)).toHaveLength(0);
      await expectNothingStored();
    });

    it("accepts a password of exactly 8 and exactly 128 characters", async () => {
      await signUp({ ...VALID, password: "12345678" }).expect(201);
      await signUp({ ...VALID, email: "b@example.test", password: "p".repeat(128) }).expect(201);
    });

    it("rejects an unknown field", async () => {
      const response = await signUp({ ...VALID, role: "admin" });
      expect(response.status).toBe(422);
      expect(response.body.error.details).toEqual({
        issues: [{ path: "role", message: "Unknown field" }],
      });
    });

    it("refuses a NUL in the name with 422 and never reaches the database", async () => {
      const response = await signUp({ ...VALID, name: "Mi\u0000na" });
      expect(response.status).toBe(422);
      expect(response.body.error.details).toEqual({
        issues: [{ path: "name", message: "Invalid character" }],
      });
      await expectNothingStored();
    });

    it("does not echo the password in the error", async () => {
      const response = await signUp({ ...VALID, password: "short" });
      expect(JSON.stringify(response.body)).not.toContain("short");
    });
  });

  describe("request rules", () => {
    it("answers 403 without an Origin header and creates nothing", async () => {
      const response = await request(app.getHttpServer()).post(SIGN_UP).send(VALID);
      expect(response.status).toBe(403);
      await expectNothingStored();
    });

    it("answers 400 on a body that is not JSON content", async () => {
      const response = await testRequest(app)
        .post(SIGN_UP)
        .set("Content-Type", "text/plain")
        .send("name=Mina");
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("bad_request");
    });

    it("is public: it needs no session", async () => {
      await signUp(VALID).expect(201);
    });

    it("answers 429 on the 11th attempt, counting rejected ones, before validation", async () => {
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await signUp({}).expect(422);
      }
      const response = await signUp({});
      expect(response.status).toBe(429);
      expect(response.body.error.code).toBe("rate_limited");
      expect(response.headers["retry-after"]).toBe("900");
    });
  });

  describe("an email that is already taken", () => {
    it("answers 409 email_taken, sets no cookie and creates nothing more", async () => {
      await signUp(VALID).expect(201);

      const response = await signUp({ ...VALID, name: "Someone Else", password: "another pass" });

      expect(response.status).toBe(409);
      expect(response.body).toEqual({
        error: { code: "email_taken", message: "Email is already in use" },
      });
      expect(setCookies(response)).toHaveLength(0);
      for (const table of TABLES) {
        expect(await count(table)).toBe(1);
      }
    });

    it("treats a different spelling of the same address as taken", async () => {
      await signUp(VALID).expect(201);
      await signUp({ ...VALID, email: " MINA@example.TEST" }).expect(409);
    });

    it("lets exactly one of two parallel sign-ups with one email win", async () => {
      const results = await Promise.all([signUp(VALID), signUp(VALID)]);
      expect(results.map((response) => response.status).sort((a, b) => a - b)).toEqual([201, 409]);
      for (const table of TABLES) {
        expect(await count(table)).toBe(1);
      }
    });

    it("allows sign-up when the email is only an invited member of another workspace", async () => {
      const other = await createSignedInUser(database, { now: clock.now() });
      await database.pool.query(
        `INSERT INTO members (id, workspace_id, email, role, status, invite_token_hash, invite_expires_at)
         VALUES (gen_random_uuid(), $1, $2, 'analyst', 'invited', $3, $4)`,
        [other.workspaceId, VALID.email, "a".repeat(64), new Date(clock.now().getTime() + WEEK_MS)],
      );

      await signUp(VALID).expect(201);

      expect(await count("workspaces")).toBe(2);
      const invited = await rows("SELECT status FROM members WHERE status = 'invited'");
      expect(invited).toHaveLength(1);
    });

    it("answers 409 when the email is an active user of another workspace", async () => {
      await createSignedInUser(database, { now: clock.now(), email: VALID.email });
      await signUp(VALID).expect(409);
      expect(await count("workspaces")).toBe(1);
    });
  });

  describe("one transaction", () => {
    it("rolls everything back when a later step fails, and answers a plain 500", async () => {
      vi.spyOn(app.get(ReviewRulesService, { strict: false }), "createDefaults").mockRejectedValue(
        new Error("password=hunter2 host=db.internal"),
      );
      const logs = spyOnAllLogs();

      const response = await signUp(VALID);

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        error: { code: "internal_error", message: "Something went wrong" },
      });
      expect(setCookies(response)).toHaveLength(0);
      await expectNothingStored();
      expect(JSON.stringify(response.body)).not.toContain("hunter2");
      expect(JSON.stringify(logs.map((spy) => spy.mock.calls))).not.toContain(PASSWORD);
    });

    it("rolls back when the session insert fails", async () => {
      vi.spyOn(app.get(SessionRepository, { strict: false }), "createSession").mockRejectedValue(
        new Error("boom"),
      );
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      await signUp(VALID).expect(500);

      await expectNothingStored();
    });

    it("hashes the password before the transaction starts, not inside it", async () => {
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

      await signUp(VALID).expect(201);

      expect(events).toEqual(["hash:start", "hash:end", "run:start"]);
    });

    it("keeps the pool healthy after a failed sign-up", async () => {
      await signUp(VALID).expect(201);
      await signUp(VALID).expect(409);
      expect(database.pool.waitingCount).toBe(0);
      await signUp({ ...VALID, email: "next@example.test" }).expect(201);
    });
  });

  describe("a cookie that came with the request", () => {
    async function sessionCount(): Promise<number> {
      return count("sessions");
    }

    it("revokes the old session after a successful sign-up", async () => {
      const old = await createSignedInUser(database, { now: clock.now() });
      expect(await sessionCount()).toBe(1);

      const response = await signUp(VALID, old.cookie).expect(201);

      const remaining = await rows("SELECT token_hash FROM sessions");
      expect(remaining).toEqual([{ token_hash: hashToken(tokenFrom(response)) }]);
      const stale = await testRequest(app).get(ME).set("Cookie", old.cookie);
      expect(stale.status).toBe(401);
    });

    it("revokes nothing when the sign-up fails", async () => {
      const old = await createSignedInUser(database, { now: clock.now(), email: VALID.email });

      await signUp(VALID, old.cookie).expect(409);
      await signUp({}, old.cookie).expect(422);

      expect(await sessionCount()).toBe(1);
      await testRequest(app).get(ME).set("Cookie", old.cookie).expect(200);
    });

    it("ignores a cookie that matches no session", async () => {
      const unknown = `hs_session=${"A".repeat(43)}`;
      await signUp(VALID, unknown).expect(201);
      expect(await sessionCount()).toBe(1);
    });

    it("still answers 201 when the revoke fails, and logs only the code", async () => {
      const old = await createSignedInUser(database, { now: clock.now() });
      vi.spyOn(
        app.get(SessionRepository, { strict: false }),
        "deleteByTokenHash",
      ).mockRejectedValue(Object.assign(new Error("password=hunter2"), { code: "57P01" }));
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

      const response = await signUp(VALID, old.cookie);

      expect(response.status).toBe(201);
      expect(setCookies(response)).toHaveLength(1);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain("57P01");
      expect(logged).not.toContain("hunter2");
    });
  });

  describe("secrets", () => {
    it("never returns or logs the password, the hash or the token", async () => {
      const logs = spyOnAllLogs();

      const response = await signUp(VALID);

      const token = tokenFrom(response);
      const hash = String((await rows("SELECT password_hash FROM users"))[0]?.password_hash);
      expect(JSON.stringify(response.body)).not.toContain(PASSWORD);
      expect(JSON.stringify(response.body)).not.toContain(hash);
      expect(JSON.stringify(response.body)).not.toContain(token);
      const logged = JSON.stringify(logs.map((spy) => spy.mock.calls));
      for (const secret of [PASSWORD, hash, token]) {
        expect(logged).not.toContain(secret);
      }
    });
  });
});
