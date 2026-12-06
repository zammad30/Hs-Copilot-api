import { readFileSync } from "node:fs";
import { NestFactory } from "@nestjs/core";
import type { INestApplicationContext } from "@nestjs/common";
import { AppConfigModule } from "../src/config/app-config.module.js";
import { buildTariffImportAppConfig } from "../src/config/tariff-import-guard.js";
import { DatabaseModule } from "../src/database/database.module.js";
import { TariffImportModule } from "../src/modules/tariff/tariff-import.module.js";
import { TariffImportService } from "../src/modules/tariff/tariff-import.service.js";
import { TariffRepository } from "../src/modules/tariff/tariff.repository.js";
import { createTestDatabase } from "./support/test-database.js";
import type { TestDatabase } from "./support/test-database.js";
import { DATABASE_TEST_TIMEOUT_MS } from "./support/timeouts.js";

const FIXTURE_TEXT = readFileSync(
  new URL("./fixtures/usitc-hts-sample.json", import.meta.url),
  "utf8",
);
const FIXTURE = new TextEncoder().encode(FIXTURE_TEXT);
const CHANGED = new TextEncoder().encode(
  FIXTURE_TEXT.replace("Decaffeinated, not roasted", "Decaffeinated green beans"),
);

describe("tariff import and tariff repository (e2e)", () => {
  let database: TestDatabase;
  let context: INestApplicationContext;
  let importer: TariffImportService;
  let repository: TariffRepository;

  beforeAll(async () => {
    database = await createTestDatabase();
    const config = buildTariffImportAppConfig({ nodeEnv: "test", directUrl: database.url });
    context = await NestFactory.createApplicationContext(
      {
        module: TariffImportModule,
        imports: [AppConfigModule.forRoot(config), DatabaseModule.forRoot(config.database)],
      },
      { logger: false },
    );
    importer = context.get(TariffImportService);
    repository = context.get(TariffRepository);
  }, DATABASE_TEST_TIMEOUT_MS);

  afterAll(async () => {
    await context.close();
    await database.close();
  }, DATABASE_TEST_TIMEOUT_MS);

  beforeEach(async () => {
    await database.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function scalar(query: string, params: unknown[] = []): Promise<number> {
    const result = await database.pool.query<{ value: string }>(query, params);
    return Number(result.rows[0]?.value);
  }

  describe("the import", () => {
    it("stores the lines of the fixture as the current edition", async () => {
      const result = await importer.importFile("US_HTS", FIXTURE, "Fixture 1");

      expect(result).toEqual({ status: "imported", lineCount: 29, leafCount: 11 });
      expect(await scalar("SELECT count(*) AS value FROM tariff_lines")).toBe(29);
      expect(await scalar("SELECT count(*) AS value FROM tariff_lines WHERE is_leaf")).toBe(11);
      const editions = await database.pool.query(
        "SELECT jurisdiction, source, edition_label, line_count, is_current, checksum FROM tariff_editions",
      );
      expect(editions.rows).toHaveLength(1);
      expect(editions.rows[0]).toMatchObject({
        jurisdiction: "US_HTS",
        source: "USITC HTS",
        edition_label: "Fixture 1",
        line_count: 29,
        is_current: true,
      });
      expect(editions.rows[0].checksum).toMatch(/^[0-9a-f]{64}$/);
    });

    it("does nothing for a file with the same checksum", async () => {
      await importer.importFile("US_HTS", FIXTURE, "Fixture 1");

      const again = await importer.importFile("US_HTS", FIXTURE, "A different label");

      expect(again).toEqual({ status: "unchanged", lineCount: 29 });
      expect(await scalar("SELECT count(*) AS value FROM tariff_editions")).toBe(1);
      const label = await database.pool.query("SELECT edition_label FROM tariff_editions");
      expect(label.rows[0].edition_label).toBe("Fixture 1");
    });

    it("replaces the old edition with a changed file in one step", async () => {
      await importer.importFile("US_HTS", FIXTURE, "Fixture 1");

      const result = await importer.importFile("US_HTS", CHANGED, "Fixture 2");

      expect(result.status).toBe("imported");
      expect(await scalar("SELECT count(*) AS value FROM tariff_editions")).toBe(1);
      expect(await scalar("SELECT count(*) AS value FROM tariff_lines")).toBe(29);
      const rows = await database.pool.query(
        "SELECT e.edition_label, e.is_current, l.title FROM tariff_lines l JOIN tariff_editions e ON e.id = l.edition_id WHERE l.code = '0901120000'",
      );
      expect(rows.rows).toEqual([
        { edition_label: "Fixture 2", is_current: true, title: "Decaffeinated green beans" },
      ]);
    });

    it.each([
      ["a file that is not JSON", "not json"],
      ["a file with a bad record", JSON.stringify([{ htsno: "0101.21.00.10", indent: "3" }])],
    ])("refuses %s and keeps the old edition current", async (_name, text) => {
      await importer.importFile("US_HTS", FIXTURE, "Fixture 1");

      await expect(
        importer.importFile("US_HTS", new TextEncoder().encode(text), "Broken"),
      ).rejects.toMatchObject({ name: "TariffParseError" });

      expect(await scalar("SELECT count(*) AS value FROM tariff_editions WHERE is_current")).toBe(
        1,
      );
      expect(await scalar("SELECT count(*) AS value FROM tariff_lines")).toBe(29);
    });

    it("refuses a file that is not UTF-8", async () => {
      await expect(
        importer.importFile("US_HTS", new Uint8Array([0xff, 0xfe, 0xfd]), "Bytes"),
      ).rejects.toMatchObject({ name: "TariffParseError" });
    });

    it("rolls back everything when the lines cannot be written", async () => {
      await importer.importFile("US_HTS", FIXTURE, "Fixture 1");
      vi.spyOn(repository, "insertLines").mockRejectedValue(new Error("disk full"));

      await expect(importer.importFile("US_HTS", CHANGED, "Fixture 2")).rejects.toThrow(
        "disk full",
      );

      const rows = await database.pool.query(
        "SELECT edition_label, is_current FROM tariff_editions",
      );
      expect(rows.rows).toEqual([{ edition_label: "Fixture 1", is_current: true }]);
      expect(await scalar("SELECT count(*) AS value FROM tariff_lines")).toBe(29);
    });
  });

  describe("the tables", () => {
    async function insertEdition(
      overrides: Partial<{
        jurisdiction: string;
        checksum: string;
        isCurrent: boolean;
        lineCount: number;
      }>,
    ): Promise<void> {
      const values = {
        jurisdiction: "US_HTS",
        checksum: "a".repeat(64),
        isCurrent: true,
        lineCount: 1,
        ...overrides,
      };
      await database.pool.query(
        "INSERT INTO tariff_editions (jurisdiction, source, edition_label, checksum, line_count, is_current) VALUES ($1, 's', 'l', $2, $3, $4)",
        [values.jurisdiction, values.checksum, values.lineCount, values.isCurrent],
      );
    }

    it("allows one current edition per destination and one row per checksum", async () => {
      await insertEdition({});

      await expect(insertEdition({ checksum: "b".repeat(64) })).rejects.toMatchObject({
        constraint: "tariff_editions_one_current_idx",
      });
      await expect(insertEdition({ isCurrent: false })).rejects.toMatchObject({
        constraint: "tariff_editions_jurisdiction_checksum_key",
      });
      await insertEdition({ checksum: "c".repeat(64), isCurrent: false });
    });

    it.each([
      ["an unknown destination", { jurisdiction: "XX" }, "tariff_editions_jurisdiction_valid"],
      [
        "a checksum that is not 64 lowercase hex characters",
        { checksum: "ABC" },
        "tariff_editions_checksum_format",
      ],
      ["a line count of 0", { lineCount: 0 }, "tariff_editions_line_count_valid"],
    ])("refuses %s", async (_name, overrides, constraint) => {
      await expect(insertEdition(overrides)).rejects.toMatchObject({ constraint });
    });

    it.each(["8", "851", "abcd", "85183000001"])("refuses the line code %j", async (code) => {
      await insertEdition({});
      const edition = await database.pool.query("SELECT id FROM tariff_editions");

      await expect(
        database.pool.query(
          "INSERT INTO tariff_lines (edition_id, code, title, full_title, ancestors, is_leaf, position) VALUES ($1, $2, 't', 't', '{}', false, 1)",
          [edition.rows[0].id, code],
        ),
      ).rejects.toMatchObject({ constraint: "tariff_lines_code_format" });
    });
  });

  describe("reads", () => {
    beforeEach(async () => {
      await importer.importFile("US_HTS", FIXTURE, "Fixture 1");
    });

    it.each([
      ["a statistical line", "8518302000", true],
      ["a tariff line of 8 digits", "85183020", false],
      ["a heading", "8518", false],
      ["a code that is not in the edition", "8518309999", false],
    ])("hasLeaf for %s", async (_name, code, expected) => {
      expect(await repository.hasLeaf("US_HTS", code)).toBe(expected);
    });

    it("has no leaves for a destination without data", async () => {
      expect(await repository.hasLeaf("UK_UKGT", "8518302000")).toBe(false);
    });

    it("finds lines of any level by code, in code order", async () => {
      const lines = await repository.findLines("US_HTS", ["8518302000", "8518", "851830", "99"]);

      expect(lines.map((line) => line.code)).toEqual(["8518", "851830", "8518302000"]);
      expect(lines[0]?.title).toMatch(/^Microphones and stands/);
      expect(await repository.findLines("US_HTS", [])).toEqual([]);
    });

    it("reads the current edition only", async () => {
      await importer.importFile("US_HTS", CHANGED, "Fixture 2");

      const edition = await repository.findCurrentEdition("US_HTS");

      expect(edition?.editionLabel).toBe("Fixture 2");
      expect(await repository.findCurrentEdition("EU_CN")).toBeUndefined();
    });

    it.each([
      ["roasted whole", ["0901210040"]],
      ["footwear", ["6403916030", "6403916060"]],
      [
        "coffee or footwear",
        ["0901110010", "0901110020", "0901120000", "0901210040", "6403916030", "6403916060"],
      ],
      ["xyzzy", []],
      ["", []],
      ['"unterminated & | ! (', []],
    ])("searches the leaves for %j", async (query, expected) => {
      const hits = await repository.searchLeaves("US_HTS", query, 20);

      expect(hits.map((hit) => hit.code).sort()).toEqual(expected);
    });

    it("orders by rank, then by code, and honours the limit", async () => {
      const hits = await repository.searchLeaves("US_HTS", "headphones or earphones", 20);

      expect(hits).toHaveLength(3);
      for (const [index, hit] of hits.entries()) {
        const next = hits[index + 1];
        if (next !== undefined) {
          expect(hit.rank).toBeGreaterThanOrEqual(next.rank);
          if (hit.rank === next.rank) {
            expect(hit.code < next.code).toBe(true);
          }
        }
      }
      expect(await repository.searchLeaves("US_HTS", "coffee", 2)).toHaveLength(2);
    });

    it("never returns group lines, only leaves", async () => {
      const hits = await repository.searchLeaves("US_HTS", "microphones", 50);

      expect(hits.every((hit) => hit.code.length === 10)).toBe(true);
    });
  });
});
