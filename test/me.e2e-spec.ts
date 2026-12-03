import type { NestExpressApplication } from "@nestjs/platform-express";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import request from "supertest";
import { members } from "../src/database/schema/members.table.js";
import { users } from "../src/database/schema/users.table.js";
import { hashToken } from "../src/common/tokens/opaque-token.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser, SignedInUserOptions } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const ME = "/api/v1/me";
const START = "2026-03-01T12:00:00.000Z";

describe("GET and PATCH /me (e2e)", () => {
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

  function user(options: SignedInUserOptions = {}): Promise<SignedInUser> {
    return createSignedInUser(database, { now: clock.now(), ...options });
  }

  async function readUser(userId: string) {
    const db = drizzle({ client: database.pool });
    const rows = await db.select().from(users).where(eq(users.id, userId));
    const row = rows[0];
    if (row === undefined) {
      throw new Error("user row is missing");
    }
    return row;
  }

  function patch(cookie: string | undefined, body: unknown, query = "") {
    const call = testRequest(app)
      .patch(`${ME}${query}`)
      .send(body as object);
    return cookie === undefined ? call : call.set("Cookie", cookie);
  }

  describe("GET /me", () => {
    it("returns the Me shape for every role", async () => {
      for (const role of ["admin", "reviewer", "analyst"] as const) {
        const signedIn = await user({ role, name: "Mina", workspaceName: "Acme" });
        const response = await testRequest(app).get(ME).set("Cookie", signedIn.cookie);
        expect(response.status).toBe(200);
        expect(response.body).toEqual({
          userId: signedIn.userId,
          email: signedIn.email,
          name: "Mina",
          workspaces: [{ id: signedIn.workspaceId, name: "Acme", role }],
        });
        expect(response.headers["cache-control"]).toBe("no-store");
      }
    });

    it("answers 401 without a session, with a bad cookie and after sign-out", async () => {
      const signedIn = await user();
      for (const cookie of [undefined, "hs_session=short", `hs_session=${"A".repeat(43)}`]) {
        const call = testRequest(app).get(ME);
        const response = await (cookie === undefined ? call : call.set("Cookie", cookie));
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe("unauthenticated");
      }
      await testRequest(app).post("/api/v1/auth/sign-out").set("Cookie", signedIn.cookie);
      expect((await testRequest(app).get(ME).set("Cookie", signedIn.cookie)).status).toBe(401);
    });

    it("uses no extra query: the name of the response is the one the lookup read", async () => {
      const signedIn = await user({ name: "Before" });
      const db = drizzle({ client: database.pool });
      await db.update(users).set({ name: "After" }).where(eq(users.id, signedIn.userId));
      const response = await testRequest(app).get(ME).set("Cookie", signedIn.cookie);
      expect(response.body.name).toBe("After");
    });

    it("reads the user of the session and ignores a workspaceId or userId in the query", async () => {
      const one = await user({ name: "One", workspaceName: "WS One" });
      const two = await user({ name: "Two", workspaceName: "WS Two" });
      const response = await testRequest(app)
        .get(`${ME}?workspaceId=${two.workspaceId}&userId=${two.userId}`)
        .set("Cookie", one.cookie)
        .set("X-Workspace-Id", two.workspaceId);
      expect(response.status).toBe(200);
      expect(response.body.userId).toBe(one.userId);
      expect(response.body.name).toBe("One");
      expect(response.body.workspaces).toEqual([
        { id: one.workspaceId, name: "WS One", role: "admin" },
      ]);
    });

    it("never contains a token, a hash or a password hash", async () => {
      const signedIn = await user();
      const response = await testRequest(app).get(ME).set("Cookie", signedIn.cookie);
      const everything = JSON.stringify(response.body) + JSON.stringify(response.headers);
      expect(everything).not.toContain(signedIn.token);
      expect(everything).not.toContain(hashToken(signedIn.token));
      expect(everything).not.toContain("not-a-real-hash");
      expect(response.headers["set-cookie"]).toBeUndefined();
    });
  });

  describe("PATCH /me", () => {
    it("changes the name for every role and returns only the name", async () => {
      for (const role of ["admin", "reviewer", "analyst"] as const) {
        const signedIn = await user({ role, name: "Old" });
        const response = await patch(signedIn.cookie, { name: "New name" });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ name: "New name" });
        expect((await readUser(signedIn.userId)).name).toBe("New name");
      }
    });

    it("shows the new name on the next GET", async () => {
      const signedIn = await user({ name: "Old" });
      await patch(signedIn.cookie, { name: "New" });
      const response = await testRequest(app).get(ME).set("Cookie", signedIn.cookie);
      expect(response.body.name).toBe("New");
    });

    it("trims the name before it is stored and returned", async () => {
      const signedIn = await user();
      const response = await patch(signedIn.cookie, { name: "  Ann  " });
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ name: "Ann" });
      expect((await readUser(signedIn.userId)).name).toBe("Ann");
    });

    it("accepts 100 characters and refuses 101", async () => {
      const signedIn = await user();
      expect((await patch(signedIn.cookie, { name: "a".repeat(100) })).status).toBe(200);
      const tooLong = await patch(signedIn.cookie, { name: "a".repeat(101) });
      expect(tooLong.status).toBe(422);
      expect(tooLong.body.error.code).toBe("validation_error");
      expect(tooLong.body.error.details.issues[0].path).toBe("name");
    });

    it("counts the length after trimming", async () => {
      const signedIn = await user();
      const padded = ` ${"a".repeat(100)} `;
      expect((await patch(signedIn.cookie, { name: padded })).status).toBe(200);
    });

    it("refuses an empty name, a whitespace name, a missing name and a non-string", async () => {
      const signedIn = await user({ name: "Keep" });
      for (const body of [{ name: "" }, { name: "   " }, {}, { name: 5 }, { name: null }]) {
        const response = await patch(signedIn.cookie, body);
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("validation_error");
      }
      expect((await readUser(signedIn.userId)).name).toBe("Keep");
    });

    it("refuses a NUL character in the name with 422 and keeps the stored name", async () => {
      const signedIn = await user({ name: "Keep" });
      for (const name of ["Mi\u0000na", "\u0000", "Ann\u0000", "  \u0000  "]) {
        const response = await patch(signedIn.cookie, { name });
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("validation_error");
        expect(response.body.error.details.issues).toEqual([
          { path: "name", message: "Invalid character" },
        ]);
      }
      expect((await readUser(signedIn.userId)).name).toBe("Keep");
    });

    it("refuses an unknown field with 422 and changes nothing", async () => {
      const signedIn = await user({ name: "Keep" });
      const response = await patch(signedIn.cookie, {
        name: "New",
        role: "admin",
        workspaceId: signedIn.workspaceId,
        email: "x@example.test",
      });
      expect(response.status).toBe(422);
      expect(response.body.error.details.issues).toEqual(
        expect.arrayContaining([{ path: "role", message: "Unknown field" }]),
      );
      expect((await readUser(signedIn.userId)).name).toBe("Keep");
    });

    it("answers 401 without a session, before it looks at the body", async () => {
      const response = await patch(undefined, { name: "" });
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("unauthenticated");
    });

    it("answers 403 without the allowed Origin", async () => {
      const signedIn = await user();
      const response = await request(app.getHttpServer())
        .patch(ME)
        .set("Cookie", signedIn.cookie)
        .send({ name: "New" });
      expect(response.status).toBe(403);
    });

    it("answers 400 for a wrong content type and for malformed JSON", async () => {
      const signedIn = await user();
      const wrongType = await testRequest(app)
        .patch(ME)
        .set("Cookie", signedIn.cookie)
        .set("Content-Type", "text/plain")
        .send("name=New");
      expect(wrongType.status).toBe(400);
      const malformed = await testRequest(app)
        .patch(ME)
        .set("Cookie", signedIn.cookie)
        .set("Content-Type", "application/json")
        .send("{not json");
      expect(malformed.status).toBe(400);
      expect(malformed.body.error.code).toBe("bad_request");
    });

    it("writes only name and updated_at of the caller's user row", async () => {
      const signedIn = await user({ name: "Old" });
      const before = await readUser(signedIn.userId);
      clock.advance(60 * 1000);
      await patch(signedIn.cookie, { name: "New" });
      const after = await readUser(signedIn.userId);
      expect(after.name).toBe("New");
      expect(after.updatedAt).toEqual(clock.now());
      expect({ ...after, name: "", updatedAt: new Date(0) }).toEqual({
        ...before,
        name: "",
        updatedAt: new Date(0),
      });
      const db = drizzle({ client: database.pool });
      const member = (await db.select().from(members).where(eq(members.id, signedIn.userId)))[0];
      expect(member?.role).toBe("admin");
    });

    it("never changes another user, even with ids in the query or the body", async () => {
      const one = await user({ name: "One" });
      const two = await user({ name: "Two" });
      const response = await patch(
        one.cookie,
        { name: "Renamed" },
        `?workspaceId=${two.workspaceId}&userId=${two.userId}`,
      );
      expect(response.status).toBe(200);
      expect((await readUser(one.userId)).name).toBe("Renamed");
      expect((await readUser(two.userId)).name).toBe("Two");

      const sameWorkspace = await user({ workspaceId: one.workspaceId, name: "Colleague" });
      await patch(one.cookie, { name: "Again" });
      expect((await readUser(sameWorkspace.userId)).name).toBe("Colleague");
    });

    it("never returns a token or a hash", async () => {
      const signedIn = await user();
      const response = await patch(signedIn.cookie, { name: "New" });
      const everything = JSON.stringify(response.body) + JSON.stringify(response.headers);
      expect(everything).not.toContain(signedIn.token);
      expect(everything).not.toContain(hashToken(signedIn.token));
      expect(response.headers["set-cookie"]).toBeUndefined();
    });
  });
});
