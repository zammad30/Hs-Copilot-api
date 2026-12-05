import { checkImportCode } from "../../common/hs-code/hs-code.js";
import type { TariffSearchResult, TariffService } from "../tariff/tariff.service.js";
import { StubClassificationEngine } from "./stub-classification-engine.js";

// No tariff data: the sample behavior, as in Phase 5.
const noData = { searchCandidates: vi.fn().mockResolvedValue(undefined) };
const engine = new StubClassificationEngine(noData as unknown as TariffService);

const FOUND: TariffSearchResult = {
  editionLabel: "2026 Revision 3",
  source: "USITC HTS",
  candidates: [
    {
      code: "8518302000",
      title: "Other: > Headphones",
      headingText: "Microphones and stands:",
      rank: 0.9,
    },
    {
      code: "8518301000",
      title: "Telephone headsets",
      headingText: "Microphones and stands:",
      rank: 0.5,
    },
  ],
};

function classify(description: string, jurisdiction: "US_HTS" | "EU_CN" | "TR_GTIP" = "US_HTS") {
  return engine.classify({ description, attributes: {}, jurisdiction });
}

describe("StubClassificationEngine", () => {
  it.each([
    ["Wireless Bluetooth HEADPHONES with case", "8518300000"],
    ["a smartphone, 6.1 inch", "8517130000"],
    ["15 inch laptop", "8471300000"],
    ["Cotton T-shirt, white", "6109100000"],
    ["running shoe for children", "6404110000"],
    ["roasted coffee beans", "0901210000"],
    ["plastic bucket", "3926900000"],
  ])("suggests the sample code for %j", async (description, code) => {
    const result = await classify(description);
    expect(result.suggestedCode).toBe(code);
    expect(result.candidates[0]?.code).toBe(code);
  });

  it("is deterministic: the same input gives the same result", async () => {
    expect(await classify("Wireless headphones")).toEqual(await classify("Wireless headphones"));
  });

  it("also reads the material and the intended use", async () => {
    const result = await engine.classify({
      description: "A small gadget",
      attributes: { intendedUse: "Bluetooth earbuds" },
      jurisdiction: "US_HTS",
    });
    expect(result.suggestedCode).toBe("8518300000");
  });

  it("ranks three candidates by confidence, one decimal, 0 to 100, the first one suggested", async () => {
    const result = await classify("headphones");
    expect(result.candidates).toHaveLength(3);
    const confidences = result.candidates.map((candidate) => candidate.confidence);
    expect(confidences).toEqual([88.5, 7.5, 3]);
    expect(result.confidence).toBe(88.5);
    expect([...confidences].sort((a, b) => b - a)).toEqual(confidences);
    for (const value of confidences) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(100);
      expect(Math.round(value * 10) / 10).toBe(value);
    }
  });

  it("gives low confidence to the generic code when no keyword matches", async () => {
    const result = await classify("an unknown thing");
    expect(result.suggestedCode).toBe("3926900000");
    expect(result.confidence).toBe(41);
  });

  it("gives codes that fit the length rule of each destination", async () => {
    for (const jurisdiction of ["US_HTS", "EU_CN", "TR_GTIP"] as const) {
      const result = await classify("coffee", jurisdiction);
      for (const candidate of result.candidates) {
        expect(checkImportCode(jurisdiction, candidate.code).isValid).toBe(true);
      }
    }
  });

  it("marks everything as sample data: the model, the evidence, the titles and the text", async () => {
    const result = await classify("headphones");
    expect(result.model).toEqual({ version: "stub-1", isSample: true });
    expect(result.evidence.length).toBeGreaterThan(0);
    for (const item of result.evidence) {
      expect(item.isSample).toBe(true);
      expect(item.sourceUrl).toBeUndefined();
    }
    for (const candidate of result.candidates) {
      expect(candidate.title).toContain("(sample)");
      expect(JSON.stringify(candidate.reasoning)).toContain("sample data");
    }
  });

  describe("with imported tariff data", () => {
    const search = vi.fn().mockResolvedValue(FOUND);
    const real = new StubClassificationEngine({
      searchCandidates: search,
    } as unknown as TariffService);

    it("suggests the real codes in rank order, with real tariff evidence and no ruling", async () => {
      const result = await real.classify({
        description: "Wireless headphones",
        attributes: { material: "ABS" },
        jurisdiction: "US_HTS",
      });

      expect(search).toHaveBeenCalledWith("US_HTS", "wireless headphones abs", 3);
      expect(result.suggestedCode).toBe("8518302000");
      expect(result.candidates.map((candidate) => [candidate.code, candidate.confidence])).toEqual([
        ["8518302000", 88.5],
        ["8518301000", 7.5],
      ]);
      expect(result.evidence).toEqual([
        {
          kind: "tariff_text",
          title: "Heading 8518 (USITC HTS)",
          reference: "USITC HTS 2026 Revision 3, 8518.30.2000",
          excerpt: "Microphones and stands:",
          sourceUrl: "https://hts.usitc.gov/",
          isSample: false,
        },
      ]);
    });

    it("keeps the model marked as sample and says the confidence is not a probability", async () => {
      const result = await real.classify({
        description: "Wireless headphones",
        attributes: {},
        jurisdiction: "US_HTS",
      });

      expect(result.model).toEqual({ version: "stub-1", isSample: true });
      expect(JSON.stringify(result.candidates[0]?.reasoning)).toContain("not a model probability");
      expect(result.steps.map((step) => step.id)).toEqual(["extract", "search", "notes", "rank"]);
    });

    it("falls back to the sample result when nothing matches", async () => {
      const none = new StubClassificationEngine({
        searchCandidates: vi.fn().mockResolvedValue(undefined),
      } as unknown as TariffService);

      const result = await none.classify({
        description: "an unknown thing",
        attributes: {},
        jurisdiction: "US_HTS",
      });

      expect(result.suggestedCode).toBe("3926900000");
      expect(result.evidence.every((item) => item.isSample)).toBe(true);
    });
  });

  it("returns the four steps of a finished run, with the fixed slugs, all done", async () => {
    const result = await classify("headphones");
    expect(result.steps.map((step) => [step.id, step.state])).toEqual([
      ["extract", "done"],
      ["search", "done"],
      ["notes", "done"],
      ["rank", "done"],
    ]);
    expect(result.steps.map((step) => step.title)).toEqual([
      "Extract product attributes",
      "Search tariff headings",
      "Apply heading notes",
      "Rank candidates",
    ]);
  });
});
