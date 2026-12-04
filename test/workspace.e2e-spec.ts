import type { NestExpressApplication } from "@nestjs/platform-express";
import { workspaceResponseSchema } from "../src/modules/workspaces/workspaces.schemas.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createInvitedMember, createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser, SignedInUserOptions } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const WORKSPACE = "/api/v1/workspace";
const INVITE = "/api/v1/members/invite";
const START = "2026-03-01T12:00:00.000Z";
const DAY_MS = 24 * 3600 * 1000;

const LIMITS = {
  free: {
    classifications: { limit: 5, period: "lifetime" },
    seats: 1,
    batch: { uploadsPerMonth: 0, maxRows: 0 },
    secondApprover: false,
    auditRetentionDays: 30,
  },
  solo: {
    classifications: { limit: 500, period: "month" },
    seats: 1,
    batch: { uploadsPerMonth: 3, maxRows: 50 },
    secondApprover: false,
    auditRetentionDays: 365,
  },
  team: {
    classifications: { limit: 1300, period: "month" },
    seats: 5,
    batch: { uploadsPerMonth: 10, maxRows: 500 },
    secondApprover: true,
    auditRetentionDays: 730,
  },
} as const;

describe("GET /workspace (e2e)", () => {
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

  function get(signedIn: Pick<SignedInUser, "cookie">, query = "") {
    return testRequest(app).get(`${WORKSPACE}${query}`).set("Cookie", signedIn.cookie);
  }

  async function setPlan(workspaceId: string, plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $1 WHERE id = $2", [plan, workspaceId]);
  }

  async function setCounter(
    workspaceId: string,
    periodKey: string,
    classificationsUsed: number,
    batchUploadsUsed = 0,
  ): Promise<void> {
    await database.pool.query(
      "INSERT INTO usage_counters (workspace_id, period_key, classifications_used, batch_uploads_used) VALUES ($1, $2, $3, $4)",
      [workspaceId, periodKey, classificationsUsed, batchUploadsUsed],
    );
  }

  describe("success", () => {
    it("returns the Workspace for a free workspace: lifetime plan, no periodEnd", async () => {
      const admin = await user({ workspaceName: "Acme" });

      const response = await get(admin);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: admin.workspaceId,
        name: "Acme",
        defaultJurisdiction: "US_HTS",
        plan: "free",
        limits: LIMITS.free,
        usage: { classificationsUsed: 0, batchUploadsUsed: 0, seatsUsed: 1 },
      });
      expect("periodEnd" in response.body.usage).toBe(false);
    });

    it.each(["solo", "team"] as const)(
      "returns the %s workspace with its limits and a periodEnd",
      async (plan) => {
        const admin = await user({ workspaceName: "Acme" });
        await setPlan(admin.workspaceId, plan);

        const response = await get(admin);

        expect(response.status).toBe(200);
        expect(response.body.plan).toBe(plan);
        expect(response.body.limits).toEqual(LIMITS[plan]);
        expect(response.body.usage).toEqual({
          classificationsUsed: 0,
          batchUploadsUsed: 0,
          seatsUsed: 1,
          periodEnd: "2026-04-01T00:00:00.000Z",
        });
      },
    );

    it("returns the default destination of the workspace", async () => {
      const admin = await user();
      await database.pool.query(
        "UPDATE workspaces SET default_jurisdiction = 'TR_GTIP' WHERE id = $1",
        [admin.workspaceId],
      );
      expect((await get(admin)).body.defaultJurisdiction).toBe("TR_GTIP");
    });

    it("parses with the strict response schema, for every plan", async () => {
      const admin = await user();
      for (const plan of ["free", "solo", "team"]) {
        await setPlan(admin.workspaceId, plan);
        const response = await get(admin);
        expect(workspaceResponseSchema.safeParse(response.body).success).toBe(true);
      }
    });

    it("keeps Cache-Control no-store and sends X-Request-Id", async () => {
      const admin = await user();
      const response = await get(admin);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["x-request-id"]).toBeDefined();
    });

    it("answers every signed-in role with the same body", async () => {
      const admin = await user({ role: "admin" });
      const reviewer = await user({ role: "reviewer", workspaceId: admin.workspaceId });
      const analyst = await user({ role: "analyst", workspaceId: admin.workspaceId });
      const bodies = [];
      for (const signedIn of [admin, reviewer, analyst]) {
        const response = await get(signedIn);
        expect(response.status).toBe(200);
        bodies.push(response.body);
      }
      expect(bodies[1]).toEqual(bodies[0]);
      expect(bodies[2]).toEqual(bodies[0]);
      expect(bodies[0].usage.seatsUsed).toBe(3);
    });

    it("ignores a workspaceId in the query: the workspace comes from the session", async () => {
      const mine = await user({ workspaceName: "Mine" });
      const other = await user({ workspaceName: "Other" });
      const response = await get(mine, `?workspaceId=${other.workspaceId}&id=${other.workspaceId}`);
      expect(response.status).toBe(200);
      expect(response.body.id).toBe(mine.workspaceId);
      expect(response.body.name).toBe("Mine");
    });
  });

  describe("unauthenticated", () => {
    it("answers 401 without a session, with a bad cookie and with an unknown token", async () => {
      await user();
      for (const cookie of [undefined, "hs_session=short", `hs_session=${"A".repeat(43)}`]) {
        const call = testRequest(app).get(WORKSPACE);
        const response = await (cookie === undefined ? call : call.set("Cookie", cookie));
        expect(response.status).toBe(401);
        expect(response.body.error.code).toBe("unauthenticated");
      }
    });
  });

  describe("usage rows are read per plan", () => {
    it("reads no counters as zeros on every plan", async () => {
      const admin = await user();
      for (const plan of ["free", "solo", "team"]) {
        await setPlan(admin.workspaceId, plan);
        const { classificationsUsed, batchUploadsUsed } = (await get(admin)).body.usage;
        expect([plan, classificationsUsed, batchUploadsUsed]).toEqual([plan, 0, 0]);
      }
    });

    it("a free workspace reads the lifetime row and ignores the month row", async () => {
      const admin = await user();
      await setCounter(admin.workspaceId, "lifetime", 3, 0);
      await setCounter(admin.workspaceId, "2026-03", 99, 9);

      const { usage } = (await get(admin)).body;

      expect(usage.classificationsUsed).toBe(3);
      expect(usage.batchUploadsUsed).toBe(0);
    });

    it.each(["solo", "team"])(
      "a %s workspace reads this month's row and ignores the lifetime row",
      async (plan) => {
        const admin = await user();
        await setPlan(admin.workspaceId, plan);
        await setCounter(admin.workspaceId, "lifetime", 77, 7);
        await setCounter(admin.workspaceId, "2026-03", 12, 2);
        await setCounter(admin.workspaceId, "2026-02", 40, 4);

        const { usage } = (await get(admin)).body;

        expect(usage.classificationsUsed).toBe(12);
        expect(usage.batchUploadsUsed).toBe(2);
      },
    );

    it("a plan change by SQL makes the same workspace read the other row", async () => {
      const admin = await user();
      await setCounter(admin.workspaceId, "lifetime", 5, 0);
      await setCounter(admin.workspaceId, "2026-03", 2, 1);

      await setPlan(admin.workspaceId, "team");
      expect((await get(admin)).body.usage).toMatchObject({
        classificationsUsed: 2,
        batchUploadsUsed: 1,
      });

      await setPlan(admin.workspaceId, "free");
      expect((await get(admin)).body.usage).toEqual({
        classificationsUsed: 5,
        batchUploadsUsed: 0,
        seatsUsed: 1,
      });
    });

    it("a downgrade can show used above the limit and the new limits", async () => {
      const admin = await user();
      await setPlan(admin.workspaceId, "team");
      await setCounter(admin.workspaceId, "lifetime", 60, 0);
      await setCounter(admin.workspaceId, "2026-03", 60, 0);

      await setPlan(admin.workspaceId, "free");
      const { body } = await get(admin);

      expect(body.limits.classifications).toEqual({ limit: 5, period: "lifetime" });
      expect(body.usage.classificationsUsed).toBe(60);
    });

    it("moves to the next month's row at the first instant of the month (UTC)", async () => {
      clock.set(new Date("2026-03-31T23:59:59.999Z"));
      const admin = await user();
      await setPlan(admin.workspaceId, "team");
      await setCounter(admin.workspaceId, "2026-03", 8, 0);
      await setCounter(admin.workspaceId, "2026-04", 1, 0);

      const before = (await get(admin)).body.usage;
      expect(before.classificationsUsed).toBe(8);
      expect(before.periodEnd).toBe("2026-04-01T00:00:00.000Z");

      clock.advance(1);
      const after = (await get(admin)).body.usage;
      expect(after.classificationsUsed).toBe(1);
      expect(after.periodEnd).toBe("2026-05-01T00:00:00.000Z");
    });

    it("rolls the periodEnd into the next year in December", async () => {
      clock.set(new Date("2026-12-15T10:00:00.000Z"));
      const admin = await user();
      await setPlan(admin.workspaceId, "solo");
      await setCounter(admin.workspaceId, "2026-12", 4, 0);

      const { usage } = (await get(admin)).body;

      expect(usage.classificationsUsed).toBe(4);
      expect(usage.periodEnd).toBe("2027-01-01T00:00:00.000Z");
    });
  });

  describe("seatsUsed", () => {
    it("counts active members and unexpired invites, and not expired invites", async () => {
      const admin = await user({ email: "admin@example.test" });
      await user({ workspaceId: admin.workspaceId, role: "reviewer" });
      await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "open@example.test",
        now: clock.now(),
      });
      const expired = await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "late@example.test",
        now: clock.now(),
      });
      await database.pool.query("UPDATE members SET invite_expires_at = $1 WHERE id = $2", [
        new Date(clock.now().getTime() - DAY_MS),
        expired.id,
      ]);

      expect((await get(admin)).body.usage.seatsUsed).toBe(3);
    });

    it("treats an invite that expires exactly now as expired", async () => {
      const admin = await user();
      const invite = await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "edge@example.test",
        now: clock.now(),
      });
      await database.pool.query("UPDATE members SET invite_expires_at = $1 WHERE id = $2", [
        clock.now(),
        invite.id,
      ]);

      expect((await get(admin)).body.usage.seatsUsed).toBe(1);
    });

    it("moves with the clock: an invite stops counting when it expires", async () => {
      const admin = await user();
      await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "open@example.test",
        now: clock.now(),
      });
      expect((await get(admin)).body.usage.seatsUsed).toBe(2);

      // The invite lasts 7 days. The request in between keeps the session alive.
      clock.advance(6 * DAY_MS);
      expect((await get(admin)).body.usage.seatsUsed).toBe(2);

      clock.advance(DAY_MS);
      expect((await get(admin)).body.usage.seatsUsed).toBe(1);
    });

    it("agrees with the invite seat check: a full team plan refuses with the same count", async () => {
      const admin = await user({ email: "admin@example.test" });
      await setPlan(admin.workspaceId, "team");
      for (const [index, role] of (["reviewer", "analyst", "analyst"] as const).entries()) {
        await user({
          workspaceId: admin.workspaceId,
          role,
          email: `member${index}@example.test`,
        });
      }
      await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "open@example.test",
        now: clock.now(),
      });

      const { usage, limits } = (await get(admin)).body;
      expect(usage.seatsUsed).toBe(5);
      expect(limits.seats).toBe(5);

      const refused = await testRequest(app)
        .post(INVITE)
        .set("Cookie", admin.cookie)
        .send({ email: "new@example.test", role: "analyst" });
      expect(refused.status).toBe(403);
      expect(refused.body.error.details).toEqual({
        reason: "seats",
        limit: limits.seats,
        used: usage.seatsUsed,
      });
    });

    it("agrees with the invite seat check when an invite has expired: a seat is free", async () => {
      const admin = await user({ email: "admin@example.test" });
      await setPlan(admin.workspaceId, "team");
      for (const [index, role] of (["reviewer", "analyst", "analyst"] as const).entries()) {
        await user({
          workspaceId: admin.workspaceId,
          role,
          email: `member${index}@example.test`,
        });
      }
      const stale = await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "stale@example.test",
        now: clock.now(),
      });
      await database.pool.query("UPDATE members SET invite_expires_at = $1 WHERE id = $2", [
        new Date(clock.now().getTime() - 1000),
        stale.id,
      ]);

      expect((await get(admin)).body.usage.seatsUsed).toBe(4);

      const created = await testRequest(app)
        .post(INVITE)
        .set("Cookie", admin.cookie)
        .send({ email: "new@example.test", role: "analyst" });
      expect(created.status).toBe(201);
      expect((await get(admin)).body.usage.seatsUsed).toBe(5);
    });
  });

  describe("workspace isolation", () => {
    it("shows two workspaces only their own name, plan, usage and seats", async () => {
      const first = await user({ workspaceName: "First" });
      const second = await user({ workspaceName: "Second" });
      await user({ workspaceId: second.workspaceId, role: "analyst" });
      await setPlan(second.workspaceId, "team");
      await setCounter(first.workspaceId, "lifetime", 4, 0);
      await setCounter(second.workspaceId, "2026-03", 21, 3);

      const a = (await get(first)).body;
      const b = (await get(second)).body;

      expect(a).toMatchObject({
        id: first.workspaceId,
        name: "First",
        plan: "free",
        usage: { classificationsUsed: 4, batchUploadsUsed: 0, seatsUsed: 1 },
      });
      expect(b).toMatchObject({
        id: second.workspaceId,
        name: "Second",
        plan: "team",
        usage: { classificationsUsed: 21, batchUploadsUsed: 3, seatsUsed: 2 },
      });
    });
  });

  describe("read only", () => {
    it("changes no row: the workspace, the counters and the members stay as they were", async () => {
      const admin = await user();
      await setPlan(admin.workspaceId, "team");
      await setCounter(admin.workspaceId, "2026-03", 6, 1);
      const snapshot = async () => ({
        workspaces: (await database.pool.query("SELECT * FROM workspaces ORDER BY id")).rows,
        counters: (await database.pool.query("SELECT * FROM usage_counters ORDER BY period_key"))
          .rows,
        members: (await database.pool.query("SELECT * FROM members ORDER BY id")).rows,
      });
      const before = await snapshot();

      expect((await get(admin)).status).toBe(200);
      expect((await get(admin)).status).toBe(200);

      expect(await snapshot()).toEqual(before);
    });

    it("keeps updated_at of the workspace", async () => {
      const admin = await user();
      const read = async () =>
        (
          await database.pool.query<{ updated_at: Date }>(
            "SELECT updated_at FROM workspaces WHERE id = $1",
            [admin.workspaceId],
          )
        ).rows[0]?.updated_at;
      const before = await read();

      await get(admin);

      expect(await read()).toEqual(before);
    });
  });
});
