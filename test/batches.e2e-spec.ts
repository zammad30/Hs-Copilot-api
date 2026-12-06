import { randomUUID } from "node:crypto";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { BatchProcessor } from "../src/modules/batches/batch-processor.js";
import { batchResponseSchema } from "../src/modules/batches/batches.schemas.js";
import { classificationResponseSchema } from "../src/modules/classifications/classifications.schemas.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const BATCHES = "/api/v1/batches";
const START = "2026-03-01T12:00:00.000Z";
const MAPPING = { description: "Description", sku: "SKU", material: "Material" };
const HEADER = "SKU,Description,Material\n";

function csvOf(count: number): string {
  return HEADER + Array.from({ length: count }, (_, i) => `S${i},Item ${i},steel\n`).join("");
}

interface UploadOptions {
  csv?: string | Buffer;
  filename?: string;
  contentType?: string;
  mapping?: unknown;
  jurisdiction?: string;
  fields?: Record<string, string>;
  omitFile?: boolean;
  cookie?: string | null;
}

describe("POST /batches, GET /batches/:id and /items (e2e)", () => {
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
    // These tests look at the rows as the upload made them. The processor has its own
    // file (batch-processing.e2e-spec.ts).
    vi.spyOn(BatchProcessor.prototype, "run").mockResolvedValue(undefined);
    clock = new FakeClock(START);
    app = await createTestApp({ databaseUrl: database.url, clock });
    const now = clock.now();
    admin = await createSignedInUser(database, { now, role: "admin", name: "Alex Admin" });
    reviewer = await createSignedInUser(database, {
      now,
      role: "reviewer",
      workspaceId: admin.workspaceId,
    });
    analyst = await createSignedInUser(database, {
      now,
      role: "analyst",
      name: "Jordan Analyst",
      workspaceId: admin.workspaceId,
    });
    await setPlan("team");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  async function setPlan(plan: string): Promise<void> {
    await database.pool.query("UPDATE workspaces SET plan = $1 WHERE id = $2", [
      plan,
      admin.workspaceId,
    ]);
  }

  function upload(options: UploadOptions = {}): request.Test {
    let call = testRequest(app).post(BATCHES);
    const cookie = options.cookie === undefined ? analyst.cookie : options.cookie;
    if (cookie !== null) {
      call = call.set("Cookie", cookie);
    }
    call = call
      .field(
        "mapping",
        typeof options.mapping === "string"
          ? options.mapping
          : JSON.stringify(options.mapping ?? MAPPING),
      )
      .field("jurisdiction", options.jurisdiction ?? "US_HTS");
    for (const [name, value] of Object.entries(options.fields ?? {})) {
      call = call.field(name, value);
    }
    if (options.omitFile !== true) {
      call = call.attach("file", Buffer.from(options.csv ?? csvOf(3)), {
        filename: options.filename ?? "items.csv",
        contentType: options.contentType ?? "text/csv",
      });
    }
    return call;
  }

  async function countOf(table: string): Promise<number> {
    const result = await database.pool.query<{ total: string }>(
      `SELECT count(*) AS total FROM ${table}`,
    );
    return Number(result.rows[0]?.total);
  }

  async function usage(): Promise<Record<string, number[]>> {
    const result = await database.pool.query<{
      period_key: string;
      classifications_used: number;
      batch_uploads_used: number;
    }>("SELECT * FROM usage_counters");
    return Object.fromEntries(
      result.rows.map((row) => [
        row.period_key,
        [row.classifications_used, row.batch_uploads_used],
      ]),
    );
  }

  async function createBatch(rows = 3): Promise<string> {
    const response = await upload({ csv: csvOf(rows) });
    expect(response.status).toBe(201);
    return response.body.id;
  }

  describe("POST /batches", () => {
    it("creates the batch, placeholder rows with runs and created entries, and counts the usage", async () => {
      const response = await upload({ csv: csvOf(3), filename: "C:\\data\\items.csv" });

      expect(response.status).toBe(201);
      expect(batchResponseSchema.parse(response.body)).toEqual({
        id: expect.any(String),
        filename: "items.csv",
        total: 3,
        classified: 0,
        failed: 0,
        status: "processing",
        jurisdiction: "US_HTS",
        startedAt: START,
      });
      const rows = await database.pool.query(
        `SELECT description, sku, material, status, suggested_code, confidence, created_by,
                batch_row, jurisdiction, batch_id
         FROM classifications ORDER BY batch_row`,
      );
      expect(rows.rows).toEqual(
        [0, 1, 2].map((index) => ({
          description: `Item ${index}`,
          sku: `S${index}`,
          material: "steel",
          status: "pending",
          suggested_code: "",
          confidence: "0.0",
          created_by: "Jordan Analyst",
          batch_row: index + 2,
          jurisdiction: "US_HTS",
          batch_id: response.body.id,
        })),
      );
      expect(await countOf("agent_runs")).toBe(3);
      const entries = await database.pool.query(
        "SELECT action, actor FROM classification_audit_entries",
      );
      expect(entries.rows).toEqual(Array(3).fill({ action: "created", actor: "Jordan Analyst" }));
      expect(await usage()).toEqual({ lifetime: [3, 1], "2026-03": [3, 1] });
    });

    it("reads a semicolon file with a BOM, quotes and a line break inside a field", async () => {
      const csv = '\uFEFFDescription;SKU\n"Gloves; leather\nlined";A1\n\nBoots;B2\n';
      const response = await upload({ csv, mapping: { description: "Description", sku: "SKU" } });
      expect(response.status).toBe(201);
      const rows = await database.pool.query(
        "SELECT description, sku, batch_row FROM classifications ORDER BY batch_row",
      );
      expect(rows.rows).toEqual([
        { description: "Gloves; leather\nlined", sku: "A1", batch_row: 2 },
        { description: "Boots", sku: "B2", batch_row: 4 },
      ]);
    });

    it.each([["analyst"], ["reviewer"], ["admin"]])("lets the role %s upload", async (role) => {
      const cookie = { analyst, reviewer, admin }[role as "analyst" | "reviewer" | "admin"].cookie;
      expect((await upload({ cookie })).status).toBe(201);
    });

    it("is 401 without a session", async () => {
      const response = await upload({ cookie: null });
      expect([response.status, response.body.error.code]).toEqual([401, "unauthenticated"]);
    });

    describe("the order of checks", () => {
      it("415 for a file that is not a CSV, also when it is too large (415 before 413)", async () => {
        const response = await upload({
          csv: Buffer.alloc(5 * 1024 * 1024 + 10, "a"),
          filename: "items.bin",
          contentType: "application/octet-stream",
        });
        expect([response.status, response.body.error.code]).toEqual([
          415,
          "unsupported_media_type",
        ]);
        expect(await countOf("batches")).toBe(0);
      });

      it("413 for a CSV over 5 MB", async () => {
        const response = await upload({ csv: Buffer.alloc(5 * 1024 * 1024 + 10, "a") });
        expect([response.status, response.body.error.code]).toEqual([413, "payload_too_large"]);
      });

      it.each([
        ["an unknown text field", { fields: { sku: "x" } }, "sku"],
        ["a mapping that is not JSON", { mapping: "{nope" }, "mapping"],
        ["a mapping without description", { mapping: {} }, "mapping.description"],
        [
          "intendedUse in the mapping",
          { mapping: { description: "d", intendedUse: "u" } },
          "mapping.intendedUse",
        ],
        ["a bad destination", { jurisdiction: "XX" }, "jurisdiction"],
      ])("422 for %s, even on a plan without batches", async (_name, options, path) => {
        await setPlan("free");
        const response = await upload(options as UploadOptions);
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("validation_error");
        expect(
          response.body.error.details.issues.map((issue: { path: string }) => issue.path),
        ).toEqual([path]);
      });

      it("422 with path file when the file is missing", async () => {
        const response = await upload({ omitFile: true });
        expect(response.status).toBe(422);
        expect(response.body.error.details.issues).toEqual([
          { path: "file", message: "File is required" },
        ]);
      });

      it("403 feature before the file is parsed, on the free plan", async () => {
        await setPlan("free");
        const response = await upload({ csv: 'not,a\n"broken' });
        expect(response.status).toBe(403);
        expect(response.body.error.details).toEqual({ reason: "feature", limit: 0, used: 0 });
      });

      it("403 batch_uploads before the file is parsed", async () => {
        await database.pool.query(
          `INSERT INTO usage_counters (workspace_id, period_key, batch_uploads_used)
           VALUES ($1, '2026-03', 10)`,
          [admin.workspaceId],
        );
        const response = await upload({ csv: '"broken' });
        expect(response.status).toBe(403);
        expect(response.body.error.details).toEqual({
          reason: "batch_uploads",
          limit: 10,
          used: 10,
        });
      });

      it("422 invalid_csv with the issues (row and message), and nothing is created or counted", async () => {
        const csv = `${HEADER}A,,m\nB,ok,m\nC,x\n`;
        const response = await upload({ csv });
        expect(response.status).toBe(422);
        expect(response.body.error.code).toBe("invalid_csv");
        expect(response.body.error.details.issues).toEqual([
          { row: 2, message: "Description is empty" },
          { row: 4, message: "Row has 2 fields, the header has 3" },
        ]);
        expect(await countOf("batches")).toBe(0);
        expect(await countOf("classifications")).toBe(0);
        expect(await usage()).toEqual({});
      });

      it("403 batch_rows for a file over maxRows, on solo (50) and on every plan over 500", async () => {
        await setPlan("solo");
        const solo = await upload({ csv: csvOf(51) });
        expect(solo.status).toBe(403);
        expect(solo.body.error.details).toEqual({ reason: "batch_rows", limit: 50, used: 51 });

        await setPlan("team");
        const team = await upload({ csv: csvOf(501) });
        expect(team.status).toBe(403);
        expect(team.body.error.details).toMatchObject({ reason: "batch_rows", limit: 500 });
        expect((await upload({ csv: csvOf(500) })).status).toBe(201);
      });

      it("403 classifications when the rows pass the remaining quota, and nothing is created", async () => {
        await database.pool.query(
          `INSERT INTO usage_counters (workspace_id, period_key, classifications_used)
           VALUES ($1, '2026-03', 1295), ($1, 'lifetime', 1295)`,
          [admin.workspaceId],
        );
        const response = await upload({ csv: csvOf(10) });
        expect(response.status).toBe(403);
        expect(response.body.error.details).toEqual({
          reason: "classifications",
          limit: 1300,
          used: 1295,
        });
        expect(await countOf("batches")).toBe(0);
        expect(await countOf("classifications")).toBe(0);
        expect(await usage()).toEqual({ "2026-03": [1295, 0], lifetime: [1295, 0] });
      });
    });
  });

  describe("GET /batches/:id", () => {
    it("returns the batch for every role, strictly shaped", async () => {
      const id = await createBatch();
      for (const user of [analyst, reviewer, admin]) {
        const response = await testRequest(app).get(`${BATCHES}/${id}`).set("Cookie", user.cookie);
        expect(response.status).toBe(200);
        expect(batchResponseSchema.parse(response.body).id).toBe(id);
      }
    });

    it("is 401 without a session and 404 for malformed, uppercase, unknown and other workspace ids", async () => {
      const id = await createBatch();
      expect((await testRequest(app).get(`${BATCHES}/${id}`)).status).toBe(401);
      const other = await createSignedInUser(database, { now: clock.now(), role: "admin" });
      for (const [path, cookie] of [
        ["not-a-uuid", analyst.cookie],
        [id.toUpperCase(), analyst.cookie],
        [randomUUID(), analyst.cookie],
        [id, other.cookie],
      ] as const) {
        const response = await testRequest(app).get(`${BATCHES}/${path}`).set("Cookie", cookie);
        expect([response.status, response.body.error.code]).toEqual([404, "not_found"]);
      }
    });
  });

  describe("GET /batches/:id/items", () => {
    function items(id: string, query = "", cookie = analyst.cookie): request.Test {
      return testRequest(app).get(`${BATCHES}/${id}/items${query}`).set("Cookie", cookie);
    }

    it("lists the summaries of this batch only, in the list envelope, for every role", async () => {
      const id = await createBatch(3);
      await createBatch(2);
      for (const user of [analyst, reviewer, admin]) {
        const response = await items(id, "?sort=createdAt", user.cookie);
        expect(response.status).toBe(200);
        expect(response.body).toMatchObject({ total: 3, page: 1, pageSize: 20 });
        for (const item of response.body.items) {
          const parsed = classificationResponseSchema.parse(item);
          expect(parsed).toMatchObject({
            status: "pending",
            suggestedCode: "",
            candidates: [],
            auditTrail: [],
            sku: expect.stringMatching(/^S/),
            agentRunId: expect.any(String),
          });
          expect(parsed.path).toBeUndefined();
        }
      }
    });

    it("pages, filters by status and search, and sorts", async () => {
      const id = await createBatch(5);
      expect((await items(id, "?pageSize=2&page=3")).body.items).toHaveLength(1);
      expect((await items(id, "?pageSize=2&page=9")).body).toMatchObject({ items: [], total: 5 });
      expect((await items(id, "?status=approved")).body.total).toBe(0);
      expect((await items(id, "?status=pending,approved")).body.total).toBe(5);
      expect((await items(id, "?search=item 3")).body.total).toBe(1);
      expect((await items(id, "?expiring=true")).body.total).toBe(0);
    });

    it("is 422 for a bad query before the 404 of an unknown batch", async () => {
      const bad = await items(randomUUID(), "?pageSize=0");
      expect(bad.status).toBe(422);
      const unknown = await items(randomUUID());
      expect([unknown.status, unknown.body.error.code]).toEqual([404, "not_found"]);
    });

    it("is 404 for another workspace's batch and malformed ids, and 401 without a session", async () => {
      const id = await createBatch();
      const other = await createSignedInUser(database, { now: clock.now(), role: "admin" });
      expect((await items(id, "", other.cookie)).status).toBe(404);
      expect((await items("nope")).status).toBe(404);
      expect((await testRequest(app).get(`${BATCHES}/${id}/items`)).status).toBe(401);
    });

    it("never returns a row past its expiry", async () => {
      const id = await createBatch(3);
      await database.pool.query("UPDATE classifications SET created_at = $1 WHERE batch_row = 2", [
        new Date(clock.now().getTime() - 800 * 24 * 3600 * 1000),
      ]);
      expect((await items(id)).body.total).toBe(2);
      expect(
        (await testRequest(app).get(`${BATCHES}/${id}`).set("Cookie", analyst.cookie)).status,
      ).toBe(200);
    });
  });
});
