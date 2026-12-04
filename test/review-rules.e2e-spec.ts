import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const RULES = "/api/v1/review-rules";
const START = "2026-03-01T12:00:00.000Z";
const LATER = "2026-03-01T13:00:00.000Z";

const DEFAULTS = {
  highlightAbove: 90,
  requireReviewBelow: 80,
  requireClarifyingQuestion: true,
  requireOverrideReason: true,
  secondApproverChapters: [],
};
const NEW_RULES = {
  highlightAbove: 95.5,
  requireReviewBelow: 60,
  requireClarifyingQuestion: false,
  requireOverrideReason: false,
  secondApproverChapters: ["85", "01"],
};

describe("GET and PUT /review-rules (e2e)", () => {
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
    admin = await createSignedInUser(database, { now, role: "admin" });
    reviewer = await createSignedInUser(database, {
      now,
      role: "reviewer",
      workspaceId: admin.workspaceId,
    });
    analyst = await createSignedInUser(database, {
      now,
      role: "analyst",
      workspaceId: admin.workspaceId,
    });
    await addRules(admin.workspaceId);
    await setPlan(admin.workspaceId, "team");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function addRules(workspaceId: string): Promise<void> {
    await database.pool.query(
      "INSERT INTO review_rules (workspace_id, created_at, updated_at) VALUES ($1, $2, $2)",
      [workspaceId, clock.now()],
    );
  }

  async function setPlan(workspaceId: string, plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $1 WHERE id = $2", [plan, workspaceId]);
  }

  async function rowOf(workspaceId: string) {
    const result = await database.pool.query("SELECT * FROM review_rules WHERE workspace_id = $1", [
      workspaceId,
    ]);
    return result.rows[0];
  }

  // null means no cookie at all.
  function put(body: unknown, cookie: string | null = admin.cookie): request.Test {
    const call = testRequest(app)
      .put(RULES)
      .send(body as object);
    return cookie === null ? call : call.set("Cookie", cookie);
  }

  describe("GET", () => {
    it("returns the defaults of a new workspace to every role, with no-store", async () => {
      for (const signedIn of [admin, reviewer, analyst]) {
        const response = await testRequest(app).get(RULES).set("Cookie", signedIn.cookie);
        expect(response.status).toBe(200);
        expect(response.body).toEqual(DEFAULTS);
        expect(response.headers["cache-control"]).toBe("no-store");
      }
    });

    it("answers 401 without a session", async () => {
      const response = await testRequest(app).get(RULES);
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("unauthenticated");
    });

    it("shows each workspace only its own rules", async () => {
      const other = await createSignedInUser(database, { now: clock.now() });
      await addRules(other.workspaceId);
      await put(NEW_RULES);

      const mine = await testRequest(app).get(RULES).set("Cookie", admin.cookie);
      const theirs = await testRequest(app).get(RULES).set("Cookie", other.cookie);

      expect(mine.body).toEqual(NEW_RULES);
      expect(theirs.body).toEqual(DEFAULTS);
    });
  });

  describe("PUT", () => {
    it("replaces every field, returns them, and sets updated_at from the clock", async () => {
      clock.set(new Date(LATER));

      const response = await put(NEW_RULES);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(NEW_RULES);
      const row = await rowOf(admin.workspaceId);
      expect(row.second_approver_chapters).toEqual(["85", "01"]);
      expect(row.highlight_above).toBe(95.5);
      expect(row.updated_at).toEqual(new Date(LATER));
      const read = await testRequest(app).get(RULES).set("Cookie", reviewer.cookie);
      expect(read.body).toEqual(NEW_RULES);
    });

    it("accepts the edges: 0, 100, equal thresholds, and no chapters on a free plan", async () => {
      await setPlan(admin.workspaceId, "free");
      const edges = {
        ...DEFAULTS,
        highlightAbove: 100,
        requireReviewBelow: 100,
        requireOverrideReason: false,
      };
      expect((await put(edges)).status).toBe(200);
      expect((await put({ ...edges, highlightAbove: 0, requireReviewBelow: 0 })).status).toBe(200);
    });

    it("leaves another workspace untouched", async () => {
      const other = await createSignedInUser(database, { now: clock.now() });
      await addRules(other.workspaceId);
      const before = await rowOf(other.workspaceId);
      await put(NEW_RULES);
      expect(await rowOf(other.workspaceId)).toEqual(before);
    });

    it.each([
      [
        "a missing field",
        { ...NEW_RULES, requireOverrideReason: undefined },
        "requireOverrideReason",
      ],
      ["an unknown field (plan)", { ...NEW_RULES, plan: "team" }, "plan"],
      ["a threshold above 100", { ...NEW_RULES, highlightAbove: 101 }, "highlightAbove"],
      ["a negative threshold", { ...NEW_RULES, requireReviewBelow: -0.5 }, "requireReviewBelow"],
      [
        "requireReviewBelow above highlightAbove",
        { ...NEW_RULES, highlightAbove: 50, requireReviewBelow: 60 },
        "requireReviewBelow",
      ],
      [
        "a duplicate chapter",
        { ...NEW_RULES, secondApproverChapters: ["85", "85"] },
        "secondApproverChapters",
      ],
      ["chapter 98", { ...NEW_RULES, secondApproverChapters: ["98"] }, "secondApproverChapters.0"],
      ["chapter 00", { ...NEW_RULES, secondApproverChapters: ["00"] }, "secondApproverChapters.0"],
      [
        "a one digit chapter",
        { ...NEW_RULES, secondApproverChapters: ["8"] },
        "secondApproverChapters.0",
      ],
    ])("refuses %s with 422 and changes nothing", async (_name, body, path) => {
      const before = await rowOf(admin.workspaceId);
      const response = await put(body);
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("validation_error");
      expect(
        response.body.error.details.issues.some((issue: { path: string }) => issue.path === path),
      ).toBe(true);
      expect(await rowOf(admin.workspaceId)).toEqual(before);
    });

    it("answers 422 before the plan gate: invalid values on a free plan are not a 403", async () => {
      await setPlan(admin.workspaceId, "free");
      const response = await put({ ...NEW_RULES, highlightAbove: 500 });
      expect(response.status).toBe(422);
    });

    it.each(["free", "solo"])(
      "refuses chapters on the %s plan with 403 plan_limit_reached (feature, 0, 0)",
      async (plan) => {
        await setPlan(admin.workspaceId, plan);
        const before = await rowOf(admin.workspaceId);

        const response = await put(NEW_RULES);

        expect(response.status).toBe(403);
        expect(response.body.error).toEqual({
          code: "plan_limit_reached",
          message: "Plan limit reached",
          details: { reason: "feature", limit: 0, used: 0 },
        });
        expect(await rowOf(admin.workspaceId)).toEqual(before);
      },
    );

    it("answers 401 without a session, 403 to a reviewer and an analyst (before the body is checked)", async () => {
      expect((await put(NEW_RULES, null)).status).toBe(401);
      for (const signedIn of [reviewer, analyst]) {
        for (const body of [NEW_RULES, { nonsense: true }]) {
          const response = await put(body, signedIn.cookie);
          expect(response.status).toBe(403);
          expect(response.body.error.code).toBe("forbidden");
        }
      }
      expect(await rowOf(admin.workspaceId)).toMatchObject({ highlight_above: 90 });
    });

    it("answers 403 to a missing Origin and 400 to a wrong content type", async () => {
      const noOrigin = await request(app.getHttpServer())
        .put(RULES)
        .set("Cookie", admin.cookie)
        .send(NEW_RULES);
      expect(noOrigin.status).toBe(403);

      const text = await testRequest(app)
        .put(RULES)
        .set("Cookie", admin.cookie)
        .set("Content-Type", "text/plain")
        .send("x");
      expect(text.status).toBe(400);
    });
  });
});
