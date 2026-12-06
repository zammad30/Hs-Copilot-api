import type { TariffRepository } from "./tariff.repository.js";
import type { StoredTariffLine } from "./tariff.repository.js";
import { TariffService, buildSearchQuery } from "./tariff.service.js";

const EDITION = { editionLabel: "2026 Revision 3", source: "USITC HTS" };

function line(
  code: string,
  title: string,
  ancestors: string[] = [],
  fullTitle = title,
): StoredTariffLine {
  return { code, title, fullTitle, ancestors };
}

const LINES: StoredTariffLine[] = [
  line("85", "Electrical machinery"),
  line("8518", "Microphones and stands:"),
  line("851830", "Headphones and earphones:", ["Microphones and stands:"]),
  line("8518302000", "Headphones for sample purposes", [
    "Microphones and stands:",
    "Headphones and earphones:",
    "Other:",
  ]),
];

function repository(overrides: Partial<Record<keyof TariffRepository, unknown>> = {}) {
  return {
    findCurrentEdition: vi.fn().mockResolvedValue(EDITION),
    hasLeaf: vi.fn((_jurisdiction: string, code: string) => Promise.resolve(code === "8518302000")),
    findLines: vi.fn((_jurisdiction: string, codes: string[]) =>
      Promise.resolve(LINES.filter((item) => codes.includes(item.code))),
    ),
    searchLeaves: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function serviceWith(repo: ReturnType<typeof repository>): TariffService {
  return new TariffService(repo as unknown as TariffRepository);
}

// No imported data: the sample behavior of Phase 5.
const noData = () =>
  serviceWith(repository({ findCurrentEdition: vi.fn().mockResolvedValue(undefined) }));
const service = noData();

describe("TariffService without imported data", () => {
  it.each(["US_HTS"] as const)("has a verified source for %s", (jurisdiction) => {
    expect(service.hasVerifiedSource(jurisdiction)).toBe(true);
  });

  it.each(["EU_CN", "UK_UKGT", "CA_CCT", "AU_WT", "TR_GTIP"] as const)(
    "has no verified source for %s",
    (jurisdiction) => {
      expect(service.hasVerifiedSource(jurisdiction)).toBe(false);
    },
  );

  it("has no real data, and never asks the database for a destination without a source", async () => {
    const repo = repository();
    const asked = serviceWith(repo);

    expect(await service.hasRealData("US_HTS")).toBe(false);
    expect(await asked.hasRealData("UK_UKGT")).toBe(false);
    expect(repo.findCurrentEdition).not.toHaveBeenCalled();
  });

  it("checks the length rule of the destination and hands back the digits", async () => {
    expect(await service.checkImportCode("US_HTS", "8518.30.0000")).toEqual({
      isValid: true,
      digits: "8518300000",
    });
    expect(await service.checkImportCode("TR_GTIP", "8518.30.0000")).toEqual({
      isValid: false,
      message: "Code must have 12 digits",
    });
  });

  it("gives the sample path from the resolver", async () => {
    const resolve = await service.pathResolver("US_HTS", ["8518300000"]);

    expect(resolve("8518300000").every((level) => level.isSample === true)).toBe(true);
  });

  it("finds no candidates", async () => {
    expect(await service.searchCandidates("US_HTS", "headphones", 3)).toBeUndefined();
  });

  describe("buildPath", () => {
    it("lists chapter, heading, subheading and national line in the dotted form", () => {
      const path = service.buildPath("US_HTS", "8518300000");
      expect(path.map((level) => [level.level, level.code])).toEqual([
        ["chapter", "85"],
        ["heading", "8518"],
        ["subheading", "8518.30"],
        ["national", "8518.30.0000"],
      ]);
    });

    it("ends with the full code of the destination, 8 digits for the EU CN level, 12 for Turkey", () => {
      expect(service.buildPath("EU_CN", "85183000").at(-1)?.code).toBe("8518.30.00");
      expect(service.buildPath("TR_GTIP", "851830000000").at(-1)?.code).toBe("8518.30.000000");
    });

    it("marks every level as sample data and never presents a title as real", () => {
      for (const level of service.buildPath("UK_UKGT", "8518300000")) {
        expect(level.isSample).toBe(true);
        expect(level.title).toContain("sample");
      }
    });

    it("has no national level for a 6 digit code, and refuses what is not a code", () => {
      expect(service.buildPath("US_HTS", "851830").map((level) => level.level)).toEqual([
        "chapter",
        "heading",
        "subheading",
      ]);
      for (const bad of ["", "8518", "85183000000000", "8518.30.0000", "85a8300000"]) {
        expect(() => service.buildPath("US_HTS", bad)).toThrow(RangeError);
      }
    });
  });
});

describe("TariffService with imported data", () => {
  describe("checkImportCode", () => {
    it.each([
      ["a leaf line", "8518.30.2000", { isValid: true, digits: "8518302000" }],
      [
        "a code that is not in the tariff",
        "8518.30.9999",
        { isValid: false, message: "Unknown code for this destination" },
      ],
      [
        "a code of the wrong length",
        "8518.30",
        { isValid: false, message: "Code must have 10 digits" },
      ],
      ["a code that is not digits", "85x8", { isValid: false, message: "Invalid code format" }],
    ])("answers %s", async (_name, input, expected) => {
      expect(await serviceWith(repository()).checkImportCode("US_HTS", input)).toEqual(expected);
    });

    it("looks the tariff up only after the length rule passed, on the given transaction", async () => {
      const repo = repository();
      const tx = {} as never;

      await serviceWith(repo).checkImportCode("US_HTS", "8518", tx);
      expect(repo.hasLeaf).not.toHaveBeenCalled();

      await serviceWith(repo).checkImportCode("US_HTS", "8518302000", tx);
      expect(repo.hasLeaf).toHaveBeenCalledWith("US_HTS", "8518302000", tx);
    });

    it("keeps the length rule alone for a destination without a source", async () => {
      const repo = repository();

      const result = await serviceWith(repo).checkImportCode("UK_UKGT", "8518309999");

      expect(result).toEqual({ isValid: true, digits: "8518309999" });
      expect(repo.hasLeaf).not.toHaveBeenCalled();
    });
  });

  describe("pathResolver", () => {
    it("loads every prefix of the codes in one query", async () => {
      const repo = repository();

      await serviceWith(repo).pathResolver("US_HTS", ["8518302000"]);

      expect(repo.findLines).toHaveBeenCalledTimes(1);
      const codes =
        (repo.findLines as unknown as { mock: { calls: string[][][] } }).mock.calls[0]?.[1] ?? [];
      expect([...codes].sort((a, b) => a.localeCompare(b))).toEqual([
        "85",
        "8518",
        "851830",
        "8518302000",
      ]);
    });

    it("builds the path with titles from the tariff and isSample false for found levels", async () => {
      const resolve = await serviceWith(repository()).pathResolver("US_HTS", ["8518302000"]);

      expect(resolve("8518302000")).toEqual([
        { level: "chapter", code: "85", title: "Electrical machinery", isSample: false },
        { level: "heading", code: "8518", title: "Microphones and stands:", isSample: false },
        {
          level: "subheading",
          code: "8518.30",
          title: "Headphones and earphones:",
          isSample: false,
        },
        {
          level: "national",
          code: "8518.30.2000",
          title: "Other: > Headphones for sample purposes",
          isSample: false,
        },
      ]);
    });

    it("marks a level whose title is not in the data as sample, with a plain label", async () => {
      const repo = repository({
        findLines: vi.fn().mockResolvedValue(LINES.filter((item) => item.code.length > 2)),
      });

      const resolve = await serviceWith(repo).pathResolver("US_HTS", ["8518302000"]);

      expect(
        resolve("8518302000").map((level) => [level.level, level.title, level.isSample]),
      ).toEqual([
        ["chapter", "Chapter 85", true],
        ["heading", "Microphones and stands:", false],
        ["subheading", "Headphones and earphones:", false],
        ["national", "Other: > Headphones for sample purposes", false],
      ]);
    });

    it("takes the subheading title from the group text when the 6 digit line is missing", async () => {
      const repo = repository({
        findLines: vi.fn().mockResolvedValue(LINES.filter((item) => item.code !== "851830")),
      });

      const resolve = await serviceWith(repo).pathResolver("US_HTS", ["8518302000"]);

      expect(resolve("8518302000")[2]).toMatchObject({
        title: "Headphones and earphones:",
        isSample: false,
      });
    });

    it("falls back to the sample path for a code that was not loaded or is not in the tariff", async () => {
      const resolve = await serviceWith(repository()).pathResolver("US_HTS", ["8518302000"]);

      expect(resolve("8518309999").every((level) => level.isSample === true)).toBe(true);
    });

    it("does not ask the database for an empty list", async () => {
      const repo = repository();

      await serviceWith(repo).pathResolver("US_HTS", []);

      expect(repo.findCurrentEdition).not.toHaveBeenCalled();
    });
  });

  describe("searchCandidates", () => {
    it("returns the edition and the hits with the national title and the heading text", async () => {
      const repo = repository({
        searchLeaves: vi.fn().mockResolvedValue([{ ...LINES[3], rank: 0.7 }]),
      });

      const result = await serviceWith(repo).searchCandidates("US_HTS", "Wireless Headphones!", 3);

      expect(repo.searchLeaves).toHaveBeenCalledWith(
        "US_HTS",
        "wireless or headphones",
        3,
        undefined,
      );
      expect(result).toEqual({
        ...EDITION,
        candidates: [
          {
            code: "8518302000",
            title: "Other: > Headphones for sample purposes",
            headingText: "Microphones and stands:",
            rank: 0.7,
          },
        ],
      });
    });

    it("is undefined for a text without words, a destination without a source and no hits", async () => {
      const repo = repository();
      const subject = serviceWith(repo);

      expect(await subject.searchCandidates("US_HTS", "12 !! a", 3)).toBeUndefined();
      expect(await subject.searchCandidates("UK_UKGT", "headphones", 3)).toBeUndefined();
      expect(await subject.searchCandidates("US_HTS", "headphones", 3)).toBeUndefined();
      expect(repo.searchLeaves).toHaveBeenCalledTimes(1);
    });
  });
});

describe("buildSearchQuery", () => {
  it.each([
    ["Wireless Bluetooth HEADPHONES", "wireless or bluetooth or headphones"],
    ["Cotton t-shirt, 100% cotton", "cotton or shirt"],
    ["a b 12 !!", ""],
    ["", ""],
    ["Café crème", "caf"],
    [
      "one two three four five six seven eight nine ten eleven twelve thirteen",
      "one or two or three or four or five or six or seven or eight or nine or ten or eleven or twelve",
    ],
  ])("turns %j into %j", (text, expected) => {
    expect(buildSearchQuery(text)).toBe(expected);
  });
});
