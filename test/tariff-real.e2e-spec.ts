import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { parseUsitcHts } from "../src/modules/tariff/usitc-hts-parser.js";
import { createTestApp } from "./support/create-test-app.js";
import { FakeClock } from "./support/fake-clock.js";
import { createSignedInUser } from "./support/signed-in-user.js";
import type { SignedInUser } from "./support/signed-in-user.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { testRequest } from "./support/test-request.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const CLASSIFICATIONS = "/api/v1/classifications";
const START = "2026-03-01T12:00:00.000Z";
const LEAVES = ["8518301000", "8518302000", "8518402000"];
const FIXTURE = readFileSync(new URL("./fixtures/usitc-hts-sample.json", import.meta.url), "utf8");

describe("real tariff data behind the classification routes (e2e)", () => {
  let database: TestDatabase;
  let app: NestExpressApplication;
  let reviewer: SignedInUser;

  beforeAll(async () => {
    database = await createTestDatabase();
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
    const clock = new FakeClock(START);
    app = await createTestApp({ databaseUrl: database.url, clock });
    reviewer = await createSignedInUser(database, { now: clock.now(), role: "reviewer" });
    // An override reads the review rules of the workspace.
    await database.pool.query(
      "INSERT INTO review_rules (workspace_id, created_at, updated_at) VALUES ($1, $2, $2)",
      [reviewer.workspaceId, clock.now()],
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  // The fixture as the current US_HTS edition, written straight into the tables.
  async function loadTariff(): Promise<void> {
    const editionId = randomUUID();
    const lines = parseUsitcHts(FIXTURE);
    await database.pool.query(
      "INSERT INTO tariff_editions (id, jurisdiction, source, edition_label, checksum, line_count, is_current) VALUES ($1, 'US_HTS', 'USITC HTS', 'Fixture 1', $2, $3, true)",
      [editionId, "a".repeat(64), lines.length],
    );
    for (const line of lines) {
      await database.pool.query(
        "INSERT INTO tariff_lines (edition_id, code, title, full_title, ancestors, is_leaf, position) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [
          editionId,
          line.code,
          line.title,
          line.fullTitle,
          line.ancestors,
          line.isLeaf,
          line.position,
        ],
      );
    }
  }

  async function create(description: string, jurisdiction: string): Promise<string> {
    const response = await testRequest(app)
      .post(CLASSIFICATIONS)
      .set("Cookie", reviewer.cookie)
      .send({ description, attributes: {}, jurisdiction });
    expect(response.status).toBe(201);
    return response.body.classificationId;
  }

  async function read(id: string) {
    const response = await testRequest(app)
      .get(`${CLASSIFICATIONS}/${id}`)
      .set("Cookie", reviewer.cookie);
    expect(response.status).toBe(200);
    return response.body;
  }

  function decide(id: string, body: object) {
    return testRequest(app)
      .post(`${CLASSIFICATIONS}/${id}/decision`)
      .set("Cookie", reviewer.cookie)
      .send(body);
  }

  describe("create", () => {
    it("suggests real leaf codes with real tariff evidence, no ruling, and keeps the model sample", async () => {
      await loadTariff();

      const record = await read(await create("Wireless headphones", "US_HTS"));

      const codes = record.candidates.map((candidate: { code: string }) =>
        candidate.code.replaceAll(".", ""),
      );
      expect(codes.length).toBeGreaterThan(0);
      for (const code of codes) {
        expect(LEAVES).toContain(code);
      }
      expect(record.evidence).toHaveLength(1);
      expect(record.evidence[0]).toMatchObject({
        kind: "tariff_text",
        isSample: false,
        sourceUrl: "https://hts.usitc.gov/",
      });
      expect(record.evidence[0].reference).toContain("Fixture 1");
      expect(record.model).toEqual({ version: "stub-1", isSample: true });
    });

    it("builds the path with real titles, and marks the chapter as sample when the source has no chapter title", async () => {
      await loadTariff();

      const record = await read(await create("Wireless headphones", "US_HTS"));

      const levels = Object.fromEntries(
        record.path.map((level: { level: string }) => [level.level, level]),
      );
      expect(levels.chapter).toMatchObject({ code: "85", title: "Chapter 85", isSample: true });
      expect(levels.heading).toMatchObject({ code: "8518", isSample: false });
      expect(levels.heading.title).toMatch(/^Microphones and stands/);
      expect(levels.national).toMatchObject({ code: record.suggestedCode, isSample: false });
    });

    it("keeps the sample result for a description that matches nothing", async () => {
      await loadTariff();

      const record = await read(await create("zzqx quuxfoo", "US_HTS"));

      expect(record.evidence.every((item: { isSample: boolean }) => item.isSample)).toBe(true);
      expect(record.path.every((level: { isSample: boolean }) => level.isSample)).toBe(true);
    });

    it("keeps the sample result for a destination without a verified source", async () => {
      await loadTariff();

      const record = await read(await create("Wireless headphones", "EU_CN"));

      expect(record.evidence.map((item: { kind: string }) => item.kind)).toEqual([
        "tariff_text",
        "ruling",
      ]);
      expect(record.evidence.every((item: { isSample: boolean }) => item.isSample)).toBe(true);
      expect(record.path.every((level: { isSample: boolean }) => level.isSample)).toBe(true);
      expect(record.suggestedCode).toBe("8518.30.0000");
    });

    it("keeps the sample result for US_HTS while no tariff data is imported", async () => {
      const record = await read(await create("Wireless headphones", "US_HTS"));

      expect(record.suggestedCode).toBe("8518.30.0000");
      expect(record.evidence.every((item: { isSample: boolean }) => item.isSample)).toBe(true);
    });
  });

  describe("decisions that carry a code", () => {
    async function realRecord(): Promise<string> {
      await loadTariff();
      return create("Wireless headphones", "US_HTS");
    }

    it.each([
      ["approve", { action: "approve", code: "8518.30.9999" }],
      ["override", { action: "override", code: "8518.30.9999", reason: "Checked" }],
    ] as const)("is a 422 on `code` for an unknown code in %s", async (_name, body) => {
      const id = await realRecord();

      const response = await decide(id, body);

      expect(response.status).toBe(422);
      expect(response.body.error.details.issues).toEqual([
        { path: "code", message: "Unknown code for this destination" },
      ]);
      expect((await read(id)).status).toBe("needs_review");
    });

    it("rejects a code that is a heading, not a leaf line", async () => {
      const id = await realRecord();

      const response = await decide(id, { action: "approve", code: "8518.30.20" });

      expect(response.status).toBe(422);
    });

    it("accepts a leaf line, with or without dots, and stores its real path", async () => {
      const id = await realRecord();

      const response = await decide(id, {
        action: "override",
        code: "8518302000",
        reason: "Matches the line text",
      });

      expect(response.status).toBe(200);
      expect(response.body.finalCode).toBe("8518.30.2000");
      expect(response.body.path.at(-1)).toMatchObject({
        code: "8518.30.2000",
        title: "Other: > Headphones and earphones for sample purposes",
        level: "national",
        isSample: false,
      });
    });

    it("keeps the length rule alone for a record of a sample destination", async () => {
      await loadTariff();
      const id = await create("Wireless headphones", "EU_CN");

      const response = await decide(id, { action: "approve", code: "8518.30.99" });

      expect(response.status).toBe(200);
    });

    it("approves with the suggested code and an unknown code is not checked for a reject or undo", async () => {
      const id = await realRecord();

      expect((await decide(id, { action: "approve" })).status).toBe(200);
      expect((await decide(id, { action: "reject", reason: "No" })).status).toBe(200);
      expect((await decide(id, { action: "undo" })).status).toBe(200);
    });
  });
});
