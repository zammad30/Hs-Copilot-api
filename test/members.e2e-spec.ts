import { randomBytes, randomUUID } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { hashSessionToken } from "../src/modules/auth/session-token.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import {
  createInvitedMember,
  createSignedInUser,
  createUserWithoutSession,
} from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const MEMBERS = "/api/v1/members";
const SIGN_UP = "/api/v1/auth/sign-up";
const START = "2026-03-01T12:00:00.000Z";

function id(suffix: string): string {
  return `00000000-0000-4000-8000-0000000000${suffix}`;
}

const IDS = {
  apples: id("01"),
  aliceLower: id("02"),
  aliceUpper: id("03"),
  bob: id("04"),
  carol: id("05"),
  mina: id("06"),
  zoe: id("07"),
  emile: id("08"),
};

// Written by hand, in the order the contract wants: by name, lowercased ASCII
// first, then code points ("Émile" after "zoe"), ties by id.
const EXPECTED_ITEMS = [
  {
    id: IDS.apples,
    name: "10 apples",
    email: "apples@example.test",
    role: "reviewer",
    status: "active",
    lastActiveAt: "2026-03-01T11:00:00.001Z",
  },
  {
    id: IDS.aliceLower,
    name: "alice",
    email: "alice-lower@example.test",
    role: "analyst",
    status: "active",
    lastActiveAt: START,
  },
  {
    id: IDS.aliceUpper,
    name: "Alice",
    email: "alice-upper@example.test",
    role: "analyst",
    status: "active",
  },
  {
    id: IDS.bob,
    name: "bob",
    email: "bob@example.test",
    role: "reviewer",
    status: "active",
    lastActiveAt: START,
  },
  {
    id: IDS.carol,
    name: "carol@example.test",
    email: "carol@example.test",
    role: "analyst",
    status: "invited",
  },
  {
    id: IDS.mina,
    name: "Mina Lee",
    email: "mina@example.test",
    role: "admin",
    status: "active",
    lastActiveAt: START,
  },
  {
    id: IDS.zoe,
    name: "zoe",
    email: "zoe@example.test",
    role: "admin",
    status: "active",
    lastActiveAt: "2026-02-28T23:59:59.999Z",
  },
  {
    id: IDS.emile,
    name: "Émile",
    email: "emile@example.test",
    role: "analyst",
    status: "active",
    lastActiveAt: "2026-03-01T08:15:30.250Z",
  },
];

const EXPECTED_LIST = { items: EXPECTED_ITEMS, total: 8, page: 1, pageSize: 20 };

describe("GET /members (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;
  let clock: FakeClock;
  let admin: SignedInUser;
  let reviewer: SignedInUser;
  let analyst: SignedInUser;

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
    const now = clock.now();

    admin = await createSignedInUser(database, {
      now,
      role: "admin",
      userId: IDS.mina,
      name: "Mina Lee",
      email: "mina@example.test",
    });
    const workspaceId = admin.workspaceId;
    reviewer = await createSignedInUser(database, {
      now,
      workspaceId,
      role: "reviewer",
      userId: IDS.bob,
      name: "bob",
      email: "bob@example.test",
    });
    analyst = await createSignedInUser(database, {
      now,
      workspaceId,
      role: "analyst",
      userId: IDS.aliceLower,
      name: "alice",
      email: "alice-lower@example.test",
    });
    await createUserWithoutSession(database, {
      now,
      workspaceId,
      role: "reviewer",
      userId: IDS.apples,
      name: "10 apples",
      email: "apples@example.test",
      lastActiveAt: new Date("2026-03-01T11:00:00.001Z"),
    });
    await createUserWithoutSession(database, {
      now,
      workspaceId,
      role: "analyst",
      userId: IDS.aliceUpper,
      name: "Alice",
      email: "alice-upper@example.test",
      lastActiveAt: null,
    });
    await createUserWithoutSession(database, {
      now,
      workspaceId,
      role: "admin",
      userId: IDS.zoe,
      name: "zoe",
      email: "zoe@example.test",
      lastActiveAt: new Date("2026-02-28T23:59:59.999Z"),
    });
    await createUserWithoutSession(database, {
      now,
      workspaceId,
      role: "analyst",
      userId: IDS.emile,
      name: "Émile",
      email: "emile@example.test",
      lastActiveAt: new Date("2026-03-01T08:15:30.250Z"),
    });
    await createInvitedMember(database, {
      workspaceId,
      email: "carol@example.test",
      role: "analyst",
      id: IDS.carol,
      now,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function list(cookie: string, query = ""): request.Test {
    return testRequest(app).get(`${MEMBERS}${query}`).set("Cookie", cookie);
  }

  async function snapshot(): Promise<unknown> {
    const tables = ["members", "users", "sessions"];
    const result: Record<string, unknown[]> = {};
    for (const table of tables) {
      const rows = await database.pool.query(`SELECT * FROM ${table} ORDER BY id`);
      result[table] = rows.rows;
    }
    return result;
  }

  it("returns the whole team, sorted by name, with the contract envelope", async () => {
    const response = await list(admin.cookie);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(EXPECTED_LIST);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["x-request-id"]).toBeDefined();
  });

  it.each(["admin", "reviewer", "analyst"] as const)("lets the %s view the team", async (role) => {
    const cookies = { admin, reviewer, analyst };

    const response = await list(cookies[role].cookie);

    expect(response.status).toBe(200);
    expect(response.body).toEqual(EXPECTED_LIST);
  });

  it("shows an invited member with the email as name, no lastActiveAt and no token", async () => {
    const response = await list(admin.cookie);

    const carol = response.body.items.find((item: { id: string }) => item.id === IDS.carol);
    expect(carol).toEqual({
      id: IDS.carol,
      name: "carol@example.test",
      email: "carol@example.test",
      role: "analyst",
      status: "invited",
    });
    expect(carol).not.toHaveProperty("lastActiveAt");
    expect(JSON.stringify(response.body).toLowerCase()).not.toContain("invitetoken");
    expect(JSON.stringify(response.body).toLowerCase()).not.toContain("tokenhash");
  });

  it("leaves lastActiveAt out for an active member who never made a request", async () => {
    const response = await list(admin.cookie);

    const alice = response.body.items.find((item: { id: string }) => item.id === IDS.aliceUpper);
    expect(alice).not.toHaveProperty("lastActiveAt");
    expect(alice.status).toBe("active");
  });

  it("pages with page and pageSize", async () => {
    const second = await list(admin.cookie, "?page=2&pageSize=3");
    const last = await list(admin.cookie, "?page=3&pageSize=3");

    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      items: EXPECTED_ITEMS.slice(3, 6),
      total: 8,
      page: 2,
      pageSize: 3,
    });
    expect(last.body).toEqual({ items: EXPECTED_ITEMS.slice(6), total: 8, page: 3, pageSize: 3 });
  });

  it("returns an empty page past the end with the real total", async () => {
    const response = await list(admin.cookie, "?page=9");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ items: [], total: 8, page: 9, pageSize: 20 });
  });

  it("returns an empty page for a page number too large to be an offset", async () => {
    const response = await list(admin.cookie, "?page=9007199254740991&pageSize=500");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      items: [],
      total: 8,
      page: 9007199254740991,
      pageSize: 500,
    });
  });

  it("accepts the largest page size", async () => {
    const response = await list(admin.cookie, "?pageSize=500");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ...EXPECTED_LIST, pageSize: 500 });
  });

  it.each([
    ["page=0", "page"],
    ["page=", "page"],
    ["page=abc", "page"],
    ["page=1.5", "page"],
    ["page=-1", "page"],
    ["page=1&page=2", "page"],
    ["pageSize=0", "pageSize"],
    ["pageSize=", "pageSize"],
    ["pageSize=501", "pageSize"],
    ["pageSize=ten", "pageSize"],
  ])("answers 422 for ?%s", async (query, path) => {
    const response = await list(admin.cookie, `?${query}`);

    expect(response.status).toBe(422);
    expect(response.body.error.code).toBe("validation_error");
    expect(response.body.error.details.issues.map((issue: { path: string }) => issue.path)).toEqual(
      [path],
    );
  });

  it("ignores parameters that are not part of this list", async () => {
    const response = await list(
      admin.cookie,
      "?sort=-name&search=zzz&status=invited&expiring=true",
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual(EXPECTED_LIST);
  });

  it("answers 401 without a session and with an unknown one", async () => {
    const none = await testRequest(app).get(MEMBERS);
    const unknown = await testRequest(app)
      .get(MEMBERS)
      .set("Cookie", `hs_session=${"A".repeat(43)}`);

    for (const response of [none, unknown]) {
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("unauthenticated");
    }
  });

  it("does not check the Origin of a GET", async () => {
    const withoutOrigin = await request(app.getHttpServer())
      .get(MEMBERS)
      .set("Cookie", admin.cookie);
    const otherOrigin = await request(app.getHttpServer())
      .get(MEMBERS)
      .set("Cookie", admin.cookie)
      .set("Origin", "https://other.example.test");

    expect(withoutOrigin.status).toBe(200);
    expect(withoutOrigin.body).toEqual(EXPECTED_LIST);
    expect(otherOrigin.status).toBe(200);
  });

  it("writes nothing", async () => {
    const before = await snapshot();

    await list(admin.cookie);
    await list(reviewer.cookie, "?page=2&pageSize=2");
    await list(analyst.cookie, "?page=0");

    expect(await snapshot()).toEqual(before);
  });

  it("lists only the members of the signed-in workspace", async () => {
    const signUp = await testRequest(app)
      .post(SIGN_UP)
      .send({ name: "Bea Park", email: "bea@example.test", password: "correct horse battery" });
    expect(signUp.status).toBe(201);
    const setCookie: unknown = signUp.headers["set-cookie"];
    const cookie = (Array.isArray(setCookie) ? String(setCookie[0]) : "").split(";")[0] ?? "";

    const other = await list(cookie);
    const mine = await list(admin.cookie);

    expect(other.status).toBe(200);
    expect(other.body).toEqual({
      items: [
        {
          id: signUp.body.session.userId,
          name: "Bea Park",
          email: "bea@example.test",
          role: "admin",
          status: "active",
          lastActiveAt: START,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    expect(mine.body).toEqual(EXPECTED_LIST);
  });

  describe("changing and removing a member", () => {
    const UNKNOWN_ID = "11111111-1111-4111-8111-111111111111";

    function patch(memberId: string, body: unknown, cookie: string): request.Test {
      return testRequest(app)
        .patch(`${MEMBERS}/${memberId}`)
        .set("Cookie", cookie)
        .send(body as object);
    }

    async function memberRow(memberId: string): Promise<Record<string, unknown>> {
      const result = await database.pool.query<Record<string, unknown>>(
        "SELECT * FROM members WHERE id = $1",
        [memberId],
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new Error("no such member row");
      }
      return row;
    }

    async function roleOf(memberId: string): Promise<unknown> {
      return (await memberRow(memberId))["role"];
    }

    async function signUpSecondWorkspace(): Promise<{ cookie: string; userId: string }> {
      const signUp = await testRequest(app)
        .post(SIGN_UP)
        .send({ name: "Bea Park", email: "bea@example.test", password: "correct horse battery" });
      expect(signUp.status).toBe(201);
      const setCookie: unknown = signUp.headers["set-cookie"];
      const cookie = (Array.isArray(setCookie) ? String(setCookie[0]) : "").split(";")[0] ?? "";
      return { cookie, userId: signUp.body.session.userId };
    }

    async function secondAdmin(name: string): Promise<SignedInUser> {
      return createSignedInUser(database, {
        now: clock.now(),
        workspaceId: admin.workspaceId,
        role: "admin",
        name,
        email: `${name.toLowerCase()}@example.test`,
      });
    }

    async function waitForLockWaiters(expected: number): Promise<void> {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const result = await database.pool.query<{ waiting: number }>(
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

    // Makes two requests overlap for sure. A test client holds the workspace row
    // lock the last-admin trigger needs, both requests are sent, and only when
    // both are waiting for that lock (seen in pg_stat_activity) is it released.
    // One of them then commits first and the other re-reads after it.
    async function runWhileWorkspaceLocked(
      workspaceId: string,
      calls: request.Test[],
    ): Promise<request.Response[]> {
      const blocker = await database.pool.connect();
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

    describe("PATCH /members/:id", () => {
      it("changes the role and returns the Member", async () => {
        const before = await memberRow(IDS.bob);

        const response = await patch(IDS.bob, { role: "analyst" }, admin.cookie);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          id: IDS.bob,
          name: "bob",
          email: "bob@example.test",
          role: "analyst",
          status: "active",
          lastActiveAt: START,
        });
        expect(JSON.stringify(response.body).toLowerCase()).not.toContain("invitetoken");
        expect(await memberRow(IDS.bob)).toEqual({
          ...before,
          role: "analyst",
          updated_at: new Date(START),
        });
      });

      it("lets every role value through the schema", async () => {
        for (const role of ["admin", "reviewer", "analyst"] as const) {
          const response = await patch(IDS.apples, { role }, admin.cookie);

          expect(response.status).toBe(200);
          expect(response.body.role).toBe(role);
        }
      });

      it.each([
        ["reviewer", () => reviewer],
        ["analyst", () => analyst],
      ])("answers 403 for a %s and changes nothing", async (_role, who) => {
        const response = await patch(IDS.apples, { role: "admin" }, who().cookie);

        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe("forbidden");
        expect(await roleOf(IDS.apples)).toBe("reviewer");
      });

      it("answers 401 without a session", async () => {
        const response = await testRequest(app)
          .patch(`${MEMBERS}/${IDS.apples}`)
          .send({ role: "admin" });

        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe("unauthenticated");
        expect(await roleOf(IDS.apples)).toBe("reviewer");
      });

      it("answers 403 without an Origin header", async () => {
        const response = await request(app.getHttpServer())
          .patch(`${MEMBERS}/${IDS.apples}`)
          .set("Cookie", admin.cookie)
          .send({ role: "admin" });

        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe("forbidden");
        expect(await roleOf(IDS.apples)).toBe("reviewer");
      });

      it.each([
        ["an unknown field", { role: "analyst", extra: 1 }, "extra", "Unknown field"],
        ["a role that does not exist", { role: "owner" }, "role", undefined],
        ["no role", {}, "role", undefined],
        ["a role that is not a string", { role: 3 }, "role", undefined],
        ["a status field", { role: "analyst", status: "active" }, "status", "Unknown field"],
      ])("answers 422 for %s", async (_name, body, path, message) => {
        const response = await patch(IDS.apples, body, admin.cookie);

        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("validation_error");
        const issues: { path: string; message: string }[] = response.body.error.details.issues;
        expect(issues.map((issue) => issue.path)).toEqual([path]);
        if (message !== undefined) {
          expect(issues[0]?.message).toBe(message);
        }
        expect(await roleOf(IDS.apples)).toBe("reviewer");
      });

      it("answers 400 for a body that is not JSON content", async () => {
        const response = await testRequest(app)
          .patch(`${MEMBERS}/${IDS.apples}`)
          .set("Cookie", admin.cookie)
          .set("Content-Type", "text/plain")
          .send("role=admin");

        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe("bad_request");
      });

      it.each([
        ["an unknown id", UNKNOWN_ID],
        ["a malformed id", "not-a-uuid"],
        ["a number", "12345"],
      ])("answers 404 for %s", async (_name, memberId) => {
        const response = await patch(memberId, { role: "admin" }, admin.cookie);

        expect(response.status).toBe(404);
        expect(response.body.error).toEqual({ code: "not_found", message: "Resource not found" });
      });

      it("answers 404 for the uppercase form of a real id, and 200 for the lowercase form", async () => {
        // The id needs hex letters, otherwise its uppercase form is the same string.
        const lettered = "abcdefab-cdef-4abc-8abc-abcdefabcdef";
        await createInvitedMember(database, {
          workspaceId: admin.workspaceId,
          email: "lettered@example.test",
          id: lettered,
          now: clock.now(),
        });

        const upper = await patch(lettered.toUpperCase(), { role: "reviewer" }, admin.cookie);
        const lower = await patch(lettered, { role: "reviewer" }, admin.cookie);

        expect(upper.status).toBe(404);
        expect(upper.body.error.code).toBe("not_found");
        expect(lower.status).toBe(200);
      });

      it("answers 404 for a member of another workspace, in both directions", async () => {
        const other = await signUpSecondWorkspace();

        const intoOther = await patch(other.userId, { role: "analyst" }, admin.cookie);
        const intoMine = await patch(IDS.apples, { role: "admin" }, other.cookie);

        expect(intoOther.status).toBe(404);
        expect(intoOther.body.error.code).toBe("not_found");
        expect(intoMine.status).toBe(404);
        expect(intoMine.body.error.code).toBe("not_found");
        expect(await roleOf(other.userId)).toBe("admin");
        expect(await roleOf(IDS.apples)).toBe("reviewer");
      });

      it("answers 409 cannot_modify_self for your own id, with a new or the same role", async () => {
        for (const role of ["admin", "reviewer", "analyst"] as const) {
          const response = await patch(IDS.mina, { role }, admin.cookie);

          expect(response.status).toBe(409);
          expect(response.body.error.code).toBe("cannot_modify_self");
        }
        expect(await roleOf(IDS.mina)).toBe("admin");
      });

      it("answers 409 cannot_modify_self for the only admin of a workspace", async () => {
        const other = await signUpSecondWorkspace();

        const demote = await patch(other.userId, { role: "reviewer" }, other.cookie);
        const same = await patch(other.userId, { role: "admin" }, other.cookie);

        for (const response of [demote, same]) {
          expect(response.status).toBe(409);
          expect(response.body.error.code).toBe("cannot_modify_self");
        }
        expect(await roleOf(other.userId)).toBe("admin");
      });

      it("answers 200 and writes nothing when the role is already the same", async () => {
        const before = await memberRow(IDS.apples);

        const response = await patch(IDS.apples, { role: "reviewer" }, admin.cookie);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          id: IDS.apples,
          name: "10 apples",
          email: "apples@example.test",
          role: "reviewer",
          status: "active",
          lastActiveAt: "2026-03-01T11:00:00.001Z",
        });
        expect(await memberRow(IDS.apples)).toEqual(before);
      });

      it("applies a promotion at the next request with the same cookie", async () => {
        const before = await patch(IDS.apples, { role: "analyst" }, reviewer.cookie);
        expect(before.status).toBe(403);

        const promote = await patch(IDS.bob, { role: "admin" }, admin.cookie);
        expect(promote.status).toBe(200);

        const after = await patch(IDS.apples, { role: "analyst" }, reviewer.cookie);
        expect(after.status).toBe(200);
        expect(after.body.role).toBe("analyst");
      });

      it("applies a demotion at the next request with the same cookie", async () => {
        const dee = await secondAdmin("Dee");
        const before = await patch(IDS.apples, { role: "analyst" }, dee.cookie);
        expect(before.status).toBe(200);

        const demote = await patch(dee.userId, { role: "reviewer" }, admin.cookie);
        expect(demote.status).toBe(200);

        const after = await patch(IDS.apples, { role: "reviewer" }, dee.cookie);
        expect(after.status).toBe(403);
        expect(after.body.error.code).toBe("forbidden");
        expect((await list(dee.cookie)).status).toBe(200);
      });

      it("changes the role of an invited member and keeps the token hash and expiry", async () => {
        const before = await memberRow(IDS.carol);

        const response = await patch(IDS.carol, { role: "reviewer" }, admin.cookie);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          id: IDS.carol,
          name: "carol@example.test",
          email: "carol@example.test",
          role: "reviewer",
          status: "invited",
        });
        expect(response.body).not.toHaveProperty("lastActiveAt");
        expect(JSON.stringify(response.body).toLowerCase()).not.toContain("invitetoken");
        const after = await memberRow(IDS.carol);
        expect(after["invite_token_hash"]).toBe(before["invite_token_hash"]);
        expect(after["invite_expires_at"]).toEqual(before["invite_expires_at"]);
        expect(after["status"]).toBe("invited");
        expect(after["role"]).toBe("reviewer");
        expect(after["last_active_at"]).toBeNull();
      });

      it("answers 422 before 404 when both the body and the id are bad", async () => {
        const response = await patch("not-a-uuid", { role: "owner" }, admin.cookie);

        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("validation_error");
      });

      it("answers 404 for a malformed id with a good body", async () => {
        const response = await patch("not-a-uuid", { role: "admin" }, admin.cookie);

        expect(response.status).toBe(404);
      });

      it("answers 403 before 422 and 404 for a reviewer with a bad body and a bad id", async () => {
        const response = await patch("not-a-uuid", { role: "owner" }, reviewer.cookie);

        expect(response.status).toBe(403);
      });

      it("answers 422 before 409 for your own id with a bad body", async () => {
        const response = await patch(IDS.mina, { role: "owner" }, admin.cookie);

        expect(response.status).toBe(422);
      });

      it(
        "lets exactly one of two admins demote each other at the same moment",
        async () => {
          // Only Mina and Dee are admins now.
          await database.pool.query("UPDATE members SET role = 'reviewer' WHERE id = $1", [
            IDS.zoe,
          ]);
          const dee = await secondAdmin("Dee");

          const [minaDemotesDee, deeDemotesMina] = await runWhileWorkspaceLocked(
            admin.workspaceId,
            [
              patch(dee.userId, { role: "reviewer" }, admin.cookie),
              patch(admin.userId, { role: "reviewer" }, dee.cookie),
            ],
          );

          if (minaDemotesDee === undefined || deeDemotesMina === undefined) {
            throw new Error("expected two responses");
          }
          expect([minaDemotesDee.status, deeDemotesMina.status].sort((a, b) => a - b)).toEqual([
            200, 409,
          ]);
          const loser = minaDemotesDee.status === 409 ? minaDemotesDee : deeDemotesMina;
          expect(loser.body.error.code).toBe("last_admin");
          // The loser's target is still an admin, the winner's target is not.
          const winnerTarget = minaDemotesDee.status === 200 ? dee.userId : admin.userId;
          const loserTarget = minaDemotesDee.status === 200 ? admin.userId : dee.userId;
          expect(await roleOf(winnerTarget)).toBe("reviewer");
          expect(await roleOf(loserTarget)).toBe("admin");
          const admins = await database.pool.query(
            "SELECT id FROM members WHERE workspace_id = $1 AND role = 'admin' AND status = 'active'",
            [admin.workspaceId],
          );
          expect(admins.rows).toHaveLength(1);
          // Nothing else was touched: both users and both sessions are still there.
          const users = await database.pool.query("SELECT id FROM users WHERE id = ANY($1)", [
            [dee.userId, admin.userId],
          ]);
          const sessions = await database.pool.query("SELECT id FROM sessions WHERE id = ANY($1)", [
            [dee.sessionId, admin.sessionId],
          ]);
          expect(users.rows).toHaveLength(2);
          expect(sessions.rows).toHaveLength(2);
        },
        DATABASE_TEST_TIMEOUT_MS,
      );

      it(
        "lets both demotions through while a third admin remains",
        async () => {
          const dee = await secondAdmin("Dee");
          // Mina, Dee and zoe are admins.

          const responses = await runWhileWorkspaceLocked(admin.workspaceId, [
            patch(dee.userId, { role: "reviewer" }, admin.cookie),
            patch(admin.userId, { role: "reviewer" }, dee.cookie),
          ]);

          expect(responses.map((response) => response.status)).toEqual([200, 200]);
          const admins = await database.pool.query<{ id: string }>(
            "SELECT id FROM members WHERE workspace_id = $1 AND role = 'admin' AND status = 'active'",
            [admin.workspaceId],
          );
          expect(admins.rows.map((row) => row.id)).toEqual([IDS.zoe]);
        },
        DATABASE_TEST_TIMEOUT_MS,
      );
    });

    describe("DELETE /members/:id", () => {
      function remove(memberId: string, cookie: string): request.Test {
        return testRequest(app).delete(`${MEMBERS}/${memberId}`).set("Cookie", cookie);
      }

      async function countOf(table: string, column: string, value: unknown): Promise<number> {
        const result = await database.pool.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM ${table} WHERE ${column} = $1`,
          [value],
        );
        return result.rows[0]?.total ?? 0;
      }

      async function addSession(user: SignedInUser): Promise<string> {
        const token = randomBytes(32).toString("base64url");
        const now = clock.now();
        await database.pool.query(
          `INSERT INTO sessions (id, workspace_id, user_id, token_hash, created_at, expires_at, last_used_at)
           VALUES ($1, $2, $3, $4, $5, $6, $5)`,
          [
            randomUUID(),
            user.workspaceId,
            user.userId,
            hashSessionToken(token),
            now,
            new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
          ],
        );
        return `hs_session=${token}`;
      }

      async function otherMemberRows(exceptId: string): Promise<unknown[]> {
        const result = await database.pool.query(
          "SELECT * FROM members WHERE id <> $1 ORDER BY id",
          [exceptId],
        );
        return result.rows;
      }

      it("removes an active member: 204, no body, user and sessions gone", async () => {
        const extraCookie = await addSession(reviewer);
        expect(await countOf("sessions", "user_id", IDS.bob)).toBe(2);
        const othersBefore = await otherMemberRows(IDS.bob);

        const response = await remove(IDS.bob, admin.cookie);

        expect(response.status).toBe(204);
        expect(response.text).toBe("");
        expect(response.body).toEqual({});
        expect(await countOf("members", "id", IDS.bob)).toBe(0);
        expect(await countOf("users", "id", IDS.bob)).toBe(0);
        expect(await countOf("sessions", "user_id", IDS.bob)).toBe(0);
        expect(await otherMemberRows(IDS.bob)).toEqual(othersBefore);
        // Every old cookie of the removed member is dead.
        for (const cookie of [reviewer.cookie, extraCookie]) {
          const next = await list(cookie);
          expect(next.status).toBe(401);
          expect(next.body.error.code).toBe("unauthenticated");
        }
      });

      it("lists one member fewer afterwards and leaves the others as they were", async () => {
        const response = await remove(IDS.bob, admin.cookie);
        expect(response.status).toBe(204);

        const after = await list(admin.cookie);

        expect(after.status).toBe(200);
        expect(after.body).toEqual({
          items: EXPECTED_ITEMS.filter((item) => item.id !== IDS.bob),
          total: 7,
          page: 1,
          pageSize: 20,
        });
      });

      it("frees the email: the removed member can sign up again", async () => {
        const removed = await remove(IDS.bob, admin.cookie);
        expect(removed.status).toBe(204);

        const signUp = await testRequest(app).post(SIGN_UP).send({
          name: "Bob Again",
          email: "bob@example.test",
          password: "correct horse battery",
        });

        expect(signUp.status).toBe(201);
        expect(signUp.body.session.email).toBe("bob@example.test");
      });

      it("removes only the invite row of an invited member", async () => {
        const before = await memberRow(IDS.carol);
        const tokenHash = before["invite_token_hash"];
        expect(await countOf("users", "id", IDS.carol)).toBe(0);
        const usersBefore = await countOf("users", "workspace_id", admin.workspaceId);
        const sessionsBefore = await countOf("sessions", "workspace_id", admin.workspaceId);

        const response = await remove(IDS.carol, admin.cookie);

        expect(response.status).toBe(204);
        expect(await countOf("members", "id", IDS.carol)).toBe(0);
        expect(await countOf("members", "invite_token_hash", tokenHash)).toBe(0);
        expect(await countOf("users", "workspace_id", admin.workspaceId)).toBe(usersBefore);
        expect(await countOf("sessions", "workspace_id", admin.workspaceId)).toBe(sessionsBefore);
      });

      it.each([
        ["reviewer", () => reviewer],
        ["analyst", () => analyst],
      ])("answers 403 for a %s and removes nothing", async (_role, who) => {
        const response = await remove(IDS.apples, who().cookie);

        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe("forbidden");
        expect(await countOf("members", "id", IDS.apples)).toBe(1);
        expect(await countOf("users", "id", IDS.apples)).toBe(1);
      });

      it("answers 401 without a session", async () => {
        const response = await testRequest(app).delete(`${MEMBERS}/${IDS.apples}`);

        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe("unauthenticated");
        expect(await countOf("members", "id", IDS.apples)).toBe(1);
      });

      it("answers 403 without an Origin header", async () => {
        const response = await request(app.getHttpServer())
          .delete(`${MEMBERS}/${IDS.apples}`)
          .set("Cookie", admin.cookie);

        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe("forbidden");
        expect(await countOf("members", "id", IDS.apples)).toBe(1);
      });

      it.each([
        ["an unknown id", UNKNOWN_ID],
        ["a malformed id", "not-a-uuid"],
        ["a number", "12345"],
      ])("answers 404 for %s", async (_name, memberId) => {
        const response = await remove(memberId, admin.cookie);

        expect(response.status).toBe(404);
        expect(response.body.error).toEqual({ code: "not_found", message: "Resource not found" });
      });

      it("answers 404 for the uppercase form of a real id and keeps the member", async () => {
        const lettered = "abcdefab-cdef-4abc-8abc-abcdefabcdef";
        await createInvitedMember(database, {
          workspaceId: admin.workspaceId,
          email: "lettered@example.test",
          id: lettered,
          now: clock.now(),
        });

        const upper = await remove(lettered.toUpperCase(), admin.cookie);

        expect(upper.status).toBe(404);
        expect(upper.body.error.code).toBe("not_found");
        expect(await countOf("members", "id", lettered)).toBe(1);
      });

      it("answers 404 for a member of another workspace, in both directions", async () => {
        const other = await signUpSecondWorkspace();

        const intoOther = await remove(other.userId, admin.cookie);
        const intoMine = await remove(IDS.apples, other.cookie);

        expect(intoOther.status).toBe(404);
        expect(intoOther.body.error.code).toBe("not_found");
        expect(intoMine.status).toBe(404);
        expect(intoMine.body.error.code).toBe("not_found");
        expect(await countOf("members", "id", other.userId)).toBe(1);
        expect(await countOf("users", "id", other.userId)).toBe(1);
        expect(await countOf("members", "id", IDS.apples)).toBe(1);
        expect(await countOf("users", "id", IDS.apples)).toBe(1);
      });

      it("answers 409 cannot_modify_self for your own id and keeps your session", async () => {
        const response = await remove(IDS.mina, admin.cookie);

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe("cannot_modify_self");
        expect(await countOf("members", "id", IDS.mina)).toBe(1);
        expect(await countOf("users", "id", IDS.mina)).toBe(1);
        expect((await list(admin.cookie)).status).toBe(200);
      });

      it("answers 409 cannot_modify_self for the only admin of a workspace", async () => {
        const other = await signUpSecondWorkspace();

        const response = await remove(other.userId, other.cookie);

        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe("cannot_modify_self");
        expect(await countOf("members", "id", other.userId)).toBe(1);
        expect(await countOf("users", "id", other.userId)).toBe(1);
      });

      it(
        "lets exactly one of two admins remove each other at the same moment",
        async () => {
          // Only Mina and Dee are admins now.
          await database.pool.query("UPDATE members SET role = 'reviewer' WHERE id = $1", [
            IDS.zoe,
          ]);
          const dee = await secondAdmin("Dee");

          const [minaRemovesDee, deeRemovesMina] = await runWhileWorkspaceLocked(
            admin.workspaceId,
            [remove(dee.userId, admin.cookie), remove(admin.userId, dee.cookie)],
          );

          if (minaRemovesDee === undefined || deeRemovesMina === undefined) {
            throw new Error("expected two responses");
          }
          expect([minaRemovesDee.status, deeRemovesMina.status].sort((a, b) => a - b)).toEqual([
            204, 409,
          ]);
          const loser = minaRemovesDee.status === 409 ? minaRemovesDee : deeRemovesMina;
          expect(loser.body.error.code).toBe("last_admin");
          const winnerTarget = minaRemovesDee.status === 204 ? dee : admin;
          const loserTarget = minaRemovesDee.status === 204 ? admin : dee;
          // The winner removed its target completely.
          expect(await countOf("members", "id", winnerTarget.userId)).toBe(0);
          expect(await countOf("users", "id", winnerTarget.userId)).toBe(0);
          expect(await countOf("sessions", "user_id", winnerTarget.userId)).toBe(0);
          // The loser's target is untouched: the user delete was rolled back with
          // the refused member delete.
          expect(await countOf("members", "id", loserTarget.userId)).toBe(1);
          expect(await countOf("users", "id", loserTarget.userId)).toBe(1);
          expect(await countOf("sessions", "user_id", loserTarget.userId)).toBe(1);
          expect(await roleOf(loserTarget.userId)).toBe("admin");
          const admins = await database.pool.query(
            "SELECT id FROM members WHERE workspace_id = $1 AND role = 'admin' AND status = 'active'",
            [admin.workspaceId],
          );
          expect(admins.rows).toHaveLength(1);
        },
        DATABASE_TEST_TIMEOUT_MS,
      );

      it(
        "lets both removals through while a third admin remains",
        async () => {
          const dee = await secondAdmin("Dee");
          // Mina, Dee and zoe are admins.

          const responses = await runWhileWorkspaceLocked(admin.workspaceId, [
            remove(dee.userId, admin.cookie),
            remove(admin.userId, dee.cookie),
          ]);

          expect(responses.map((response) => response.status)).toEqual([204, 204]);
          const admins = await database.pool.query<{ id: string }>(
            "SELECT id FROM members WHERE workspace_id = $1 AND role = 'admin' AND status = 'active'",
            [admin.workspaceId],
          );
          expect(admins.rows.map((row) => row.id)).toEqual([IDS.zoe]);
          for (const gone of [dee.userId, admin.userId]) {
            expect(await countOf("users", "id", gone)).toBe(0);
            expect(await countOf("sessions", "user_id", gone)).toBe(0);
          }
        },
        DATABASE_TEST_TIMEOUT_MS,
      );
    });
  });
});
