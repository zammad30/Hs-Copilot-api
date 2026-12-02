import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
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

  it("does not add routes for a single member: PATCH and DELETE still answer 404", async () => {
    const patch = await testRequest(app)
      .patch(`${MEMBERS}/${IDS.bob}`)
      .set("Cookie", admin.cookie)
      .send({ role: "analyst" });
    const remove = await testRequest(app)
      .delete(`${MEMBERS}/${IDS.bob}`)
      .set("Cookie", admin.cookie);

    for (const response of [patch, remove]) {
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("not_found");
    }
    const stored = await database.pool.query("SELECT role FROM members WHERE id = $1", [IDS.bob]);
    expect(stored.rows).toEqual([{ role: "reviewer" }]);
  });
});
