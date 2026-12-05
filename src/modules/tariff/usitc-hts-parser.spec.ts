import { readFileSync } from "node:fs";
import {
  cleanDescription,
  HTS_MAX_PROBLEMS,
  TariffParseError,
  parseUsitcHts,
} from "./usitc-hts-parser.js";

const FIXTURE = readFileSync(
  new URL("../../../test/fixtures/usitc-hts-sample.json", import.meta.url),
  "utf8",
);

function problemsOf(text: string): readonly string[] {
  try {
    parseUsitcHts(text);
  } catch (error) {
    if (error instanceof TariffParseError) {
      return error.problems;
    }
    throw error;
  }
  throw new Error("Expected the file to be refused");
}

function records(...items: object[]): string {
  return JSON.stringify(items);
}

const LEAF = { htsno: "0101.21.00.10", indent: "3", description: "Leaf" };

describe("parseUsitcHts with the fixture", () => {
  const lines = parseUsitcHts(FIXTURE);

  it("keeps the coded lines and leaves group headings out", () => {
    expect(lines).toHaveLength(29);
    expect(lines.filter((line) => line.isLeaf)).toHaveLength(11);
    expect(lines.map((line) => line.position)).toEqual(lines.map((_line, index) => index + 1));
  });

  it("stores codes as digits and marks only 10 digit lines as leaves", () => {
    const byCode = new Map(lines.map((line) => [line.code, line]));
    expect(byCode.get("0901")?.isLeaf).toBe(false);
    expect(byCode.get("851830")?.isLeaf).toBe(false);
    expect(byCode.get("99038801")?.isLeaf).toBe(false);
    expect(byCode.get("8518302000")?.isLeaf).toBe(true);
  });

  it("removes markup and decodes entities", () => {
    const byCode = new Map(lines.map((line) => [line.code, line]));
    expect(byCode.get("0901110010")?.title).toBe("Arabica coffee, grown for sample purposes");
    expect(byCode.get("0901210040")?.title).toBe("Roasted whole beans & ground coffee");
  });

  it("builds the ancestors from the indent, group headings included", () => {
    const byCode = new Map(lines.map((line) => [line.code, line]));
    const line = byCode.get("6403916030");
    expect(line?.title).toBe("Men's");
    expect(line?.ancestors).toEqual([
      "Footwear with outer soles of rubber, plastics, leather or composition leather and uppers of leather:",
      "Covering the ankle:",
      "Other:",
      "Sports footwear for sample purposes",
    ]);
    expect(line?.fullTitle).toBe(`${line?.ancestors.join(" > ")} > Men's`);
  });

  it("does not carry an ancestor over to a sibling branch", () => {
    const byCode = new Map(lines.map((line) => [line.code, line]));
    expect(byCode.get("0901210040")?.ancestors).toEqual([
      "Coffee, whether or not roasted or decaffeinated; coffee husks and skins:",
      "Coffee, roasted:",
      "Not decaffeinated",
    ]);
    expect(byCode.get("0901")?.ancestors).toEqual([]);
  });
});

describe("parseUsitcHts input rules", () => {
  it.each([
    ["a number indent", { htsno: "0101.21.00.20", indent: 3, description: "Leaf" }],
    ["a padded string indent", { htsno: "0101.21.00.30", indent: " 3 ", description: "Leaf" }],
    ["a missing htsno as a group heading", { indent: "3", description: "Heading" }],
  ])("accepts %s", (_name, record) => {
    expect(() => parseUsitcHts(records(LEAF, record))).not.toThrow();
  });

  it("accepts a chapter record of 2 digits", () => {
    const lines = parseUsitcHts(
      records({ htsno: "85", indent: "0", description: "Chapter text" }, LEAF),
    );
    expect(lines[0]).toMatchObject({ code: "85", isLeaf: false });
  });

  it.each([
    ["not json", "{"],
    ["not an array", "{}"],
    ["an empty array", "[]"],
  ])("refuses %s", (_name, text) => {
    expect(problemsOf(text)).toHaveLength(1);
  });

  it.each([
    [
      "a record that is not an object",
      records(LEAF, "text" as unknown as object),
      "Record 2 is not an object",
    ],
    [
      "a missing description",
      records(LEAF, { htsno: "0101", indent: "0" }),
      'Record 2 has no text field "description"',
    ],
    [
      "a missing indent",
      records(LEAF, { htsno: "0101", description: "x" }),
      'Record 2 has no whole number field "indent"',
    ],
    [
      "a negative indent",
      records(LEAF, { htsno: "0101", indent: "-1", description: "x" }),
      'Record 2 has no whole number field "indent"',
    ],
    [
      "an htsno that is not text",
      records(LEAF, { htsno: 5, indent: "0", description: "x" }),
      'Record 2 has a field "htsno" that is not text',
    ],
    [
      "an htsno in another format",
      records(LEAF, { htsno: "01.01", indent: "0", description: "x" }),
      'Record 2 has a field "htsno" in an unexpected format',
    ],
    ["a repeated code", records(LEAF, LEAF), "Record 2 repeats a code of an earlier record"],
  ])("names the record and the field for %s", (_name, text, expected) => {
    expect(problemsOf(text)).toEqual([expected]);
  });

  it("refuses a file with no 10 digit line", () => {
    expect(problemsOf(records({ htsno: "0101", indent: "0", description: "x" }))).toEqual([
      "The file has no 10 digit lines",
    ]);
  });

  it("reports at most 20 problems and never repeats file content", () => {
    const secret = "SECRET-VALUE";
    const bad = Array.from({ length: 30 }, () => ({
      htsno: secret,
      indent: "0",
      description: secret,
    }));

    const problems = problemsOf(records(...bad));

    expect(problems).toHaveLength(HTS_MAX_PROBLEMS);
    expect(problems.join(" ")).not.toContain(secret);
  });
});

describe("cleanDescription", () => {
  it.each([
    ["<i>Arabica</i> coffee", "Arabica coffee"],
    ["Tea &amp; coffee", "Tea & coffee"],
    ["  many   spaces\n here ", "many spaces here"],
    ["a&nbsp;b", "a b"],
    ["nul\0here", "nulhere"],
    ["5 &lt; 6 &gt; 4", "5 < 6 > 4"],
  ])("cleans %j to %j", (input, expected) => {
    expect(cleanDescription(input)).toBe(expected);
  });
});
