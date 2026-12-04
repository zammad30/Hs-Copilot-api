import type { NestExpressApplication } from "@nestjs/platform-express";
import { Pool } from "pg";
import request from "supertest";
import { classificationResponseSchema } from "../src/modules/classifications/classifications.schemas.js";
import { insertClassification } from "./support/classification-rows.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const LIST = "/api/v1/classifications";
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

describe("GET /classifications and DELETE /classifications/:id (e2e)", () => {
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
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function ago(days: number, extraMs = 0): Date {
    return new Date(clock.now().getTime() - days * DAY_MS + extraMs);
  }

  function list(query = "", cookie: string | null = analyst.cookie): request.Test {
    const call = testRequest(app).get(`${LIST}${query}`);
    return cookie === null ? call : call.set("Cookie", cookie);
  }

  function remove(id: string, cookie: string | null = reviewer.cookie): request.Test {
    const call = testRequest(app).delete(`${LIST}/${id}`);
    return cookie === null ? call : call.set("Cookie", cookie);
  }

  async function ids(query: string): Promise<string[]> {
    const response = await list(query);
    expect(response.status).toBe(200);
    return response.body.items.map((item: { id: string }) => item.id);
  }

  async function setPlan(plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $1 WHERE id = $2", [
      plan,
      admin.workspaceId,
    ]);
  }

  async function countOf(table: string): Promise<number> {
    const result = await database.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM ${table}`,
    );
    return Number(result.rows[0]?.total);
  }

  describe("GET /classifications", () => {
    it("returns the list envelope of summaries, strictly shaped, for any role", async () => {
      const row = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
        withChildren: true,
      });

      const response = await list();

      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
      const item = classificationResponseSchema.parse(response.body.items[0]);
      expect(item).toMatchObject({
        id: row.id,
        workspaceId: admin.workspaceId,
        suggestedCode: "8518.30.0000",
        confidence: 88.5,
        status: "needs_review",
        agentRunId: row.runId,
        candidates: [],
        evidence: [],
        auditTrail: [],
        expiresAt: new Date(clock.now().getTime() + 30 * DAY_MS).toISOString(),
      });
      expect("path" in item).toBe(false);
      for (const signedIn of [admin, reviewer]) {
        expect((await list("", signedIn.cookie)).status).toBe(200);
      }
    });

    it("answers 401 without a session", async () => {
      const response = await list("", null);
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("unauthenticated");
    });

    it("shows each workspace only its own records", async () => {
      const mine = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
      });
      const other = await createSignedInUser(database, { now: clock.now() });
      const theirs = await insertClassification(database, {
        workspaceId: other.workspaceId,
        createdAt: clock.now(),
      });
      expect(await ids("")).toEqual([mine.id]);
      const theirList = await testRequest(app).get(LIST).set("Cookie", other.cookie);
      expect(theirList.body.items.map((item: { id: string }) => item.id)).toEqual([theirs.id]);
      expect(theirList.body.total).toBe(1);
    });

    describe("paging and sorting", () => {
      let rows: string[];

      beforeEach(async () => {
        // Five records with distinct times and confidences, and two with the same
        // updatedAt, so the tie by id matters.
        rows = [];
        const spec: [number, number, number][] = [
          [5, 10, 50],
          [4, 20, 60.5],
          [3, 30, 70],
          [2, 40, 70],
          [1, 50, 99.9],
        ];
        for (const [index, [created, updated, confidence]] of spec.entries()) {
          const row = await insertClassification(database, {
            id: `00000000-0000-4000-8000-00000000000${index + 1}`,
            workspaceId: admin.workspaceId,
            createdAt: ago(created),
            updatedAt: ago(updated / 10),
            confidence,
          });
          rows.push(row.id);
        }
      });

      it("sorts by confidence with ties broken by id in ascending order", async () => {
        const ascending = await ids("?sort=confidence");
        expect(ascending).toEqual([rows[0], rows[1], rows[2], rows[3], rows[4]]);
        const descending = await ids("?sort=-confidence");
        expect(descending).toEqual([rows[4], rows[2], rows[3], rows[1], rows[0]]);
      });

      it("sorts by the dates in both directions", async () => {
        expect(await ids("?sort=createdAt")).toEqual([rows[0], rows[1], rows[2], rows[3], rows[4]]);
        expect(await ids("?sort=-createdAt")).toEqual([
          rows[4],
          rows[3],
          rows[2],
          rows[1],
          rows[0],
        ]);
        expect(await ids("?sort=updatedAt")).toEqual([rows[4], rows[3], rows[2], rows[1], rows[0]]);
        // The default is -updatedAt, and an empty sort is the default too.
        expect(await ids("")).toEqual([rows[0], rows[1], rows[2], rows[3], rows[4]]);
        expect(await ids("?sort=")).toEqual([rows[0], rows[1], rows[2], rows[3], rows[4]]);
        expect(await ids("?sort=-updatedAt")).toEqual([
          rows[0],
          rows[1],
          rows[2],
          rows[3],
          rows[4],
        ]);
      });

      it("pages without repeating or skipping, and a page past the end is empty with the real total", async () => {
        const first = await list("?pageSize=2&page=1&sort=createdAt");
        const second = await list("?pageSize=2&page=2&sort=createdAt");
        const third = await list("?pageSize=2&page=3&sort=createdAt");
        const past = await list("?pageSize=2&page=4&sort=createdAt");
        const seen = [first, second, third].flatMap((page) =>
          page.body.items.map((item: { id: string }) => item.id),
        );
        expect(seen).toEqual(rows);
        expect(first.body).toMatchObject({ total: 5, page: 1, pageSize: 2 });
        expect(past.body).toEqual({ items: [], total: 5, page: 4, pageSize: 2 });
      });
    });

    describe("filters", () => {
      beforeEach(async () => {
        const make = (
          description: string,
          status: string,
          extra: { suggestedCode?: string; finalCode?: string; days?: number } = {},
        ) =>
          insertClassification(database, {
            workspaceId: admin.workspaceId,
            description,
            status,
            suggestedCode: extra.suggestedCode ?? "8518300000",
            finalCode: extra.finalCode ?? null,
            createdAt: ago(extra.days ?? 1),
          });
        await make("Wireless Headphones", "needs_review");
        await make("Cotton shirt", "approved", {
          suggestedCode: "6109100000",
          finalCode: "6109100010",
        });
        await make("Steel bolt 100% zinc", "rejected", { suggestedCode: "7318150000" });
        await make("Snake_case widget", "pending", { suggestedCode: "3926900000" });
      });

      async function descriptions(query: string): Promise<string[]> {
        const response = await list(query);
        expect(response.status).toBe(200);
        return response.body.items
          .map((item: { description: string }) => item.description)
          .sort((a: string, b: string) => a.localeCompare(b));
      }

      it("filters by one or several statuses, an empty value is no filter", async () => {
        expect(await descriptions("?status=approved")).toEqual(["Cotton shirt"]);
        expect(await descriptions("?status=approved,rejected")).toEqual([
          "Cotton shirt",
          "Steel bolt 100% zinc",
        ]);
        expect(await descriptions("?status=")).toHaveLength(4);
        const filtered = await list("?status=pending");
        expect(filtered.body.total).toBe(1);
      });

      it("searches the description, case-insensitive contains", async () => {
        expect(await descriptions("?search=HEADPHONES")).toEqual(["Wireless Headphones"]);
        expect(await descriptions("?search=less%20head")).toEqual(["Wireless Headphones"]);
        expect(await descriptions("?search=nothing-like-this")).toEqual([]);
        expect(await descriptions("?search=%20%20")).toHaveLength(4);
      });

      it("treats % and _ in the term as plain characters", async () => {
        expect(await descriptions("?search=100%25")).toEqual(["Steel bolt 100% zinc"]);
        expect(await descriptions("?search=e_c")).toEqual(["Snake_case widget"]);
        expect(await descriptions("?search=%25")).toEqual(["Steel bolt 100% zinc"]);
      });

      it("matches the digits-only stored codes for a term of digits, dots, spaces and hyphens", async () => {
        expect(await descriptions("?search=8518.30")).toEqual(["Wireless Headphones"]);
        expect(await descriptions("?search=8518%2030%200000")).toEqual(["Wireless Headphones"]);
        expect(await descriptions("?search=6109-10-0010")).toEqual(["Cotton shirt"]);
        expect(await descriptions("?search=610910")).toEqual(["Cotton shirt"]);
        expect(await descriptions("?search=99.99")).toEqual([]);
      });

      it("combines the filters with and", async () => {
        expect(await descriptions("?status=approved,pending&search=case")).toEqual([
          "Snake_case widget",
        ]);
      });
    });

    describe("expiry", () => {
      it("never lists or counts an expired record, and the plan retention moves the line", async () => {
        const alive = await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(29),
        });
        const edge = await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(30),
        });
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(31),
        });

        const free = await list();
        expect(free.body.total).toBe(1);
        expect(free.body.items.map((item: { id: string }) => item.id)).toEqual([alive.id]);

        await setPlan("solo");
        expect((await list()).body.total).toBe(3);
        expect(await ids("?sort=createdAt")).toContain(edge.id);
      });

      it("expiring=true lists only the records that expire within the window: 10 days on free", async () => {
        const soon = await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(21),
        });
        const lastMoment = await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(20),
        });
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(19, -1),
        });
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(5),
        });
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(31),
        });

        const response = await list("?expiring=true&sort=createdAt");

        expect(response.body.total).toBe(2);
        expect(response.body.items.map((item: { id: string }) => item.id)).toEqual([
          soon.id,
          lastMoment.id,
        ]);
        expect((await list("?expiring=false")).body.total).toBe(4);
        expect((await list("?expiring=")).body.total).toBe(4);
      });

      it("expiring=true uses a 30 day window on a long plan, and the count works with pageSize=1", async () => {
        await setPlan("team");
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(730 - 29),
        });
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(730 - 31),
        });
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(100),
        });

        const banner = await list("?expiring=true&pageSize=1");

        expect(banner.body.total).toBe(1);
        expect(banner.body.items).toHaveLength(1);
        expect(banner.body.pageSize).toBe(1);
      });
    });

    describe("validation", () => {
      it.each([
        ["page=0"],
        ["page=1.5"],
        ["page="],
        ["page=1&page=2"],
        ["pageSize=501"],
        ["pageSize=0"],
        ["sort=title"],
        ["sort=-status"],
        ["sort=updatedAt,createdAt"],
        ["status=done"],
        ["status=approved,done"],
        ["expiring=maybe"],
        ["expiring=TRUE"],
        ["search=" + "a".repeat(201)],
        ["search=a%00b"],
        ["search=a&search=b"],
      ])("refuses ?%s with 422 validation_error", async (query) => {
        const response = await list(`?${query}`);
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("validation_error");
      });

      it("ignores unknown parameters", async () => {
        expect((await list("?workspaceId=x&foo=bar")).status).toBe(200);
      });

      it("accepts a search of exactly 200 characters and the largest page size", async () => {
        expect((await list(`?search=${"a".repeat(200)}&pageSize=500`)).status).toBe(200);
      });
    });
  });

  describe("DELETE /classifications/:id", () => {
    it("deletes the record with its audit entries and run, keeps the usage, and answers 204", async () => {
      const row = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
        withChildren: true,
      });
      await database.pool.query(
        "INSERT INTO usage_counters (workspace_id, period_key, classifications_used) VALUES ($1, 'lifetime', 3), ($1, '2026-03', 3)",
        [admin.workspaceId],
      );

      const response = await remove(row.id);

      expect(response.status).toBe(204);
      expect(response.text).toBe("");
      expect(await countOf("classifications")).toBe(0);
      expect(await countOf("classification_audit_entries")).toBe(0);
      expect(await countOf("agent_runs")).toBe(0);
      const usage = await database.pool.query<{ classifications_used: number }>(
        "SELECT classifications_used FROM usage_counters ORDER BY period_key",
      );
      expect(usage.rows.map((item) => item.classifications_used)).toEqual([3, 3]);
      expect(
        (await testRequest(app).get(`${LIST}/${row.id}`).set("Cookie", reviewer.cookie)).status,
      ).toBe(404);
    });

    it("lets an admin delete, and refuses an analyst with 403 before it looks at the record", async () => {
      const row = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
      });
      const refused = await remove(row.id, analyst.cookie);
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe("forbidden");
      expect(await countOf("classifications")).toBe(1);
      const unknownForAnalyst = await remove(
        "0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22",
        analyst.cookie,
      );
      expect(unknownForAnalyst.status).toBe(403);

      expect((await remove(row.id, admin.cookie)).status).toBe(204);
    });

    it("answers 401 without a session and 403 for a missing Origin", async () => {
      const row = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
      });
      expect((await remove(row.id, null)).status).toBe(401);
      const noOrigin = await request(app.getHttpServer())
        .delete(`${LIST}/${row.id}`)
        .set("Cookie", reviewer.cookie);
      expect(noOrigin.status).toBe(403);
      expect(await countOf("classifications")).toBe(1);
    });

    it.each([
      ["an unknown id", "0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22"],
      ["a malformed id", "abc"],
      ["an uppercase id", "0C2F6A52-6F1D-4D1C-8D55-6A3F1F0C9B22"],
    ])("answers 404 for %s", async (_name, id) => {
      const response = await remove(id);
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("not_found");
    });

    it("answers 404 for another workspace's record and leaves it, and for an expired record", async () => {
      const other = await createSignedInUser(database, { now: clock.now() });
      const theirs = await insertClassification(database, {
        workspaceId: other.workspaceId,
        createdAt: clock.now(),
      });
      const expired = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: ago(31),
      });

      expect((await remove(theirs.id)).status).toBe(404);
      expect((await remove(expired.id)).status).toBe(404);
      expect(await countOf("classifications")).toBe(2);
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

      it("lets exactly one of two deletes win: 204, then 404 for the later one, and the children are gone", async () => {
        const row = await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: clock.now(),
          withChildren: true,
        });
        const blocker = await control.connect();
        try {
          await blocker.query("BEGIN");
          await blocker.query("SELECT 1 FROM classifications WHERE id = $1 FOR UPDATE", [row.id]);
          const first = Promise.resolve(remove(row.id, reviewer.cookie));
          await waitForLockWaiters(1);
          const second = Promise.resolve(remove(row.id, admin.cookie));
          await waitForLockWaiters(2);
          await blocker.query("ROLLBACK");

          const [a, b] = await Promise.all([first, second]);

          expect([a.status, b.status]).toEqual([204, 404]);
          expect(b.body.error.code).toBe("not_found");
          expect(await countOf("classifications")).toBe(0);
          expect(await countOf("classification_audit_entries")).toBe(0);
          expect(await countOf("agent_runs")).toBe(0);
        } finally {
          await blocker.query("ROLLBACK");
          blocker.release();
        }
      });

      it("gives a read that comes after the delete a 404, and one that comes before still sees the record", async () => {
        const row = await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: clock.now(),
        });
        const before = await testRequest(app)
          .get(`${LIST}/${row.id}`)
          .set("Cookie", analyst.cookie);
        expect(before.status).toBe(200);
        expect((await remove(row.id)).status).toBe(204);
        const after = await testRequest(app).get(`${LIST}/${row.id}`).set("Cookie", analyst.cookie);
        expect(after.status).toBe(404);
      });
    });

    it("starts the cleanup of expired records after a successful delete", async () => {
      const row = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: clock.now(),
      });
      const expired = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: ago(40),
      });
      expect((await remove(row.id)).status).toBe(204);
      await waitFor(async () => {
        const result = await database.pool.query("SELECT 1 FROM classifications WHERE id = $1", [
          expired.id,
        ]);
        return result.rowCount === 0;
      }, "the cleanup");
    });
  });
});
