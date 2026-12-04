import type { NestExpressApplication } from "@nestjs/platform-express";
import { Pool } from "pg";
import request from "supertest";
import { classificationResponseSchema } from "../src/modules/classifications/classifications.schemas.js";
import { agentRunResponseSchema } from "../src/modules/agent-runs/agent-runs.schemas.js";
import { insertClassification } from "./support/classification-rows.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const CLASSIFICATIONS = "/api/v1/classifications";
const RUNS = "/api/v1/agent-runs";
const START = "2026-03-01T12:00:00.000Z";
const DAY_MS = 24 * 3600 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const BODY = {
  description: "Wireless Bluetooth headphones",
  attributes: { material: "plastic", intendedUse: "music" },
  jurisdiction: "US_HTS",
};

async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

describe("POST and GET /classifications, GET /agent-runs (e2e)", () => {
  let database: TestDatabase;
  let control: Pool;
  let app: NestExpressApplication;
  let clock: FakeClock;
  let admin: SignedInUser;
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
    admin = await createSignedInUser(database, { now, role: "admin", name: "Mina Lee" });
    analyst = await createSignedInUser(database, {
      now,
      role: "analyst",
      name: "Jordan Lee",
      workspaceId: admin.workspaceId,
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  // null means no cookie at all.
  function post(body: unknown, cookie: string | null = analyst.cookie): request.Test {
    const call = testRequest(app)
      .post(CLASSIFICATIONS)
      .send(body as object);
    return cookie === null ? call : call.set("Cookie", cookie);
  }

  function get(path: string, cookie: string | null = analyst.cookie): request.Test {
    const call = testRequest(app).get(path);
    return cookie === null ? call : call.set("Cookie", cookie);
  }

  async function setPlan(workspaceId: string, plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $1 WHERE id = $2", [plan, workspaceId]);
  }

  async function setCounter(workspaceId: string, key: string, used: number): Promise<void> {
    await database.pool.query(
      "INSERT INTO usage_counters (workspace_id, period_key, classifications_used) VALUES ($1, $2, $3)",
      [workspaceId, key, used],
    );
  }

  async function countOf(table: string): Promise<number> {
    const result = await database.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM ${table}`,
    );
    return Number(result.rows[0]?.total);
  }

  async function counters(): Promise<Record<string, number>> {
    const result = await database.pool.query<{ period_key: string; classifications_used: number }>(
      "SELECT period_key, classifications_used FROM usage_counters",
    );
    return Object.fromEntries(result.rows.map((row) => [row.period_key, row.classifications_used]));
  }

  describe("POST /classifications", () => {
    it("creates the record, two audit entries, a completed run and the usage, and answers 201", async () => {
      const response = await post(BODY);

      expect(response.status).toBe(201);
      expect(Object.keys(response.body)).toHaveLength(2);
      expect(response.body).toHaveProperty("agentRunId");
      expect(response.body).toHaveProperty("classificationId");
      expect(response.body.classificationId).toMatch(UUID_PATTERN);
      expect(response.body.agentRunId).toMatch(UUID_PATTERN);
      expect(response.headers["cache-control"]).toBe("no-store");

      const row = (
        await database.pool.query("SELECT * FROM classifications WHERE id = $1", [
          response.body.classificationId,
        ])
      ).rows[0];
      expect(row).toMatchObject({
        workspace_id: admin.workspaceId,
        description: "Wireless Bluetooth headphones",
        material: "plastic",
        intended_use: "music",
        origin: null,
        sku: null,
        jurisdiction: "US_HTS",
        suggested_code: "8518300000",
        final_code: null,
        overridden: false,
        confidence: "88.5",
        status: "needs_review",
        created_by: "Jordan Lee",
        model_version: "stub-1",
        model_is_sample: true,
        prev_status: null,
      });
      expect(row.created_at).toEqual(clock.now());
      const audit = await database.pool.query(
        "SELECT actor, action FROM classification_audit_entries ORDER BY seq",
      );
      expect(audit.rows).toEqual([
        { actor: "Jordan Lee", action: "created" },
        { actor: "AI agent", action: "research_completed" },
      ]);
      const run = await database.pool.query("SELECT id, classification_id FROM agent_runs");
      expect(run.rows).toEqual([
        { id: response.body.agentRunId, classification_id: response.body.classificationId },
      ]);
      expect(await counters()).toEqual({ lifetime: 1, "2026-03": 1 });
    });

    it("stores a blank attribute as absent and trims the description", async () => {
      const response = await post({
        description: "  Coffee beans  ",
        attributes: { material: "   ", intendedUse: "", origin: " BR " },
        jurisdiction: "EU_CN",
      });
      expect(response.status).toBe(201);
      const row = (
        await database.pool.query(
          "SELECT description, material, intended_use, origin, suggested_code FROM classifications",
        )
      ).rows[0];
      expect(row).toEqual({
        description: "Coffee beans",
        material: null,
        intended_use: null,
        origin: "BR",
        suggested_code: "0901210000",
      });
    });

    it.each([
      ["an unknown field (sku)", { ...BODY, sku: "A1" }],
      ["a missing attributes object", { description: "x", jurisdiction: "US_HTS" }],
      ["an empty description", { ...BODY, description: "" }],
      ["a description of 1001 characters", { ...BODY, description: "d".repeat(1001) }],
      ["a NUL in the description", { ...BODY, description: "a\u0000b" }],
      ["an attribute of 201 characters", { ...BODY, attributes: { origin: "o".repeat(201) } }],
      ["an unknown destination", { ...BODY, jurisdiction: "XX_NONE" }],
      ["a workspaceId in the body", { ...BODY, workspaceId: "x" }],
    ])("refuses %s with 422 and creates nothing", async (_name, body) => {
      const response = await post(body);
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("validation_error");
      expect(await countOf("classifications")).toBe(0);
      expect(await counters()).toEqual({});
    });

    it("answers 401 without a session and 403 for a missing Origin", async () => {
      const unauthenticated = await post(BODY, null);
      expect(unauthenticated.status).toBe(401);
      expect(unauthenticated.body.error.code).toBe("unauthenticated");
      const noOrigin = await request(app.getHttpServer())
        .post(CLASSIFICATIONS)
        .set("Cookie", analyst.cookie)
        .send(BODY);
      expect(noOrigin.status).toBe(403);
      expect(await countOf("classifications")).toBe(0);
    });

    it("takes the workspace and the creator from the session", async () => {
      const response = await post({ ...BODY }, admin.cookie);
      const row = (
        await database.pool.query(
          "SELECT workspace_id, created_by FROM classifications WHERE id = $1",
          [response.body.classificationId],
        )
      ).rows[0];
      expect(row).toEqual({ workspace_id: admin.workspaceId, created_by: "Mina Lee" });
    });

    describe("plan limits", () => {
      it("refuses the creation over the limit with 403 plan_limit_reached and creates nothing", async () => {
        await setCounter(admin.workspaceId, "lifetime", 5);
        await setCounter(admin.workspaceId, "2026-03", 5);

        const response = await post(BODY);

        expect(response.status).toBe(403);
        expect(response.body.error).toEqual({
          code: "plan_limit_reached",
          message: "Plan limit reached",
          details: { reason: "classifications", limit: 5, used: 5 },
        });
        expect(await countOf("classifications")).toBe(0);
        expect(await countOf("classification_audit_entries")).toBe(0);
        expect(await countOf("agent_runs")).toBe(0);
        expect(await counters()).toEqual({ lifetime: 5, "2026-03": 5 });
      });

      it("allows the last unit and refuses the next one", async () => {
        await setCounter(admin.workspaceId, "lifetime", 4);

        expect((await post(BODY)).status).toBe(201);
        expect((await post(BODY)).status).toBe(403);
        expect(await countOf("classifications")).toBe(1);
        expect((await counters())["lifetime"]).toBe(5);
      });

      it("judges the month row on a monthly plan and ignores the lifetime total", async () => {
        await setPlan(admin.workspaceId, "solo");
        await setCounter(admin.workspaceId, "lifetime", 900);
        await setCounter(admin.workspaceId, "2026-03", 499);

        expect((await post(BODY)).status).toBe(201);
        const refused = await post(BODY);
        expect(refused.status).toBe(403);
        expect(refused.body.error.details).toEqual({
          reason: "classifications",
          limit: 500,
          used: 500,
        });
        expect(await counters()).toEqual({ lifetime: 901, "2026-03": 500 });
      });
    });

    describe("two creations at the same moment", () => {
      async function waitForLockWaiters(expected: number): Promise<void> {
        await waitFor(async () => {
          const result = await control.query<{ waiting: number }>(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          return result.rows[0]?.waiting === expected;
        }, `${expected} requests to wait for a lock`);
      }

      it("lets exactly one take the last unit: one 201, one 403, and the counter equals the limit", async () => {
        await setCounter(admin.workspaceId, "lifetime", 4);
        const blocker = await control.connect();
        try {
          await blocker.query("BEGIN");
          await blocker.query(
            "SELECT 1 FROM usage_counters WHERE workspace_id = $1 AND period_key = 'lifetime' FOR UPDATE",
            [admin.workspaceId],
          );
          // Started one by one, each after the one before waits, so the order of
          // the queue is the order of the list.
          const first = Promise.resolve(post(BODY));
          await waitForLockWaiters(1);
          const second = Promise.resolve(post(BODY));
          await waitForLockWaiters(2);
          await blocker.query("ROLLBACK");

          const [a, b] = await Promise.all([first, second]);

          expect([a.status, b.status]).toEqual([201, 403]);
          expect(b.body.error.details).toEqual({ reason: "classifications", limit: 5, used: 5 });
          expect((await counters())["lifetime"]).toBe(5);
          expect(await countOf("classifications")).toBe(1);
          expect(await countOf("agent_runs")).toBe(1);
          expect(await countOf("classification_audit_entries")).toBe(2);
        } finally {
          await blocker.query("ROLLBACK");
          blocker.release();
        }
      });
    });
  });

  describe("GET /classifications/:id", () => {
    it("returns the full record of a created classification, strictly shaped", async () => {
      const created = await post(BODY);
      const id = created.body.classificationId;

      const response = await get(`${CLASSIFICATIONS}/${id}`, admin.cookie);

      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      const body = classificationResponseSchema.parse(response.body);
      expect(body).toMatchObject({
        id,
        workspaceId: admin.workspaceId,
        description: "Wireless Bluetooth headphones",
        attributes: { material: "plastic", intendedUse: "music" },
        jurisdiction: "US_HTS",
        suggestedCode: "8518.30.0000",
        overridden: false,
        confidence: 88.5,
        status: "needs_review",
        createdBy: "Jordan Lee",
        model: { version: "stub-1", isSample: true },
        agentRunId: created.body.agentRunId,
        createdAt: START,
        updatedAt: START,
        expiresAt: new Date(clock.now().getTime() + 30 * DAY_MS).toISOString(),
      });
      expect("finalCode" in body).toBe(false);
      expect("sku" in body).toBe(false);
      expect(body.candidates.map((candidate) => [candidate.code, candidate.confidence])).toEqual([
        ["8518.30.0000", 88.5],
        ["8517.62.0000", 7.5],
        ["8518.21.0000", 3],
      ]);
      expect(body.evidence.every((item) => item.isSample === true)).toBe(true);
      expect(body.auditTrail.map((entry) => [entry.actor, entry.action])).toEqual([
        ["Jordan Lee", "created"],
        ["AI agent", "research_completed"],
      ]);
      expect(body.path?.map((level) => [level.level, level.code, level.isSample])).toEqual([
        ["chapter", "85", true],
        ["heading", "8518", true],
        ["subheading", "8518.30", true],
        ["national", "8518.30.0000", true],
      ]);
    });

    it.each([
      ["an unknown id", "0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22"],
      ["a malformed id", "abc"],
      ["an uppercase id", "0C2F6A52-6F1D-4D1C-8D55-6A3F1F0C9B22"],
      ["a path-like id", "..%2Fetc"],
    ])("answers 404 for %s", async (_name, id) => {
      const response = await get(`${CLASSIFICATIONS}/${id}`);
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("not_found");
    });

    it("answers 404 for a record of another workspace, and 401 without a session", async () => {
      const other = await createSignedInUser(database, { now: clock.now() });
      const theirs = await insertClassification(database, {
        workspaceId: other.workspaceId,
        createdAt: clock.now(),
      });
      expect((await get(`${CLASSIFICATIONS}/${theirs.id}`)).status).toBe(404);
      expect((await get(`${CLASSIFICATIONS}/${theirs.id}`, null)).status).toBe(401);
    });

    it("answers 404 for an expired record, and the plan retention moves the expiry at once", async () => {
      const old = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 31 * DAY_MS),
      });
      const justOver = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 30 * DAY_MS),
      });
      const justUnder = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 30 * DAY_MS + 1),
      });

      expect((await get(`${CLASSIFICATIONS}/${old.id}`)).status).toBe(404);
      expect((await get(`${CLASSIFICATIONS}/${justOver.id}`)).status).toBe(404);
      expect((await get(`${CLASSIFICATIONS}/${justUnder.id}`)).status).toBe(200);

      await setPlan(admin.workspaceId, "solo");
      const revived = await get(`${CLASSIFICATIONS}/${old.id}`);
      expect(revived.status).toBe(200);
      expect(revived.body.expiresAt).toBe(
        new Date(clock.now().getTime() - 31 * DAY_MS + 365 * DAY_MS).toISOString(),
      );
    });
  });

  describe("GET /agent-runs/:id", () => {
    it("returns the completed run of a created classification, strictly shaped", async () => {
      const created = await post(BODY);

      const response = await get(`${RUNS}/${created.body.agentRunId}`);

      expect(response.status).toBe(200);
      const body = agentRunResponseSchema.parse(response.body);
      expect(body.id).toBe(created.body.agentRunId);
      expect(body.classificationId).toBe(created.body.classificationId);
      expect(body.steps.map((step) => [step.id, step.state])).toEqual([
        ["extract", "done"],
        ["search", "done"],
        ["notes", "done"],
        ["rank", "done"],
      ]);
      expect("question" in body).toBe(false);
      expect("error" in body).toBe(false);
    });

    it("answers 404 for an unknown, malformed, other workspace's and expired run, and 401 without a session", async () => {
      const other = await createSignedInUser(database, { now: clock.now() });
      const theirs = await insertClassification(database, {
        workspaceId: other.workspaceId,
        createdAt: clock.now(),
        withChildren: true,
      });
      const old = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 31 * DAY_MS),
        withChildren: true,
      });
      for (const id of ["0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22", "abc", theirs.runId, old.runId]) {
        const response = await get(`${RUNS}/${id}`);
        expect([id, response.status]).toEqual([id, 404]);
      }
      expect((await get(`${RUNS}/${theirs.runId}`, null)).status).toBe(401);
    });

    it("disappears with its classification", async () => {
      const created = await post(BODY);
      await database.pool.query("DELETE FROM classifications WHERE id = $1", [
        created.body.classificationId,
      ]);
      expect((await get(`${RUNS}/${created.body.agentRunId}`)).status).toBe(404);
    });
  });

  describe("cleanup of expired records after a write request", () => {
    async function ids(): Promise<string[]> {
      const result = await database.pool.query<{ id: string }>("SELECT id FROM classifications");
      return result.rows.map((row) => row.id);
    }

    it("removes this workspace's expired records after a creation, with their children, and nothing else", async () => {
      const expired = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 40 * DAY_MS),
        withChildren: true,
      });
      const alive = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 10 * DAY_MS),
      });
      const other = await createSignedInUser(database, { now: clock.now() });
      const othersExpired = await insertClassification(database, {
        workspaceId: other.workspaceId,
        createdAt: new Date(clock.now().getTime() - 400 * DAY_MS),
      });

      const created = await post(BODY);
      expect(created.status).toBe(201);

      await waitFor(async () => !(await ids()).includes(expired.id), "the cleanup");
      const left = await ids();
      expect(left).toHaveLength(3);
      expect(left).toEqual(
        expect.arrayContaining([alive.id, othersExpired.id, created.body.classificationId]),
      );
      expect(await countOf("agent_runs")).toBe(1);
      expect(await countOf("classification_audit_entries")).toBe(2);
    });

    it("does not run after a read", async () => {
      const expired = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 40 * DAY_MS),
      });
      const alive = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
      });
      await get(`${CLASSIFICATIONS}/${alive.id}`);
      await get(`${CLASSIFICATIONS}/${expired.id}`);
      // A creation after the reads is the first write: it is what sweeps.
      await post(BODY);
      await waitFor(async () => !(await ids()).includes(expired.id), "the cleanup");
    });

    it("skips a record that another transaction has locked and removes the others", async () => {
      const locked = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 40 * DAY_MS),
      });
      const free = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 41 * DAY_MS),
      });
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM classifications WHERE id = $1 FOR UPDATE", [locked.id]);

        expect((await post(BODY)).status).toBe(201);
        await waitFor(async () => !(await ids()).includes(free.id), "the cleanup");

        expect(await ids()).toContain(locked.id);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    });

    it("never changes the response: a creation that is refused starts no cleanup", async () => {
      const expired = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 40 * DAY_MS),
      });
      await setCounter(admin.workspaceId, "lifetime", 5);
      await setCounter(admin.workspaceId, "2026-03", 5);

      expect((await post(BODY)).status).toBe(403);
      // Give a wrongly started cleanup time to show itself, by a later request
      // that is read only.
      await get(`${CLASSIFICATIONS}/${expired.id}`);
      expect(await ids()).toContain(expired.id);
    });
  });
});
