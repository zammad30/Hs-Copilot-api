import { randomBytes, randomUUID } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Pool } from "pg";
import request from "supertest";
import { hashToken } from "../src/common/tokens/opaque-token.js";
import { workspaceResponseSchema } from "../src/modules/workspaces/workspaces.schemas.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser, SignedInUserOptions } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const WORKSPACE = "/api/v1/workspace";
const ME = "/api/v1/me";
const INVITE = "/api/v1/members/invite";
const ACCEPT = "/api/v1/auth/accept-invite";
const START = "2026-03-01T12:00:00.000Z";
const LATER = "2026-03-01T13:00:00.000Z";
const DAY_MS = 24 * 3600 * 1000;

interface WorkspaceDbRow {
  id: string;
  name: string;
  default_jurisdiction: string;
  plan: string;
  created_at: Date;
  updated_at: Date;
}

describe("PATCH /workspace (e2e)", () => {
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
    admin = await user({ role: "admin", workspaceName: "Acme", email: "mina@example.test" });
    reviewer = await user({ role: "reviewer", workspaceId: admin.workspaceId });
    analyst = await user({ role: "analyst", workspaceId: admin.workspaceId });
    await setPlan(admin.workspaceId, "team");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function user(options: SignedInUserOptions = {}): Promise<SignedInUser> {
    return createSignedInUser(database, { now: clock.now(), ...options });
  }

  async function setPlan(workspaceId: string, plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $1 WHERE id = $2", [plan, workspaceId]);
  }

  // null means no cookie at all (undefined would pick the default admin cookie).
  function patch(body: unknown, cookie: string | null = admin.cookie): request.Test {
    const call = testRequest(app)
      .patch(WORKSPACE)
      .send(body as object);
    return cookie === null ? call : call.set("Cookie", cookie);
  }

  async function rowOf(workspaceId: string): Promise<WorkspaceDbRow> {
    const result = await database.pool.query<WorkspaceDbRow>(
      "SELECT * FROM workspaces WHERE id = $1",
      [workspaceId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error("workspace row is missing");
    }
    return row;
  }

  describe("success", () => {
    it("renames the workspace and returns the full Workspace, the same body as GET", async () => {
      const response = await patch({ name: "Renamed" });

      expect(response.status).toBe(200);
      expect(response.body.name).toBe("Renamed");
      expect(response.body.defaultJurisdiction).toBe("US_HTS");
      expect(response.body.plan).toBe("team");
      expect(workspaceResponseSchema.safeParse(response.body).success).toBe(true);
      const read = await testRequest(app).get(WORKSPACE).set("Cookie", admin.cookie);
      expect(response.body).toEqual(read.body);
      expect(response.headers["cache-control"]).toBe("no-store");
    });

    it("changes the default destination", async () => {
      const response = await patch({ defaultJurisdiction: "UK_UKGT" });
      expect(response.status).toBe(200);
      expect(response.body.defaultJurisdiction).toBe("UK_UKGT");
      expect(response.body.name).toBe("Acme");
      expect((await rowOf(admin.workspaceId)).default_jurisdiction).toBe("UK_UKGT");
    });

    it("changes both at once", async () => {
      const response = await patch({ name: "Both", defaultJurisdiction: "AU_WT" });
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ name: "Both", defaultJurisdiction: "AU_WT" });
    });

    it("trims the name, and accepts 80 characters", async () => {
      const trimmed = await patch({ name: "  Padded name \n" });
      expect(trimmed.body.name).toBe("Padded name");
      expect((await rowOf(admin.workspaceId)).name).toBe("Padded name");

      const longest = await patch({ name: "a".repeat(80) });
      expect(longest.status).toBe(200);
      expect(longest.body.name).toHaveLength(80);
    });

    it("keeps the usage and the limits in the answer", async () => {
      await database.pool.query(
        "INSERT INTO usage_counters (workspace_id, period_key, classifications_used) VALUES ($1, '2026-03', 9)",
        [admin.workspaceId],
      );
      const response = await patch({ name: "Renamed" });
      expect(response.body.usage).toEqual({
        classificationsUsed: 9,
        batchUploadsUsed: 0,
        seatsUsed: 3,
        periodEnd: "2026-04-01T00:00:00.000Z",
      });
      expect(response.body.limits.seats).toBe(5);
    });

    it("changes updated_at to the clock time, and never the plan, id or created_at", async () => {
      const before = await rowOf(admin.workspaceId);
      clock.set(new Date(LATER));
      const response = await patch({ name: "Later" });

      expect(response.status).toBe(200);
      const after = await rowOf(admin.workspaceId);
      // The time comes from the Clock. The test helper leaves the first value to
      // the database default, so only the exact new time is asserted.
      expect(after.updated_at).toEqual(new Date(LATER));
      expect(after.updated_at).not.toEqual(before.updated_at);
      expect(after.plan).toBe("team");
      expect(after.id).toBe(before.id);
      expect(after.created_at).toEqual(before.created_at);
    });

    it("shows the new name in GET /me at once, for every member", async () => {
      await patch({ name: "Brand new" });
      for (const signedIn of [admin, reviewer, analyst]) {
        const me = await testRequest(app).get(ME).set("Cookie", signedIn.cookie);
        expect(me.body.workspaces).toEqual([
          { id: admin.workspaceId, name: "Brand new", role: signedIn.role },
        ]);
      }
    });

    it("leaves another workspace untouched", async () => {
      const other = await user({ workspaceName: "Other" });
      const before = await rowOf(other.workspaceId);

      await patch({ name: "Mine", defaultJurisdiction: "CA_CCT" });

      expect(await rowOf(other.workspaceId)).toEqual(before);
    });

    it("takes the workspace from the session, not from a query", async () => {
      const other = await user({ workspaceName: "Other" });
      const response = await testRequest(app)
        .patch(`${WORKSPACE}?workspaceId=${other.workspaceId}`)
        .set("Cookie", admin.cookie)
        .send({ name: "Mine" });
      expect(response.status).toBe(200);
      expect((await rowOf(other.workspaceId)).name).toBe("Other");
      expect((await rowOf(admin.workspaceId)).name).toBe("Mine");
    });
  });

  describe("empty body", () => {
    it("is a 200 no-op: nothing is written and updated_at does not change", async () => {
      const before = await rowOf(admin.workspaceId);
      clock.set(new Date(LATER));

      const response = await patch({});

      expect(response.status).toBe(200);
      expect(response.body.name).toBe("Acme");
      expect(await rowOf(admin.workspaceId)).toEqual(before);
    });
  });

  describe("validation", () => {
    async function expectIssue(body: unknown, path: string, message?: string) {
      const before = await rowOf(admin.workspaceId);
      const response = await patch(body);
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("validation_error");
      const issues: { path: string; message: string }[] = response.body.error.details.issues;
      expect(issues.some((issue) => issue.path === path)).toBe(true);
      if (message !== undefined) {
        expect(issues.find((issue) => issue.path === path)?.message).toBe(message);
      }
      expect(await rowOf(admin.workspaceId)).toEqual(before);
    }

    it.each(["plan", "id", "workspaceId", "createdAt", "limits", "usage"])(
      "refuses the unknown field %s",
      async (field) => {
        await expectIssue({ name: "Ok", [field]: "team" }, field, "Unknown field");
      },
    );

    it("refuses a plan change and does not apply the valid fields next to it", async () => {
      await expectIssue({ name: "Changed", plan: "free" }, "plan", "Unknown field");
      expect((await rowOf(admin.workspaceId)).plan).toBe("team");
    });

    it("refuses an empty name, a blank name and 81 characters", async () => {
      await expectIssue({ name: "" }, "name");
      await expectIssue({ name: "   " }, "name");
      await expectIssue({ name: "a".repeat(81) }, "name");
    });

    it("refuses a NUL character", async () => {
      await expectIssue({ name: "bad\u0000name" }, "name", "Invalid character");
    });

    it("refuses a bad destination", async () => {
      await expectIssue({ defaultJurisdiction: "XX_NONE" }, "defaultJurisdiction");
      await expectIssue({ defaultJurisdiction: "us_hts" }, "defaultJurisdiction");
      await expectIssue({ defaultJurisdiction: null }, "defaultJurisdiction");
    });

    it("refuses a name that is not text", async () => {
      await expectIssue({ name: 5 }, "name");
    });

    // An array reaches the schema and is 422. The global JSON parser is strict, so
    // a top-level string, number, boolean or null never reaches it: that is the
    // existing 400 bad_request of every route (contract, Conventions).
    it.each([
      ["[]", 422, "validation_error"],
      ['"text"', 400, "bad_request"],
      ["null", 400, "bad_request"],
      ["7", 400, "bad_request"],
      ["true", 400, "bad_request"],
    ])("answers the JSON body %s with %i %s", async (json, status, code) => {
      const response = await testRequest(app)
        .patch(WORKSPACE)
        .set("Cookie", admin.cookie)
        .set("Content-Type", "application/json")
        .send(json);
      expect(response.status).toBe(status);
      expect(response.body.error.code).toBe(code);
      expect((await rowOf(admin.workspaceId)).name).toBe("Acme");
    });
  });

  describe("access", () => {
    it("answers 401 without a session, with a bad cookie and after sign-out", async () => {
      for (const cookie of [null, "hs_session=short", `hs_session=${"A".repeat(43)}`]) {
        const response = await patch({ name: "X" }, cookie);
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe("unauthenticated");
      }
      await testRequest(app).post("/api/v1/auth/sign-out").set("Cookie", admin.cookie);
      expect((await patch({ name: "X" })).status).toBe(401);
      expect((await rowOf(admin.workspaceId)).name).toBe("Acme");
    });

    it("answers 403 to a reviewer and an analyst, before it validates the body", async () => {
      for (const signedIn of [reviewer, analyst]) {
        for (const body of [{ name: "Hijack" }, {}, { plan: "free" }]) {
          const response = await patch(body, signedIn.cookie);
          expect(response.status).toBe(403);
          expect(response.body.error.code).toBe("forbidden");
        }
      }
      expect((await rowOf(admin.workspaceId)).name).toBe("Acme");
    });

    it("answers 403 to a missing, other or null Origin", async () => {
      for (const origin of [undefined, "https://evil.example.test", "null"]) {
        const call = request(app.getHttpServer())
          .patch(WORKSPACE)
          .set("Cookie", admin.cookie)
          .send({ name: "Hijack" });
        const response = await (origin === undefined ? call : call.set("Origin", origin));
        expect(response.status).toBe(403);
        expect(response.body.error.code).toBe("forbidden");
      }
      expect((await rowOf(admin.workspaceId)).name).toBe("Acme");
    });

    it("answers 400 to a wrong content type and to malformed JSON", async () => {
      const text = await testRequest(app)
        .patch(WORKSPACE)
        .set("Cookie", admin.cookie)
        .set("Content-Type", "text/plain")
        .send("name=x");
      expect(text.status).toBe(400);
      expect(text.body.error.code).toBe("bad_request");

      const broken = await testRequest(app)
        .patch(WORKSPACE)
        .set("Cookie", admin.cookie)
        .set("Content-Type", "application/json")
        .send("{ not json");
      expect(broken.status).toBe(400);
      expect(broken.body.error.code).toBe("bad_request");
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

    async function lockWaiters(): Promise<number> {
      const result = await control.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      return result.rows[0]?.waiting ?? 0;
    }

    // The statement a PATCH /workspace runs, or an invite's workspace lock: both
    // take FOR NO KEY UPDATE on the row (an update of non-key columns does).
    const HOLD_LIKE_PATCH = "UPDATE workspaces SET name = name WHERE id = $1";

    async function addInvite(email: string): Promise<string> {
      const token = randomBytes(32).toString("base64url");
      await database.pool.query(
        `INSERT INTO members (id, workspace_id, email, role, status, invite_token_hash, invite_expires_at, last_active_at, created_at)
         VALUES ($1, $2, $3, 'analyst', 'invited', $4, $5, NULL, $6)`,
        [
          randomUUID(),
          admin.workspaceId,
          email,
          hashToken(token),
          new Date(clock.now().getTime() + 7 * DAY_MS),
          clock.now(),
        ],
      );
      return token;
    }

    it("queues PATCH /workspace and an invite on the workspace row, with no deadlock", async () => {
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM workspaces WHERE id = $1 FOR NO KEY UPDATE", [
          admin.workspaceId,
        ]);

        const renamed = patch({ name: "While locked" });
        const invited = testRequest(app)
          .post(INVITE)
          .set("Cookie", admin.cookie)
          .send({ email: "queued@example.test", role: "analyst" });
        const both = Promise.all([renamed, invited]);

        // Both requests wait for the lock the test holds, so they overlap for sure.
        await waitForLockWaiters(2);
        await blocker.query("ROLLBACK");
        const [patchResponse, inviteResponse] = await both;

        expect(patchResponse.status).toBe(200);
        expect(patchResponse.body.name).toBe("While locked");
        expect(inviteResponse.status).toBe(201);
        expect((await rowOf(admin.workspaceId)).name).toBe("While locked");
        const invites = await database.pool.query(
          "SELECT 1 FROM members WHERE email = 'queued@example.test' AND status = 'invited'",
        );
        expect(invites.rowCount).toBe(1);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    });

    it("does not make an accept-invite wait for a PATCH /workspace (KEY SHARE is compatible)", async () => {
      const token = await addInvite("joiner@example.test");
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query(HOLD_LIKE_PATCH, [admin.workspaceId]);

        const accepted = await testRequest(app)
          .post(ACCEPT)
          .send({ token, name: "Joiner", password: "a long enough password" });

        // The PATCH is still held, and nothing waits for it.
        expect(await lockWaiters()).toBe(0);
        expect(accepted.status).toBe(201);
        expect(accepted.body.session.workspaceId).toBe(admin.workspaceId);
        const member = await database.pool.query<{ status: string }>(
          "SELECT status FROM members WHERE email = 'joiner@example.test'",
        );
        expect(member.rows[0]?.status).toBe("active");
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    });

    it("lets an invite see a plan changed by SQL: it waits for the lock, then uses the new plan", async () => {
      // Team plan, 3 active members: one more seat is free until the plan changes.
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("UPDATE workspaces SET plan = 'free' WHERE id = $1", [
          admin.workspaceId,
        ]);

        const invited = testRequest(app)
          .post(INVITE)
          .set("Cookie", admin.cookie)
          .send({ email: "late@example.test", role: "analyst" });
        const response = Promise.resolve(invited);
        await waitForLockWaiters(1);
        await blocker.query("COMMIT");
        const result = await response;

        expect(result.status).toBe(403);
        expect(result.body.error.details).toEqual({ reason: "seats", limit: 1, used: 3 });
        const rows = await database.pool.query(
          "SELECT 1 FROM members WHERE email = 'late@example.test'",
        );
        expect(rows.rowCount).toBe(0);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    });
  });
});
