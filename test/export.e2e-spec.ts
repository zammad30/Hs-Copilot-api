import { Logger } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { ClassificationRepository } from "../src/modules/classifications/classifications.repository.js";
import { ExportLimits } from "../src/modules/export/export-limits.js";
import { parseCsv } from "../src/modules/batches/csv-parser.js";
import { insertClassification } from "./support/classification-rows.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const EXPORT = "/api/v1/export/classifications";
const LIST = "/api/v1/classifications";
const START = "2026-03-01T12:00:00.000Z";
const DAY_MS = 24 * 3600 * 1000;
const HEADER =
  "id,createdAt,updatedAt,sku,description,material,intendedUse,origin,jurisdiction,suggestedCode,finalCode,overridden,confidence,status,createdBy";

interface Download {
  readonly status: number;
  readonly headers: request.Response["headers"];
  readonly bytes: Buffer;
  readonly text: string;
  readonly records: string[][];
}

describe("GET /export/classifications (e2e)", () => {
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
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  function ago(days: number, extraMs = 0): Date {
    return new Date(clock.now().getTime() - days * DAY_MS + extraMs);
  }

  // The raw bytes, so the byte order mark can be checked. Rows are read back with the
  // batch CSV parser (a BOM is not part of its text).
  async function download(query = "", cookie: string | null = analyst.cookie): Promise<Download> {
    const call = testRequest(app)
      .get(`${EXPORT}${query}`)
      .buffer(true)
      .parse((response, done) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => parts.push(part));
        response.on("end", () => done(null, Buffer.concat(parts)));
        // A connection the server ends in the middle of the file.
        response.on("error", (error: Error) => done(error, Buffer.alloc(0)));
      });
    const response = await (cookie === null ? call : call.set("Cookie", cookie));
    const bytes = Buffer.isBuffer(response.body) ? response.body : Buffer.alloc(0);
    const text = bytes.toString("utf8").replace(/^﻿/, "");
    const parsed = parseCsv(text);
    return {
      status: response.status,
      headers: response.headers,
      bytes,
      text,
      records: parsed.rows.map((row) => [...row.fields]),
    };
  }

  async function exportedIds(query: string): Promise<string[]> {
    const result = await download(query);
    expect(result.status).toBe(200);
    return result.records.map((fields) => fields[0] ?? "");
  }

  async function listedIds(query: string): Promise<string[]> {
    const response = await testRequest(app).get(`${LIST}${query}`).set("Cookie", analyst.cookie);
    return response.body.items.map((item: { id: string }) => item.id);
  }

  describe("the file", () => {
    it("has a BOM, the contract header, CRLF line ends, dotted codes and the download headers", async () => {
      const row = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: ago(2),
        updatedAt: ago(1),
        description: "Wireless headphones",
        status: "approved",
        suggestedCode: "8518300000",
        finalCode: "8518300090",
        overridden: true,
        confidence: 88.5,
        createdBy: "Mina Lee",
      });
      await database.pool.query(
        "UPDATE classifications SET sku = 'SKU-1', material = 'ABS', intended_use = 'Audio', origin = 'CN' WHERE id = $1",
        [row.id],
      );

      const result = await download();

      expect(result.status).toBe(200);
      expect([...result.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      expect(result.headers["content-type"]).toBe("text/csv; charset=utf-8");
      expect(result.headers["content-disposition"]).toBe(
        'attachment; filename="hs-copilot-classifications-2026-03-01.csv"',
      );
      expect(result.headers["cache-control"]).toBe("no-store");
      expect(result.headers["x-export-truncated"]).toBeUndefined();
      expect(result.text).toBe(
        `${HEADER}\r\n` +
          `${row.id},${ago(2).toISOString()},${ago(1).toISOString()},SKU-1,Wireless headphones,ABS,Audio,CN,US_HTS,8518.30.0000,8518.30.0090,true,88.5,approved,Mina Lee\r\n`,
      );
    });

    it("leaves a missing final code, sku and attributes empty and keeps a placeholder code empty", async () => {
      await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: ago(1),
        suggestedCode: "",
        status: "pending",
        confidence: 0,
      });

      const result = await download();

      expect(result.records).toHaveLength(1);
      const fields = result.records[0] ?? [];
      expect(fields.slice(3)).toEqual([
        "",
        "Wireless headphones",
        "",
        "",
        "",
        "US_HTS",
        "",
        "",
        "false",
        "0",
        "pending",
        "Mina Lee",
      ]);
    });

    it("quotes commas, quotes and line breaks and guards cells that start like a formula", async () => {
      const row = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: ago(1),
      });
      await database.pool.query(
        "UPDATE classifications SET description = $2, sku = $3, material = $4, created_by = $5 WHERE id = $1",
        [row.id, 'Cable, "USB-C"\nblack', "=SUM(1,2)", "@home", "-Mina"],
      );

      const result = await download();

      expect(result.text).toContain(`,"Cable, ""USB-C""\nblack",`);
      expect(result.text).toContain(`,"'=SUM(1,2)",`);
      expect(result.text).toContain(",'@home,");
      expect(result.text.trimEnd().endsWith(",'-Mina")).toBe(true);
      expect(result.records[0]?.slice(3, 6)).toEqual([
        "'=SUM(1,2)",
        'Cable, "USB-C"\nblack',
        "'@home",
      ]);
    });

    it("is the header row alone when nothing matches", async () => {
      const result = await download();

      expect(result.status).toBe(200);
      expect(result.text).toBe(`${HEADER}\r\n`);
    });
  });

  describe("access", () => {
    it.each(["admin", "reviewer", "analyst"] as const)("is open to the %s role", async (role) => {
      const cookie = { admin, reviewer, analyst }[role].cookie;
      expect((await download("", cookie)).status).toBe(200);
    });

    it("answers 401 without a session", async () => {
      const response = await testRequest(app).get(EXPORT);

      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("unauthenticated");
    });

    it("exports only the records of the workspace of the session", async () => {
      const mine = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: ago(1),
      });
      const other = await createSignedInUser(database, { now: clock.now() });
      const theirs = await insertClassification(database, {
        workspaceId: other.workspaceId,
        createdAt: ago(1),
      });

      expect(await exportedIds("")).toEqual([mine.id]);
      const theirDownload = await download("", other.cookie);
      expect(theirDownload.records.map((fields) => fields[0])).toEqual([theirs.id]);
    });

    it("leaves out an expired record, by the retention of the plan", async () => {
      const fresh = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: ago(29),
      });
      const expired = await insertClassification(database, {
        workspaceId: admin.workspaceId,
        createdAt: ago(30),
      });

      expect(await exportedIds("")).toEqual([fresh.id]);
      await database.pool.query("UPDATE workspaces SET plan = 'solo' WHERE id = $1", [
        admin.workspaceId,
      ]);
      expect(await exportedIds("?sort=createdAt")).toContain(expired.id);
    });
  });

  describe("filters and sort", () => {
    // Five records with ties on every sort field, so the keyset cursor and the tie
    // by id are exercised across chunks of two.
    const SPEC: readonly {
      id: string;
      created: number;
      updated: number;
      confidence: number;
      status: string;
      description: string;
    }[] = [
      { id: "1", created: 5, updated: 3, confidence: 50, status: "approved", description: "Shoes" },
      { id: "2", created: 4, updated: 3, confidence: 70, status: "rejected", description: "Bags" },
      { id: "3", created: 3, updated: 2, confidence: 70, status: "approved", description: "Shoe" },
      { id: "4", created: 3, updated: 1, confidence: 99.9, status: "pending", description: "Hats" },
      { id: "5", created: 1, updated: 1, confidence: 0, status: "approved", description: "Caps" },
    ];

    beforeEach(async () => {
      const limits = app.get(ExportLimits, { strict: false });
      limits.chunkSize = 2;
      for (const item of SPEC) {
        await insertClassification(database, {
          id: `00000000-0000-4000-8000-00000000000${item.id}`,
          workspaceId: admin.workspaceId,
          createdAt: ago(item.created),
          updatedAt: ago(item.updated),
          confidence: item.confidence,
          status: item.status,
          description: item.description,
        });
      }
    });

    it.each([
      "",
      "?sort=updatedAt",
      "?sort=-updatedAt",
      "?sort=createdAt",
      "?sort=-createdAt",
      "?sort=confidence",
      "?sort=-confidence",
      "?status=approved&sort=-confidence",
      "?search=shoe",
      "?status=rejected,pending",
    ])("lists the same records in the same order as the list for %j", async (query) => {
      const exported = await exportedIds(query);

      expect(exported.length).toBeGreaterThan(0);
      expect(exported).toEqual(await listedIds(`${query}${query === "" ? "?" : "&"}pageSize=500`));
    });

    it("reads every record once across chunks of two", async () => {
      const exported = await exportedIds("?sort=-confidence");

      expect(exported).toHaveLength(5);
      expect(new Set(exported).size).toBe(5);
    });

    it.each(["?sort=bogus", "?status=nope", "?expiring=maybe"])(
      "answers 422 for the bad query %j",
      async (query) => {
        const result = await download(query);

        expect(result.status).toBe(422);
      },
    );

    it("ignores page and pageSize", async () => {
      const result = await download("?page=2&pageSize=1");

      expect(result.status).toBe(200);
      expect(result.records).toHaveLength(5);
    });
  });

  describe("truncation", () => {
    beforeEach(async () => {
      const limits = app.get(ExportLimits, { strict: false });
      limits.maxRows = 3;
      limits.chunkSize = 2;
    });

    async function insertRows(total: number): Promise<void> {
      for (let index = 1; index <= total; index += 1) {
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(1),
          updatedAt: ago(1, index),
        });
      }
    }

    it("sends the first rows and X-Export-Truncated when there are more than the limit", async () => {
      await insertRows(5);

      const result = await download();

      expect(result.records).toHaveLength(3);
      expect(result.headers["x-export-truncated"]).toBe("true");
    });

    it("sends no flag when the matches are exactly the limit", async () => {
      await insertRows(3);

      const result = await download();

      expect(result.records).toHaveLength(3);
      expect(result.headers["x-export-truncated"]).toBeUndefined();
    });
  });

  describe("failures", () => {
    it("answers a normal JSON error when the first chunk fails", async () => {
      await insertClassification(database, { workspaceId: admin.workspaceId, createdAt: ago(1) });
      const repository = app.get(ClassificationRepository, { strict: false });
      vi.spyOn(repository, "listExportChunk").mockRejectedValue(new Error("boom"));
      vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      const response = await testRequest(app).get(EXPORT).set("Cookie", analyst.cookie);

      expect(response.status).toBe(500);
      expect(response.headers["content-type"]).toContain("application/json");
      expect(response.body.error.code).toBe("internal_error");
      expect(JSON.stringify(response.body)).not.toContain("boom");
    });

    it("ends the connection when a later chunk fails, and logs only the code", async () => {
      app.get(ExportLimits, { strict: false }).chunkSize = 2;
      for (let index = 1; index <= 5; index += 1) {
        await insertClassification(database, {
          workspaceId: admin.workspaceId,
          createdAt: ago(1),
          updatedAt: ago(1, index),
        });
      }
      const secret = "relation secret_table does not exist";
      const repository = app.get(ClassificationRepository, { strict: false });
      const original = repository.listExportChunk.bind(repository);
      let calls = 0;
      vi.spyOn(repository, "listExportChunk").mockImplementation((...args) => {
        calls += 1;
        return calls === 1
          ? original(...args)
          : Promise.reject(Object.assign(new Error(secret), { code: "42P01" }));
      });
      const logs = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

      await expect(download()).rejects.toBeDefined();

      await vi.waitFor(() => {
        expect(JSON.stringify(logs.mock.calls)).toContain("42P01");
      });
      expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    });
  });
});
