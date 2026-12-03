import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { PasswordHasher } from "../src/modules/auth/password-hasher.service.js";
import { hashToken } from "../src/common/tokens/opaque-token.js";
import { SessionRepository } from "../src/modules/auth/session.repository.js";
import { createTestApp } from "./support/create-test-app.js";
import type { TestAppOptions } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import {
  createSignedInUser,
  createUserWithoutSession,
  removeMemberLikeTheService,
} from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const SIGN_IN = "/api/v1/auth/sign-in";
const ME = "/api/v1/me";
const START = "2026-03-01T12:00:00.000Z";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const LIMIT = 10;
const PASSWORD = "correct horse battery";
const INVALID_CREDENTIALS = {
  error: { code: "invalid_credentials", message: "Invalid email or password" },
};
const COOKIE_PATTERN =
  /^hs_session=([A-Za-z0-9_-]{43}); Max-Age=604800; Path=\/; Expires=([^;]+); HttpOnly; SameSite=Lax$/;

describe("POST /auth/sign-in (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;
  let clock: FakeClock;

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  async function start(options: TestAppOptions = {}): Promise<void> {
    clock = new FakeClock(START);
    app = await createTestApp({ databaseUrl: database.url, clock, ...options });
  }

  beforeEach(async () => {
    await database.reset();
    await start();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function restart(options: TestAppOptions): Promise<void> {
    await app.close();
    await start(options);
  }

  function signIn(body: unknown, cookie?: string): request.Test {
    const call = testRequest(app)
      .post(SIGN_IN)
      .send(body as object);
    return cookie === undefined ? call : call.set("Cookie", cookie);
  }

  function setCookies(response: request.Response): string[] {
    const header: unknown = response.headers["set-cookie"];
    return Array.isArray(header) ? header.map(String) : [];
  }

  function tokenFrom(response: request.Response): string {
    const match = COOKIE_PATTERN.exec(setCookies(response)[0] ?? "");
    const token = match?.[1];
    if (token === undefined) {
      throw new Error("no session cookie in the response");
    }
    return token;
  }

  async function sessionRows() {
    const result = await database.pool.query<{
      id: string;
      user_id: string;
      workspace_id: string;
      token_hash: string;
      created_at: Date;
      last_used_at: Date;
      expires_at: Date;
    }>("SELECT * FROM sessions ORDER BY created_at, id");
    return result.rows;
  }

  async function storedPasswordHash(userId: string): Promise<string> {
    const result = await database.pool.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id = $1",
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("user row is missing");
    }
    return row.password_hash;
  }

  function spyOnAllLogs() {
    return (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
      vi.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
  }

  function loggedText(spies: ReturnType<typeof spyOnAllLogs>): string {
    return JSON.stringify(spies.map((spy) => spy.mock.calls));
  }

  describe("success", () => {
    it("answers 200 with the Session, sets the cookie and stores only the hash", async () => {
      const user = await createUserWithoutSession(database, {
        now: clock.now(),
        role: "reviewer",
        name: "Mina",
        workspaceName: "Acme",
        email: "mina@example.test",
        password: PASSWORD,
      });

      const response = await signIn({ email: "mina@example.test", password: PASSWORD });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        session: {
          userId: user.userId,
          email: "mina@example.test",
          workspaceId: user.workspaceId,
          name: "Mina",
          workspaceName: "Acme",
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

      const token = tokenFrom(response);
      const rows = await sessionRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.token_hash).toBe(hashToken(token));
      expect(JSON.stringify(rows)).not.toContain(token);
      expect(rows[0]?.user_id).toBe(user.userId);
      expect(rows[0]?.workspace_id).toBe(user.workspaceId);
      expect(rows[0]?.created_at).toEqual(clock.now());
      expect(rows[0]?.last_used_at).toEqual(clock.now());
      expect(rows[0]?.expires_at).toEqual(new Date(clock.now().getTime() + WEEK_MS));
    });

    it("gives a cookie that works on a signed-in route", async () => {
      await createUserWithoutSession(database, {
        now: clock.now(),
        name: "Mina",
        password: PASSWORD,
        email: "m@example.test",
      });
      const response = await signIn({ email: "m@example.test", password: PASSWORD });
      const me = await testRequest(app)
        .get(ME)
        .set("Cookie", `hs_session=${tokenFrom(response)}`);
      expect(me.status).toBe(200);
      expect(me.body.name).toBe("Mina");
    });

    it("issues a new token and a new row on every sign-in", async () => {
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      const first = tokenFrom(await signIn({ email: "m@example.test", password: PASSWORD }));
      const second = tokenFrom(await signIn({ email: "m@example.test", password: PASSWORD }));
      expect(first).not.toBe(second);
      expect(await sessionRows()).toHaveLength(2);
    });

    it("finds each user in their own workspace", async () => {
      const one = await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "one@example.test",
        workspaceName: "One",
      });
      const two = await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "two@example.test",
        workspaceName: "Two",
      });
      const first = await signIn({ email: "one@example.test", password: PASSWORD });
      const second = await signIn({ email: "two@example.test", password: PASSWORD });
      expect(first.body.session).toMatchObject({
        workspaceId: one.workspaceId,
        workspaceName: "One",
      });
      expect(second.body.session).toMatchObject({
        workspaceId: two.workspaceId,
        workspaceName: "Two",
      });
    });

    it("works without a session and with a bad cookie, and still answers 400 for a wrong content type", async () => {
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      expect(
        (await signIn({ email: "m@example.test", password: PASSWORD }, "hs_session=garbage"))
          .status,
      ).toBe(200);
      const wrongType = await testRequest(app)
        .post(SIGN_IN)
        .set("Content-Type", "text/plain")
        .send("email=a");
      expect(wrongType.status).toBe(400);
    });
  });

  describe("input", () => {
    it("trims and lowercases the email", async () => {
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "mina@example.test",
      });
      const response = await signIn({ email: "  MINA@Example.TEST \t", password: PASSWORD });
      expect(response.status).toBe(200);
      expect(response.body.session.email).toBe("mina@example.test");
    });

    it("accepts a password of 128 characters and refuses 129 with 422", async () => {
      const long = "p".repeat(128);
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: long,
        email: "m@example.test",
      });
      expect((await signIn({ email: "m@example.test", password: long })).status).toBe(200);

      const tooLong = await signIn({ email: "m@example.test", password: "p".repeat(129) });
      expect(tooLong.status).toBe(422);
      expect(tooLong.body.error.code).toBe("validation_error");
      expect(tooLong.body.error.details.issues[0].path).toBe("password");
    });

    it("refuses an empty password, a missing field, a bad email and non-strings with 422", async () => {
      for (const body of [
        { email: "m@example.test", password: "" },
        { email: "m@example.test" },
        { password: PASSWORD },
        { email: "not-an-email", password: PASSWORD },
        { email: `${"a".repeat(250)}@example.test`, password: PASSWORD },
        { email: 5, password: PASSWORD },
        { email: "m@example.test", password: 5 },
        { email: "m@example.test", password: null },
        {},
      ]) {
        const response = await signIn(body);
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("validation_error");
      }
    });

    it("refuses a NUL character in the email with 422, never a 500", async () => {
      for (const email of ["m\u0000m@example.test", "m@example.test\u0000"]) {
        const response = await signIn({ email, password: PASSWORD });
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("validation_error");
      }
    });

    it("refuses an unknown field with 422", async () => {
      const response = await signIn({
        email: "m@example.test",
        password: PASSWORD,
        remember: true,
      });
      expect(response.status).toBe(422);
      expect(response.body.error.details.issues).toEqual([
        { path: "remember", message: "Unknown field" },
      ]);
    });

    it("does not trim the password", async () => {
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: " spaced ",
        email: "m@example.test",
      });
      expect((await signIn({ email: "m@example.test", password: " spaced " })).status).toBe(200);
      expect((await signIn({ email: "m@example.test", password: "spaced" })).status).toBe(401);
    });

    it("signs in with a password that is NFKC equivalent to the stored one", async () => {
      const fullWidth = "ｐａｓｓｗｏｒｄ１２３４";
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: fullWidth,
        email: "a@example.test",
      });
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: "password1234",
        email: "b@example.test",
      });
      expect((await signIn({ email: "a@example.test", password: "password1234" })).status).toBe(
        200,
      );
      expect((await signIn({ email: "b@example.test", password: fullWidth })).status).toBe(200);
    });

    it("answers 403 without the allowed Origin", async () => {
      const response = await request(app.getHttpServer())
        .post(SIGN_IN)
        .send({ email: "m@example.test", password: PASSWORD });
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: { code: "forbidden", message: "Forbidden" } });
    });
  });

  describe("failures", () => {
    it("gives a wrong password and an unknown email the same status, body and headers", async () => {
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      const wrongPassword = await signIn({ email: "m@example.test", password: "wrong password" });
      const unknownEmail = await signIn({
        email: "nobody@example.test",
        password: "wrong password",
      });

      expect(wrongPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);
      expect(wrongPassword.body).toEqual(INVALID_CREDENTIALS);
      expect(unknownEmail.body).toEqual(INVALID_CREDENTIALS);
      expect(unknownEmail.text).toBe(wrongPassword.text);
      const ignored = new Set(["x-request-id", "date", "etag"]);
      const comparable = (headers: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(headers).filter(([name]) => !ignored.has(name)));
      expect(comparable(unknownEmail.headers)).toEqual(comparable(wrongPassword.headers));
      expect(setCookies(wrongPassword)).toEqual([]);
      expect(setCookies(unknownEmail)).toEqual([]);
      expect(await sessionRows()).toEqual([]);
    });

    it("runs exactly one of verify and verifyAgainstDummy per attempt", async () => {
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      const hasher = app.get(PasswordHasher, { strict: false });
      const verify = vi.spyOn(hasher, "verify");
      const dummy = vi.spyOn(hasher, "verifyAgainstDummy");

      await signIn({ email: "m@example.test", password: "wrong password" });
      expect([verify.mock.calls.length, dummy.mock.calls.length]).toEqual([1, 0]);

      await signIn({ email: "nobody@example.test", password: "wrong password" });
      expect([verify.mock.calls.length, dummy.mock.calls.length]).toEqual([1, 1]);

      await signIn({ email: "m@example.test", password: PASSWORD });
      expect([verify.mock.calls.length, dummy.mock.calls.length]).toEqual([2, 1]);
    });

    it("does not sign in a removed member", async () => {
      const admin = await createSignedInUser(database, { now: clock.now() });
      const member = await createUserWithoutSession(database, {
        now: clock.now(),
        workspaceId: admin.workspaceId,
        role: "reviewer",
        password: PASSWORD,
        email: "gone@example.test",
      });
      expect((await signIn({ email: "gone@example.test", password: PASSWORD })).status).toBe(200);
      await removeMemberLikeTheService(database, member);
      const response = await signIn({ email: "gone@example.test", password: PASSWORD });
      expect(response.status).toBe(401);
      expect(response.body).toEqual(INVALID_CREDENTIALS);
    });
  });

  describe("rehash", () => {
    it("upgrades a hash made with an older cost, once", async () => {
      await restart({ passwordHashLogN: 11 });
      const user = await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        passwordLogN: 10,
        email: "m@example.test",
      });
      const before = await storedPasswordHash(user.userId);
      expect(before).toMatch(/^\$scrypt\$ln=10,/);

      expect((await signIn({ email: "m@example.test", password: "wrong password" })).status).toBe(
        401,
      );
      expect(await storedPasswordHash(user.userId)).toBe(before);

      expect((await signIn({ email: "m@example.test", password: PASSWORD })).status).toBe(200);
      const after = await storedPasswordHash(user.userId);
      expect(after).toMatch(/^\$scrypt\$ln=11,/);
      expect(after).not.toBe(before);

      expect((await signIn({ email: "m@example.test", password: PASSWORD })).status).toBe(200);
      expect(await storedPasswordHash(user.userId)).toBe(after);
    });

    it("leaves a hash with the current cost alone", async () => {
      const user = await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      const before = await storedPasswordHash(user.userId);
      await signIn({ email: "m@example.test", password: PASSWORD }).expect(200);
      expect(await storedPasswordHash(user.userId)).toBe(before);
    });

    it("still answers 200 when the rehash fails, and logs only the code", async () => {
      await restart({ passwordHashLogN: 11 });
      const user = await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        passwordLogN: 10,
        email: "m@example.test",
      });
      const before = await storedPasswordHash(user.userId);
      const secretText = "connect to db.internal.example failed";
      const repository = app.get(SessionRepository, { strict: false });
      vi.spyOn(repository, "updatePasswordHash").mockRejectedValue(
        Object.assign(new Error(secretText), { code: "57P01" }),
      );
      const logs = spyOnAllLogs();

      const response = await signIn({ email: "m@example.test", password: PASSWORD });

      expect(response.status).toBe(200);
      expect(await storedPasswordHash(user.userId)).toBe(before);
      expect(loggedText(logs)).toContain("57P01");
      expect(loggedText(logs)).not.toContain(secretText);
      expect(loggedText(logs)).not.toContain(PASSWORD);
    });

    it("does not overwrite a password that changed while the new hash was made", async () => {
      await restart({ passwordHashLogN: 11 });
      const user = await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        passwordLogN: 10,
        email: "m@example.test",
      });
      const hasher = app.get(PasswordHasher, { strict: false });
      const original = hasher.hash.bind(hasher);
      const changedMeanwhile = "$scrypt$ln=10,r=8,p=1$changed$meanwhile";
      vi.spyOn(hasher, "hash").mockImplementation(async (password) => {
        await database.pool.query("UPDATE users SET password_hash = $1 WHERE id = $2", [
          changedMeanwhile,
          user.userId,
        ]);
        return original(password);
      });

      expect((await signIn({ email: "m@example.test", password: PASSWORD })).status).toBe(200);
      expect(await storedPasswordHash(user.userId)).toBe(changedMeanwhile);
    });
  });

  describe("rate limit", () => {
    it("answers 429 on the 11th attempt with Retry-After, whether attempts succeed or fail", async () => {
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      for (let attempt = 1; attempt <= LIMIT / 2; attempt += 1) {
        await signIn({ email: "m@example.test", password: PASSWORD }).expect(200);
        await signIn({ email: "m@example.test", password: "wrong password" }).expect(401);
      }
      const response = await signIn({ email: "m@example.test", password: PASSWORD });
      expect(response.status).toBe(429);
      expect(response.headers["retry-after"]).toBe("900");
      expect(response.body).toEqual({
        error: {
          code: "rate_limited",
          message: "Too many requests",
          details: { retryAfterSeconds: 900 },
        },
      });
      expect(setCookies(response)).toEqual([]);
    });

    it("answers 429 before 401 and before 422", async () => {
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await signIn({ email: "nobody@example.test", password: "x" }).expect(401);
      }
      const unauthenticated = await signIn({ email: "nobody@example.test", password: "x" });
      expect(unauthenticated.status).toBe(429);
      const invalidBody = await signIn({ email: "not-an-email" });
      expect(invalidBody.status).toBe(429);
      expect(invalidBody.body.error.code).toBe("rate_limited");
    });

    it("counts a request that fails validation", async () => {
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await signIn({ email: "not-an-email" }).expect(422);
      }
      await signIn({ email: "nobody@example.test", password: "x" }).expect(429);
    });

    it("does not count a request that the Origin check refused", async () => {
      for (let attempt = 1; attempt <= LIMIT + 3; attempt += 1) {
        await request(app.getHttpServer()).post(SIGN_IN).send({}).expect(403);
      }
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await signIn({ email: "nobody@example.test", password: "x" }).expect(401);
      }
      await signIn({ email: "nobody@example.test", password: "x" }).expect(429);
    });
  });

  describe("a cookie that comes with the request", () => {
    it("deletes the old session and issues a new token", async () => {
      const old = await createSignedInUser(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      const response = await signIn({ email: "m@example.test", password: PASSWORD }, old.cookie);

      expect(response.status).toBe(200);
      const token = tokenFrom(response);
      expect(token).not.toBe(old.token);
      const rows = await sessionRows();
      expect(rows.map((row) => row.token_hash)).toEqual([hashToken(token)]);
      expect((await testRequest(app).get(ME).set("Cookie", old.cookie)).status).toBe(401);
    });

    it("deletes the session of another user's cookie too, and signs in the user of the credentials", async () => {
      const other = await createSignedInUser(database, { now: clock.now() });
      const user = await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      const response = await signIn({ email: "m@example.test", password: PASSWORD }, other.cookie);
      expect(response.body.session.userId).toBe(user.userId);
      const rows = await sessionRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.user_id).toBe(user.userId);
    });

    it("deletes nothing for a duplicate cookie, a bad cookie or an unknown token", async () => {
      const keep = await createSignedInUser(database, { now: clock.now() });
      await createUserWithoutSession(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      for (const cookie of [
        `${keep.cookie}; ${keep.cookie}`,
        "hs_session=short",
        `hs_session=${"A".repeat(43)}`,
      ]) {
        await signIn({ email: "m@example.test", password: PASSWORD }, cookie).expect(200);
      }
      const rows = await sessionRows();
      expect(rows.map((row) => row.token_hash)).toContain(hashToken(keep.token));
      expect(rows).toHaveLength(4);
    });

    it("does not delete a session when the credentials are wrong", async () => {
      const old = await createSignedInUser(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      await signIn({ email: "m@example.test", password: "wrong password" }, old.cookie).expect(401);
      expect((await testRequest(app).get(ME).set("Cookie", old.cookie)).status).toBe(200);
    });

    it("still answers 200 when the delete fails, and logs only the code", async () => {
      const old = await createSignedInUser(database, {
        now: clock.now(),
        password: PASSWORD,
        email: "m@example.test",
      });
      const secretText = "password authentication failed for user db_admin";
      const repository = app.get(SessionRepository, { strict: false });
      vi.spyOn(repository, "deleteByTokenHash").mockRejectedValue(
        Object.assign(new Error(secretText), { code: "28P01" }),
      );
      const logs = spyOnAllLogs();

      const response = await signIn({ email: "m@example.test", password: PASSWORD }, old.cookie);

      expect(response.status).toBe(200);
      expect(setCookies(response)).toHaveLength(1);
      expect(loggedText(logs)).toContain("28P01");
      expect(loggedText(logs)).not.toContain(secretText);
      expect(loggedText(logs)).not.toContain(old.token);
    });
  });

  describe("nothing secret leaves", () => {
    it("never shows a token, a hash or a password in a body, a header other than Set-Cookie, or a log", async () => {
      await restart({ passwordHashLogN: 11 });
      const user = await createSignedInUser(database, {
        now: clock.now(),
        password: PASSWORD,
        passwordLogN: 10,
        email: "m@example.test",
      });
      const oldHash = await storedPasswordHash(user.userId);
      const logs = spyOnAllLogs();

      const success = await signIn({ email: "m@example.test", password: PASSWORD }, user.cookie);
      const wrong = await signIn({ email: "m@example.test", password: "wrong password" });
      const unknown = await signIn({ email: "nobody@example.test", password: "wrong password" });
      const invalid = await signIn({ email: "m@example.test", password: "" });

      const newToken = tokenFrom(success);
      const newHash = await storedPasswordHash(user.userId);
      const secrets = [
        user.token,
        newToken,
        hashToken(user.token),
        hashToken(newToken),
        oldHash,
        newHash,
        PASSWORD,
        "wrong password",
      ];

      for (const response of [success, wrong, unknown, invalid]) {
        const headers = Object.fromEntries(
          Object.entries(response.headers).filter(([name]) => name !== "set-cookie"),
        );
        const visible = JSON.stringify([response.body, response.text, headers]);
        for (const secret of secrets) {
          expect(visible).not.toContain(secret);
        }
      }
      expect(setCookies(wrong)).toEqual([]);
      expect(setCookies(unknown)).toEqual([]);
      expect(setCookies(invalid)).toEqual([]);
      expect(JSON.stringify(success.body)).not.toContain("passwordHash");

      const logged = loggedText(logs);
      for (const secret of secrets) {
        expect(logged).not.toContain(secret);
      }
      expect(logged).not.toContain("m@example.test");
    });
  });
});
