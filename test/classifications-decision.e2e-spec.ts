import { randomUUID } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Pool } from "pg";
import request from "supertest";
import { classificationResponseSchema } from "../src/modules/classifications/classifications.schemas.js";
import { insertClassification } from "./support/classification-rows.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createInvitedMember, createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const CLASSIFICATIONS = "/api/v1/classifications";
const START = "2026-03-01T12:00:00.000Z";
const DAY_MS = 24 * 3600 * 1000;

async function waitFor(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

interface Audit {
  action: string;
  actor: string;
  detail: string;
}

describe("POST /classifications/:id/decision (e2e)", () => {
  let database: TestDatabase;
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
    admin = await createSignedInUser(database, { now, role: "admin", name: "Alex Admin" });
    reviewer = await createSignedInUser(database, {
      now,
      role: "reviewer",
      name: "Mina Reviewer",
      workspaceId: admin.workspaceId,
    });
    analyst = await createSignedInUser(database, {
      now,
      role: "analyst",
      name: "Jordan Analyst",
      workspaceId: admin.workspaceId,
    });
    await database.pool.query(
      `INSERT INTO review_rules (workspace_id, created_at, updated_at) VALUES ($1, $2, $2)`,
      [admin.workspaceId, now],
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function decide(
    id: string,
    body: unknown,
    cookie: string | null = reviewer.cookie,
  ): request.Test {
    const call = testRequest(app)
      .post(`${CLASSIFICATIONS}/${id}/decision`)
      .send(body as object);
    return cookie === null ? call : call.set("Cookie", cookie);
  }

  async function record(
    options: { status?: string; suggestedCode?: string } = {},
  ): Promise<string> {
    const row = await insertClassification(database, {
      workspaceId: admin.workspaceId,
      createdAt: clock.now(),
      ...options,
    });
    return row.id;
  }

  async function dbRow(id: string) {
    const result = await database.pool.query<{
      status: string;
      final_code: string | null;
      overridden: boolean;
      prev_status: string | null;
      prev_final_code: string | null;
      prev_overridden: boolean | null;
    }>(
      `SELECT status, final_code, overridden, prev_status, prev_final_code, prev_overridden
       FROM classifications WHERE id = $1`,
      [id],
    );
    return result.rows[0];
  }

  async function countOf(table: string): Promise<number> {
    const result = await database.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM ${table}`,
    );
    return Number(result.rows[0]?.total);
  }

  async function trailOf(id: string): Promise<Audit[]> {
    const response = await testRequest(app)
      .get(`${CLASSIFICATIONS}/${id}`)
      .set("Cookie", analyst.cookie);
    expect(response.status).toBe(200);
    return response.body.auditTrail;
  }

  describe("every action", () => {
    it.each([
      {
        name: "approve with the suggested code",
        body: { action: "approve" },
        expected: { status: "approved", overridden: false },
        finalCode: "8518.30.0000",
        audit: "approved",
        pathEnd: "8518.30.0000",
      },
      {
        name: "approve with another code",
        body: { action: "approve", code: "8518.30.9999" },
        expected: { status: "approved", overridden: false },
        finalCode: "8518.30.9999",
        audit: "approved",
        pathEnd: "8518.30.9999",
      },
      {
        name: "override",
        body: { action: "override", code: "851762 0000", reason: "Heading note 2 applies" },
        expected: { status: "approved", overridden: true },
        finalCode: "8517.62.0000",
        audit: "overridden",
        pathEnd: "8517.62.0000",
      },
      {
        name: "reject",
        body: { action: "reject", reason: "Wrong product" },
        expected: { status: "rejected", overridden: false },
        finalCode: undefined,
        audit: "rejected",
        pathEnd: "8518.30.0000",
      },
      {
        name: "request_info",
        body: { action: "request_info", note: "Need the datasheet" },
        expected: { status: "pending", overridden: false },
        finalCode: undefined,
        audit: "info_requested",
        pathEnd: undefined,
      },
    ])("applies $name and writes exactly one audit entry", async (testCase) => {
      const id = await record();
      const body =
        testCase.body.action === "request_info"
          ? { ...testCase.body, assigneeId: analyst.userId }
          : testCase.body;

      const response = await decide(id, body);

      expect(response.status).toBe(200);
      const parsed = classificationResponseSchema.parse(response.body);
      expect(parsed).toMatchObject(testCase.expected);
      expect(parsed.finalCode).toBe(testCase.finalCode);
      expect(parsed.auditTrail).toHaveLength(1);
      expect(parsed.auditTrail[0]).toMatchObject({
        action: testCase.audit,
        actor: "Mina Reviewer",
      });
      expect(Date.parse(parsed.updatedAt)).toBe(clock.now().getTime());
      expect(parsed.path?.at(-1)?.code).toBe(testCase.pathEnd);
      if (testCase.body.action === "request_info") {
        expect(parsed.auditTrail[0]?.detail).toContain("Jordan Analyst");
        expect(parsed.auditTrail[0]?.detail).toContain("Need the datasheet");
      }
      const read = await testRequest(app)
        .get(`${CLASSIFICATIONS}/${id}`)
        .set("Cookie", analyst.cookie);
      expect(read.body).toEqual(response.body);
    });

    it("lets an admin decide too and records their name", async () => {
      const id = await record();
      const response = await decide(id, { action: "approve" }, admin.cookie);
      expect(response.status).toBe(200);
      expect(response.body.auditTrail[0].actor).toBe("Alex Admin");
    });

    it("can decide again from any status, and undo restores the state before the last decision", async () => {
      const id = await record();
      await decide(id, { action: "approve" });
      const rejected = await decide(id, { action: "reject", reason: "Changed my mind" });
      expect(rejected.body.status).toBe("rejected");

      const undone = await decide(id, { action: "undo" });
      expect(undone.status).toBe(200);
      expect(undone.body).toMatchObject({ status: "approved", finalCode: "8518.30.0000" });
      expect(undone.body.overridden).toBe(false);
      expect((await trailOf(id)).map((entry) => entry.action)).toEqual([
        "approved",
        "rejected",
        "undone",
      ]);
      expect((await dbRow(id))?.prev_status).toBeNull();
    });

    it("answers 409 nothing_to_undo for a second undo and for a record never decided", async () => {
      const id = await record();
      expect((await decide(id, { action: "undo" })).body.error.code).toBe("nothing_to_undo");
      await decide(id, { action: "approve" });
      expect((await decide(id, { action: "undo" })).status).toBe(200);
      const second = await decide(id, { action: "undo" });
      expect([second.status, second.body.error.code]).toEqual([409, "nothing_to_undo"]);
      expect(await trailOf(id)).toHaveLength(2);
    });
  });

  describe("access", () => {
    it("is 401 without a session, and 403 for an analyst before the body is looked at", async () => {
      const id = await record();
      expect((await decide(id, { action: "approve" }, null)).status).toBe(401);
      const denied = await decide(id, { nonsense: true }, analyst.cookie);
      expect([denied.status, denied.body.error.code]).toEqual([403, "forbidden"]);
      expect((await dbRow(id))?.status).toBe("needs_review");
    });

    it("answers 404 for another workspace's record and leaves it untouched", async () => {
      const other = await createSignedInUser(database, { now: clock.now(), role: "admin" });
      const theirs = await insertClassification(database, {
        workspaceId: other.workspaceId,
        createdAt: clock.now(),
      });
      const response = await decide(theirs.id, { action: "approve" });
      expect([response.status, response.body.error.code]).toEqual([404, "not_found"]);
      expect((await dbRow(theirs.id))?.status).toBe("needs_review");
      expect(await countOf("classification_audit_entries")).toBe(0);
    });

    it.each([
      ["a malformed id", "not-a-uuid"],
      ["an uppercase id", randomUUID().toUpperCase()],
      ["an unknown id", randomUUID()],
    ])("answers 404 for %s", async (_name, id) => {
      const response = await decide(id, { action: "approve" });
      expect([response.status, response.body.error.code]).toEqual([404, "not_found"]);
    });

    it("answers 404 for an expired record, and a longer plan brings it back", async () => {
      const expired = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: new Date(clock.now().getTime() - 31 * DAY_MS),
      });
      expect((await decide(expired.id, { action: "approve" })).status).toBe(404);
      await database.pool.query("UPDATE workspaces SET plan = 'solo' WHERE id = $1", [
        admin.workspaceId,
      ]);
      expect((await decide(expired.id, { action: "approve" })).status).toBe(200);
    });
  });

  describe("validation", () => {
    it.each([
      ["no action", {}],
      ["an unknown action", { action: "delete" }],
      ["an unknown field", { action: "approve", reason: "x" }],
      ["undo with a field", { action: "undo", code: "8518300000" }],
      ["reject without a reason", { action: "reject" }],
      ["reject with a blank reason", { action: "reject", reason: "   " }],
      ["a reason over 1000", { action: "reject", reason: "a".repeat(1001) }],
      ["override without a code", { action: "override", reason: "x" }],
      [
        "a note over 500",
        { action: "request_info", assigneeId: randomUUID(), note: "a".repeat(501) },
      ],
      ["a NUL in the reason", { action: "reject", reason: "a\0b" }],
      ["an array body", []],
    ])("is 422 for %s, before the record is looked up", async (_name, body) => {
      const response = await decide(randomUUID(), body);
      expect([response.status, response.body.error.code]).toEqual([422, "validation_error"]);
    });

    it.each(["a string", "null", "5"])("is 400 for a JSON body that is %s", async (text) => {
      const body = text === "a string" ? '"approve"' : text;
      const response = await testRequest(app)
        .post(`${CLASSIFICATIONS}/${randomUUID()}/decision`)
        .set("Cookie", reviewer.cookie)
        .set("Content-Type", "application/json")
        .send(body);
      expect([response.status, response.body.error.code]).toEqual([400, "bad_request"]);
    });

    it.each([
      ["approve with a code that is too short", { action: "approve", code: "8518.30" }, "code"],
      ["approve with letters", { action: "approve", code: "85183000AB" }, "code"],
      [
        "override with a code that is too long",
        { action: "override", code: "85183000001", reason: "x" },
        "code",
      ],
      [
        "override without the required reason",
        { action: "override", code: "8518300000" },
        "reason",
      ],
      [
        "request_info with an id that is not a uuid",
        { action: "request_info", assigneeId: "nope" },
        "assigneeId",
      ],
      [
        "request_info with an unknown member",
        { action: "request_info", assigneeId: randomUUID() },
        "assigneeId",
      ],
    ])("is 422 with the path for %s", async (_name, body, path) => {
      const id = await record();
      const response = await decide(id, body);
      expect(response.status).toBe(422);
      expect(
        response.body.error.details.issues.map((issue: { path: string }) => issue.path),
      ).toEqual([path]);
      expect((await dbRow(id))?.status).toBe("needs_review");
      expect(await countOf("classification_audit_entries")).toBe(0);
    });

    it("refuses an assignee who is invited or in another workspace, and accepts an active member", async () => {
      const id = await record();
      const invited = await createInvitedMember(database, {
        workspaceId: admin.workspaceId,
        email: "invited@example.test",
        now: clock.now(),
      });
      const other = await createSignedInUser(database, { now: clock.now(), role: "admin" });
      for (const assigneeId of [invited.id, other.userId]) {
        const response = await decide(id, { action: "request_info", assigneeId });
        expect(response.status).toBe(422);
      }
      const ok = await decide(id, { action: "request_info", assigneeId: admin.userId });
      expect(ok.status).toBe(200);
    });

    it("applies the destination's code length: 12 digits for Turkey, 8 or 10 for the EU", async () => {
      const turkey = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
        jurisdiction: "TR_GTIP",
        suggestedCode: "851830000000",
      });
      expect((await decide(turkey.id, { action: "approve", code: "8518300000" })).status).toBe(422);
      expect((await decide(turkey.id, { action: "approve", code: "8518.30.000000" })).status).toBe(
        200,
      );

      const eu = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
        jurisdiction: "EU_CN",
      });
      expect((await decide(eu.id, { action: "approve", code: "85183000" })).status).toBe(200);
    });

    it("takes the reason rule from the review rules: an override needs no reason when the rule is off", async () => {
      await database.pool.query(
        "UPDATE review_rules SET require_override_reason = false WHERE workspace_id = $1",
        [admin.workspaceId],
      );
      const id = await record();
      const response = await decide(id, { action: "override", code: "8518300001" });
      expect(response.status).toBe(200);
      expect(response.body.auditTrail[0].detail).not.toContain("Reason");
    });

    it("is 422 before 409: a bad code on a record whose run is still working", async () => {
      const id = await record({ status: "pending", suggestedCode: "" });
      expect((await decide(id, { action: "approve", code: "85" })).status).toBe(422);
    });

    it("is 409 invalid_state for every action while the run works", async () => {
      const id = await record({ status: "pending", suggestedCode: "" });
      for (const body of [
        { action: "approve" },
        { action: "reject", reason: "x" },
        { action: "undo" },
        { action: "request_info", assigneeId: admin.userId },
      ]) {
        const response = await decide(id, body);
        expect([response.status, response.body.error.code]).toEqual([409, "invalid_state"]);
      }
      expect(await countOf("classification_audit_entries")).toBe(0);
    });
  });

  it("starts the cleanup of expired records after a successful decision", async () => {
    const id = await record();
    const expired = await insertClassification(database, {
      workspaceId: admin.workspaceId,
      createdAt: new Date(clock.now().getTime() - 40 * DAY_MS),
    });
    expect((await decide(id, { action: "approve" })).status).toBe(200);
    await waitFor(async () => {
      const result = await database.pool.query("SELECT 1 FROM classifications WHERE id = $1", [
        expired.id,
      ]);
      return result.rowCount === 0;
    }, "the cleanup");
  });

  describe("at the same moment", () => {
    async function waitForLockWaiters(expected: number): Promise<void> {
      await waitFor(async () => {
        const result = await control.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        return result.rows[0]?.waiting === expected;
      }, `${expected} requests to wait for a lock`);
    }

    // Holds the row lock, sends the requests one at a time (each is waiting for the
    // lock before the next is sent, so the queue order is the send order), then
    // releases the lock and returns the responses in send order.
    async function raceBehindLock(
      id: string,
      calls: (() => request.Test)[],
    ): Promise<request.Response[]> {
      const blocker = await control.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("SELECT 1 FROM classifications WHERE id = $1 FOR UPDATE", [id]);
        const pending: Promise<request.Response>[] = [];
        for (const [index, call] of calls.entries()) {
          pending.push(Promise.resolve(call()));
          await waitForLockWaiters(index + 1);
        }
        await blocker.query("ROLLBACK");
        return await Promise.all(pending);
      } finally {
        await blocker.query("ROLLBACK");
        blocker.release();
      }
    }

    it("serializes two reviewers: approve then override leaves the snapshot pointing at the approve", async () => {
      const id = await record();
      const [first, second] = await raceBehindLock(id, [
        () => decide(id, { action: "approve" }, reviewer.cookie),
        () =>
          decide(id, { action: "override", code: "8518309999", reason: "Note 2" }, admin.cookie),
      ]);

      expect([first?.status, second?.status]).toEqual([200, 200]);
      expect(await dbRow(id)).toMatchObject({
        status: "approved",
        final_code: "8518309999",
        overridden: true,
        prev_status: "approved",
        prev_final_code: "8518300000",
        prev_overridden: false,
      });
      expect((await trailOf(id)).map((entry) => [entry.action, entry.actor])).toEqual([
        ["approved", "Mina Reviewer"],
        ["overridden", "Alex Admin"],
      ]);

      const undone = await decide(id, { action: "undo" });
      expect(undone.body).toMatchObject({ status: "approved", finalCode: "8518.30.0000" });
      expect(undone.body.overridden).toBe(false);
    });

    it("gives two undo calls one 200 and one 409, and one undone entry", async () => {
      const id = await record();
      expect((await decide(id, { action: "approve" })).status).toBe(200);

      const [first, second] = await raceBehindLock(id, [
        () => decide(id, { action: "undo" }, reviewer.cookie),
        () => decide(id, { action: "undo" }, admin.cookie),
      ]);

      expect([first?.status, second?.status]).toEqual([200, 409]);
      expect(second?.body.error.code).toBe("nothing_to_undo");
      expect((await trailOf(id)).map((entry) => entry.action)).toEqual(["approved", "undone"]);
      expect((await dbRow(id))?.status).toBe("needs_review");
    });

    it("gives a decision that queues behind a delete a 404, and the record and its entries are gone", async () => {
      const row = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
        withChildren: true,
      });
      const [deleted, decided] = await raceBehindLock(row.id, [
        () =>
          testRequest(app).delete(`${CLASSIFICATIONS}/${row.id}`).set("Cookie", reviewer.cookie),
        () => decide(row.id, { action: "approve" }, admin.cookie),
      ]);

      expect([deleted?.status, decided?.status]).toEqual([204, 404]);
      expect(decided?.body.error.code).toBe("not_found");
      expect(await countOf("classifications")).toBe(0);
      expect(await countOf("classification_audit_entries")).toBe(0);
    });
  });
});
