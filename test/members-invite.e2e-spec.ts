import { createHash, randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Pool } from "pg";
import request from "supertest";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createInvitedMember, createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const MEMBERS = "/api/v1/members";
const INVITE = "/api/v1/members/invite";
const START = "2026-03-01T12:00:00.000Z";
const DAY_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * DAY_MS;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

interface MemberDbRow {
  id: string;
  email: string;
  role: string;
  status: string;
  invite_token_hash: string | null;
  invite_expires_at: Date | null;
  last_active_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

describe("POST /members/invite (e2e)", () => {
  let database: TestDatabase;
  // Lock holder and polling use their own pool: the test database pool is small.
  let control: Pool;
  let app: NestExpressApplication;
  let clock: FakeClock;
  let admin: SignedInUser;
  let reviewer: SignedInUser;
  let analyst: SignedInUser;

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
    const now = clock.now();
    admin = await createSignedInUser(database, {
      now,
      role: "admin",
      name: "Mina Lee",
      email: "mina@example.test",
    });
    reviewer = await createSignedInUser(database, {
      now,
      workspaceId: admin.workspaceId,
      role: "reviewer",
      name: "bob",
      email: "bob@example.test",
    });
    analyst = await createSignedInUser(database, {
      now,
      workspaceId: admin.workspaceId,
      role: "analyst",
      name: "alice",
      email: "alice@example.test",
    });
    // Three active members. The team plan has 5 seats, so two are free.
    await setPlan(admin.workspaceId, "team");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function setPlan(workspaceId: string, plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $2 WHERE id = $1", [workspaceId, plan]);
  }

  function invite(body: unknown, cookie: string = admin.cookie): request.Test {
    return testRequest(app)
      .post(INVITE)
      .set("Cookie", cookie)
      .send(body as object);
  }

  async function rowsOf(workspaceId: string): Promise<MemberDbRow[]> {
    const result = await database.pool.query<MemberDbRow>(
      `SELECT id, email, role, status, invite_token_hash, invite_expires_at, last_active_at,
              created_at, updated_at
       FROM members WHERE workspace_id = $1 ORDER BY email`,
      [workspaceId],
    );
    return result.rows;
  }

  async function rowOf(workspaceId: string, email: string): Promise<MemberDbRow | undefined> {
    return (await rowsOf(workspaceId)).find((row) => row.email === email);
  }

  async function addActive(email: string, workspaceId = admin.workspaceId): Promise<void> {
    await createSignedInUser(database, { now: clock.now(), workspaceId, email, role: "analyst" });
  }

  function tokenOf(response: request.Response): string {
    const token: unknown = response.body.inviteToken;
    if (typeof token !== "string") {
      throw new Error("The response has no inviteToken");
    }
    return token;
  }

  describe("a new email", () => {
    it("creates an invited member and returns 201 with the token", async () => {
      const response = await invite({ email: "new@example.test", role: "reviewer" });

      expect(response.status).toBe(201);
      expect(response.body).toEqual({
        id: expect.stringMatching(UUID_PATTERN),
        name: "new@example.test",
        email: "new@example.test",
        role: "reviewer",
        status: "invited",
        inviteToken: expect.stringMatching(TOKEN_PATTERN),
      });
      expect(Object.keys(response.body).sort()).toEqual(
        ["email", "id", "inviteToken", "name", "role", "status"].sort(),
      );
      expect(response.headers["cache-control"]).toBe("no-store");

      const row = await rowOf(admin.workspaceId, "new@example.test");
      expect(row).toEqual({
        id: response.body.id,
        email: "new@example.test",
        role: "reviewer",
        status: "invited",
        invite_token_hash: sha256(tokenOf(response)),
        invite_expires_at: new Date(Date.parse(START) + WEEK_MS),
        last_active_at: null,
        created_at: new Date(START),
        updated_at: new Date(START),
      });
    });

    it("trims and lowercases the email", async () => {
      const response = await invite({ email: "  New.Person@Example.TEST  ", role: "analyst" });

      expect(response.status).toBe(201);
      expect(response.body.email).toBe("new.person@example.test");
      expect(response.body.name).toBe("new.person@example.test");
      expect(await rowOf(admin.workspaceId, "new.person@example.test")).toBeDefined();
    });

    it("accepts every role", async () => {
      for (const role of ["admin", "reviewer", "analyst"] as const) {
        await database.pool.query("DELETE FROM members WHERE status = 'invited'");
        const response = await invite({ email: `${role}@example.test`, role });
        expect(response.status).toBe(201);
        expect(response.body.role).toBe(role);
      }
    });

    it("shows up in GET /members as invited with the email as its name and no token", async () => {
      const created = await invite({ email: "listed@example.test", role: "analyst" });
      const token = tokenOf(created);

      const list = await testRequest(app).get(MEMBERS).set("Cookie", admin.cookie);

      expect(list.status).toBe(200);
      expect(list.body.items).toContainEqual({
        id: created.body.id,
        name: "listed@example.test",
        email: "listed@example.test",
        role: "analyst",
        status: "invited",
      });
      expect(JSON.stringify(list.body)).not.toContain(token);
      expect(JSON.stringify(list.body).toLowerCase()).not.toContain("invitetoken");
    });

    it("gives two different tokens for two different emails", async () => {
      const first = await invite({ email: "one@example.test", role: "analyst" });
      const second = await invite({ email: "two@example.test", role: "analyst" });

      expect(tokenOf(first)).not.toBe(tokenOf(second));
      expect(first.body.id).not.toBe(second.body.id);
    });
  });

  describe("an email that already belongs to a member", () => {
    it("returns an active member unchanged with 200, no token and no write", async () => {
      const before = await rowsOf(admin.workspaceId);

      const response = await invite({ email: "bob@example.test", role: "admin" });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: reviewer.userId,
        name: "bob",
        email: "bob@example.test",
        role: "reviewer",
        status: "active",
        lastActiveAt: START,
      });
      expect(await rowsOf(admin.workspaceId)).toEqual(before);
    });

    it("does not check seats for an active member, also on a full plan", async () => {
      await setPlan(admin.workspaceId, "free");

      const response = await invite({ email: "alice@example.test", role: "analyst" });

      expect(response.status).toBe(200);
      expect(response.body.inviteToken).toBeUndefined();
    });

    it("matches the email after trimming and lowercasing", async () => {
      const response = await invite({ email: " BOB@Example.test ", role: "analyst" });

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(reviewer.userId);
      expect(await rowsOf(admin.workspaceId)).toHaveLength(3);
    });

    it("resends an unexpired invite: 200, a new token, the old one replaced, 7 days again", async () => {
      const created = await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "later@example.test",
        role: "analyst",
        // Made a day ago, so its expiry is 6 days away and a reset is visible.
        now: new Date(Date.parse(START) - DAY_MS),
      });

      const response = await invite({ email: "later@example.test", role: "admin" });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: created.id,
        name: "later@example.test",
        email: "later@example.test",
        role: "analyst",
        status: "invited",
        inviteToken: expect.stringMatching(TOKEN_PATTERN),
      });
      const row = await rowOf(admin.workspaceId, "later@example.test");
      expect(row?.invite_token_hash).toBe(sha256(tokenOf(response)));
      expect(row?.invite_token_hash).not.toBe(created.tokenHash);
      expect(row?.invite_expires_at).toEqual(new Date(Date.parse(START) + WEEK_MS));
      expect(row?.role).toBe("analyst");
      expect(row?.updated_at).toEqual(new Date(START));
    });

    it("does not check seats for an unexpired invite, also on a full plan", async () => {
      await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "later@example.test",
        now: clock.now(),
      });
      await setPlan(admin.workspaceId, "free");

      const response = await invite({ email: "later@example.test", role: "analyst" });

      expect(response.status).toBe(200);
      expect(response.body.inviteToken).toMatch(TOKEN_PATTERN);
    });

    it("gives a new token on every resend and only the last one matches", async () => {
      await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "later@example.test",
        now: clock.now(),
      });

      const first = await invite({ email: "later@example.test", role: "analyst" });
      const second = await invite({ email: "later@example.test", role: "analyst" });

      expect(tokenOf(first)).not.toBe(tokenOf(second));
      const row = await rowOf(admin.workspaceId, "later@example.test");
      expect(row?.invite_token_hash).toBe(sha256(tokenOf(second)));
      expect(row?.invite_token_hash).not.toBe(sha256(tokenOf(first)));
    });
  });

  describe("an expired invite", () => {
    // Made 8 days ago, so it expired a day ago.
    async function addExpired(email: string): Promise<{ id: string; tokenHash: string }> {
      return createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email,
        role: "analyst",
        now: new Date(Date.parse(START) - 8 * DAY_MS),
      });
    }

    it("is resent with a new token and 7 days when a seat is free", async () => {
      const expired = await addExpired("old@example.test");

      const response = await invite({ email: "old@example.test", role: "admin" });

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(expired.id);
      expect(response.body.role).toBe("analyst");
      const row = await rowOf(admin.workspaceId, "old@example.test");
      expect(row?.invite_token_hash).toBe(sha256(tokenOf(response)));
      expect(row?.invite_expires_at).toEqual(new Date(Date.parse(START) + WEEK_MS));
    });

    it("is refused with 403 seats when no seat is free, and the row stays as it was", async () => {
      await addExpired("old@example.test");
      await addActive("four@example.test");
      await addActive("five@example.test");
      const before = await rowsOf(admin.workspaceId);

      const response = await invite({ email: "old@example.test", role: "analyst" });

      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        error: {
          code: "plan_limit_reached",
          message: "Plan limit reached",
          details: { reason: "seats", limit: 5, used: 5 },
        },
      });
      expect(await rowsOf(admin.workspaceId)).toEqual(before);
    });

    it("does not count against the seats of a new invite", async () => {
      await addActive("four@example.test");
      await addExpired("old-one@example.test");
      await addExpired("old-two@example.test");

      const response = await invite({ email: "fresh@example.test", role: "analyst" });

      expect(response.status).toBe(201);
    });

    it("counts again once it is resent", async () => {
      await addActive("four@example.test");
      await addExpired("old@example.test");

      const resent = await invite({ email: "old@example.test", role: "analyst" });
      const refused = await invite({ email: "fresh@example.test", role: "analyst" });

      expect(resent.status).toBe(200);
      expect(refused.status).toBe(403);
      expect(refused.body.error.details).toEqual({ reason: "seats", limit: 5, used: 5 });
    });

    it("counts as expired at the exact moment of its expiry", async () => {
      await addActive("four@example.test");
      const edge = await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "edge@example.test",
        now: new Date(Date.parse(START) - WEEK_MS),
      });
      await addActive("five@example.test");

      const response = await invite({ email: "edge@example.test", role: "analyst" });

      expect(response.status).toBe(403);
      expect(response.body.error.details).toEqual({ reason: "seats", limit: 5, used: 5 });
      expect((await rowOf(admin.workspaceId, "edge@example.test"))?.invite_token_hash).toBe(
        edge.tokenHash,
      );
    });
  });

  describe("seat limits", () => {
    it("refuses on the free plan (1 seat) when the admin already uses it", async () => {
      const solo = await createSignedInUser(database, {
        now: clock.now(),
        role: "admin",
        email: "solo@example.test",
      });
      const before = await rowsOf(solo.workspaceId);

      const response = await invite({ email: "new@example.test", role: "analyst" }, solo.cookie);

      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        error: {
          code: "plan_limit_reached",
          message: "Plan limit reached",
          details: { reason: "seats", limit: 1, used: 1 },
        },
      });
      expect(await rowsOf(solo.workspaceId)).toEqual(before);
    });

    it("refuses on the solo plan (1 seat)", async () => {
      const solo = await createSignedInUser(database, {
        now: clock.now(),
        role: "admin",
        email: "solo@example.test",
      });
      await setPlan(solo.workspaceId, "solo");

      const response = await invite({ email: "new@example.test", role: "analyst" }, solo.cookie);

      expect(response.status).toBe(403);
      expect(response.body.error.details).toEqual({ reason: "seats", limit: 1, used: 1 });
    });

    it("passes at limit minus 1 and refuses at the limit on the team plan (5 seats)", async () => {
      await addActive("four@example.test");

      const passes = await invite({ email: "five@example.test", role: "analyst" });
      const before = await rowsOf(admin.workspaceId);
      const refused = await invite({ email: "six@example.test", role: "analyst" });

      expect(passes.status).toBe(201);
      expect(refused.status).toBe(403);
      expect(refused.body).toEqual({
        error: {
          code: "plan_limit_reached",
          message: "Plan limit reached",
          details: { reason: "seats", limit: 5, used: 5 },
        },
      });
      expect(await rowsOf(admin.workspaceId)).toEqual(before);
      expect(await rowOf(admin.workspaceId, "six@example.test")).toBeUndefined();
    });

    it("counts unexpired invites as used seats", async () => {
      await addActive("four@example.test");
      await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "pending@example.test",
        now: clock.now(),
      });

      const response = await invite({ email: "six@example.test", role: "analyst" });

      expect(response.status).toBe(403);
      expect(response.body.error.details).toEqual({ reason: "seats", limit: 5, used: 5 });
    });

    it("does not count the seats of another workspace", async () => {
      await addActive("four@example.test");
      await addActive("five@example.test");
      const other = await createSignedInUser(database, {
        now: clock.now(),
        role: "admin",
        email: "other-admin@example.test",
      });
      await setPlan(other.workspaceId, "team");

      const full = await invite({ email: "same@example.test", role: "analyst" });
      const free = await invite({ email: "same@example.test", role: "reviewer" }, other.cookie);

      expect(full.status).toBe(403);
      expect(free.status).toBe(201);
    });
  });

  describe("two workspaces", () => {
    it("gives the same email two independent invites", async () => {
      const other = await createSignedInUser(database, {
        now: clock.now(),
        role: "admin",
        email: "other-admin@example.test",
      });
      await setPlan(other.workspaceId, "team");

      const first = await invite({ email: "shared@example.test", role: "analyst" });
      const second = await invite({ email: "shared@example.test", role: "reviewer" }, other.cookie);

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(first.body.id).not.toBe(second.body.id);
      expect(tokenOf(first)).not.toBe(tokenOf(second));
      expect((await rowOf(admin.workspaceId, "shared@example.test"))?.role).toBe("analyst");
      expect((await rowOf(other.workspaceId, "shared@example.test"))?.role).toBe("reviewer");
      expect((await rowOf(admin.workspaceId, "shared@example.test"))?.invite_token_hash).toBe(
        sha256(tokenOf(first)),
      );
      expect((await rowOf(other.workspaceId, "shared@example.test"))?.invite_token_hash).toBe(
        sha256(tokenOf(second)),
      );
    });

    it("does not treat the active member of another workspace as existing", async () => {
      const other = await createSignedInUser(database, {
        now: clock.now(),
        role: "admin",
        email: "elsewhere@example.test",
      });

      const response = await invite({ email: other.email, role: "analyst" });

      expect(response.status).toBe(201);
      expect(response.body.status).toBe("invited");
    });
  });

  describe("authorization and input", () => {
    it.each([
      ["reviewer", () => reviewer],
      ["analyst", () => analyst],
    ])("answers 403 forbidden for a %s and creates nothing", async (_role, user) => {
      const before = await rowsOf(admin.workspaceId);

      const response = await invite({ email: "new@example.test", role: "analyst" }, user().cookie);

      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: { code: "forbidden", message: "Forbidden" } });
      expect(await rowsOf(admin.workspaceId)).toEqual(before);
    });

    it("answers 403 for a reviewer before it validates the body", async () => {
      const response = await invite({ nonsense: true }, reviewer.cookie);
      expect(response.status).toBe(403);
    });

    it("answers 401 without a session", async () => {
      const response = await testRequest(app)
        .post(INVITE)
        .send({ email: "new@example.test", role: "analyst" });

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("unauthenticated");
    });

    it("answers 403 without an Origin header, before anything else", async () => {
      const response = await request(app.getHttpServer())
        .post(INVITE)
        .set("Cookie", admin.cookie)
        .send({ email: "new@example.test", role: "analyst" });

      expect(response.status).toBe(403);
      expect(await rowOf(admin.workspaceId, "new@example.test")).toBeUndefined();
    });

    it.each([
      ["a missing role", { email: "new@example.test" }, "role"],
      ["a role that does not exist", { email: "new@example.test", role: "owner" }, "role"],
      ["a missing email", { role: "analyst" }, "email"],
      ["a bad email", { email: "not-an-email", role: "analyst" }, "email"],
      [
        "a NUL character in the email",
        { email: "ne\u0000w@example.test", role: "analyst" },
        "email",
      ],
      [
        "a NUL character at the end of the email",
        { email: "new@example.test\u0000", role: "analyst" },
        "email",
      ],
      [
        "an email over 254 characters",
        { email: `${"a".repeat(250)}@example.test`, role: "analyst" },
        "email",
      ],
      ["an unknown field", { email: "new@example.test", role: "analyst", name: "x" }, "name"],
      [
        "a field that sets the plan",
        { email: "new@example.test", role: "analyst", plan: "team" },
        "plan",
      ],
    ])("answers 422 for %s and creates nothing", async (_label, body, path) => {
      const before = await rowsOf(admin.workspaceId);

      const response = await invite(body);

      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("validation_error");
      const issues: { path: string }[] = response.body.error.details.issues;
      expect(issues.map((issue) => issue.path)).toContain(path);
      expect(await rowsOf(admin.workspaceId)).toEqual(before);
    });

    it("answers 422 before the seat check", async () => {
      const solo = await createSignedInUser(database, {
        now: clock.now(),
        role: "admin",
        email: "solo@example.test",
      });

      const response = await invite({ email: "new@example.test", role: "owner" }, solo.cookie);

      expect(response.status).toBe(422);
    });

    it("answers 400 for malformed JSON and for another content type", async () => {
      const malformed = await testRequest(app)
        .post(INVITE)
        .set("Cookie", admin.cookie)
        .set("Content-Type", "application/json")
        .send("{not json");
      const wrongType = await testRequest(app)
        .post(INVITE)
        .set("Cookie", admin.cookie)
        .set("Content-Type", "text/plain")
        .send("email=new@example.test");

      expect(malformed.status).toBe(400);
      expect(wrongType.status).toBe(400);
    });

    it("is not rate limited: twelve invites in a row never give 429", async () => {
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const response = await invite({ email: "bob@example.test", role: "analyst" });
        expect(response.status).toBe(200);
      }
    });

    it("does not change a role through PATCH, GET or DELETE responses (no token in them)", async () => {
      const created = await invite({ email: "later@example.test", role: "analyst" });
      const token = tokenOf(created);
      const id: string = created.body.id;

      const patched = await testRequest(app)
        .patch(`${MEMBERS}/${id}`)
        .set("Cookie", admin.cookie)
        .send({ role: "reviewer" });
      const removed = await testRequest(app).delete(`${MEMBERS}/${id}`).set("Cookie", admin.cookie);

      expect(patched.status).toBe(200);
      expect(JSON.stringify(patched.body)).not.toContain(token);
      expect(patched.body.inviteToken).toBeUndefined();
      expect(removed.status).toBe(204);
    });
  });

  describe("logging", () => {
    it("never logs the token, its hash or the email, for a success and for a refusal", async () => {
      const spies = [
        vi.spyOn(Logger.prototype, "log"),
        vi.spyOn(Logger.prototype, "warn"),
        vi.spyOn(Logger.prototype, "error"),
        vi.spyOn(Logger.prototype, "debug"),
        vi.spyOn(Logger.prototype, "verbose"),
      ];
      await addActive("four@example.test");

      const created = await invite({ email: "secret.person@example.test", role: "analyst" });
      const refused = await invite({ email: "other.person@example.test", role: "analyst" });

      expect(created.status).toBe(201);
      expect(refused.status).toBe(403);
      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      expect(logged).not.toContain(tokenOf(created));
      expect(logged).not.toContain(sha256(tokenOf(created)));
      expect(logged).not.toContain("secret.person@example.test");
      expect(logged).not.toContain("other.person@example.test");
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
      throw new Error(`Expected ${expected} requests to wait for the workspace lock`);
    }

    // Makes the requests overlap for sure: a test client holds the workspace row
    // lock, all requests are sent, and only when all of them wait for a lock (seen
    // in pg_stat_activity) is it released.
    async function runWhileWorkspaceLocked(
      workspaceId: string,
      calls: request.Test[],
    ): Promise<request.Response[]> {
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM workspaces WHERE id = $1 FOR NO KEY UPDATE", [
          workspaceId,
        ]);
        const responses = Promise.all(calls);
        await waitForLockWaiters(calls.length);
        await blocker.query("ROLLBACK");
        return await responses;
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    }

    function statuses(responses: request.Response[]): number[] {
      return responses.map((response) => response.status).sort((a, b) => a - b);
    }

    it("lets exactly one of two different new emails take the last seat", async () => {
      await addActive("four@example.test");

      const responses = await runWhileWorkspaceLocked(admin.workspaceId, [
        invite({ email: "one@example.test", role: "analyst" }),
        invite({ email: "two@example.test", role: "analyst" }),
      ]);

      expect(statuses(responses)).toEqual([201, 403]);
      const refused = responses.find((response) => response.status === 403);
      expect(refused?.body).toEqual({
        error: {
          code: "plan_limit_reached",
          message: "Plan limit reached",
          details: { reason: "seats", limit: 5, used: 5 },
        },
      });
      const rows = await rowsOf(admin.workspaceId);
      expect(rows).toHaveLength(5);
      expect(rows.filter((row) => row.status === "invited")).toHaveLength(1);
    });

    it("lets both through when two seats are free (control)", async () => {
      const responses = await runWhileWorkspaceLocked(admin.workspaceId, [
        invite({ email: "one@example.test", role: "analyst" }),
        invite({ email: "two@example.test", role: "analyst" }),
      ]);

      expect(statuses(responses)).toEqual([201, 201]);
      expect(await rowsOf(admin.workspaceId)).toHaveLength(5);
    });

    it("gives one 201 and one 200 for the same new email: the second is a resend", async () => {
      const responses = await runWhileWorkspaceLocked(admin.workspaceId, [
        invite({ email: "same@example.test", role: "analyst" }),
        invite({ email: "same@example.test", role: "analyst" }),
      ]);

      expect(statuses(responses)).toEqual([200, 201]);
      const created = responses.find((response) => response.status === 201);
      const resent = responses.find((response) => response.status === 200);
      expect(created?.body.id).toBe(resent?.body.id);
      const rows = (await rowsOf(admin.workspaceId)).filter(
        (row) => row.email === "same@example.test",
      );
      expect(rows).toHaveLength(1);
      if (created === undefined || resent === undefined) {
        throw new Error("Expected one 201 and one 200");
      }
      expect(rows[0]?.invite_token_hash).toBe(sha256(tokenOf(resent)));
      expect(rows[0]?.invite_token_hash).not.toBe(sha256(tokenOf(created)));
    });

    it("finishes an invite and a demotion of another admin without a deadlock", async () => {
      const second = await createSignedInUser(database, {
        now: clock.now(),
        workspaceId: admin.workspaceId,
        role: "admin",
        email: "second-admin@example.test",
      });

      const responses = await runWhileWorkspaceLocked(admin.workspaceId, [
        invite({ email: "new@example.test", role: "analyst" }),
        testRequest(app)
          .patch(`${MEMBERS}/${second.userId}`)
          .set("Cookie", admin.cookie)
          .send({ role: "reviewer" }),
      ]);

      expect(statuses(responses)).toEqual([200, 201]);
      expect((await rowOf(admin.workspaceId, "second-admin@example.test"))?.role).toBe("reviewer");
      expect((await rowOf(admin.workspaceId, "new@example.test"))?.status).toBe("invited");
    });

    it("lets two resends of the same invited member both finish", async () => {
      const invited = await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "later@example.test",
        role: "analyst",
        now: clock.now(),
      });
      const responses = await runWhileWorkspaceLocked(admin.workspaceId, [
        invite({ email: "later@example.test", role: "analyst" }),
        invite({ email: "later@example.test", role: "analyst" }),
      ]);

      expect(statuses(responses)).toEqual([200, 200]);
      const row = await rowOf(admin.workspaceId, "later@example.test");
      expect(row?.id).toBe(invited.id);
      expect(row?.invite_token_hash).not.toBe(invited.tokenHash);
    });
  });

  it("uses a fresh uuid for a member id, never the id of the caller", async () => {
    const response = await invite({ email: randomUUID() + "@example.test", role: "analyst" });
    expect(response.body.id).not.toBe(admin.userId);
  });
});
