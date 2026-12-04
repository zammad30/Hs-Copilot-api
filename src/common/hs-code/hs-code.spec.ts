import {
  checkImportCode,
  formatHsCode,
  importCodeLength,
  normalizeHsCode,
  toSampleImportCode,
} from "./hs-code.js";

describe("normalizeHsCode", () => {
  it.each([
    ["8518.30.0000", "8518300000"],
    ["8518 30 0000", "8518300000"],
    ["8518-30-0000", "8518300000"],
    [" 8518.30-00 00 ", "8518300000"],
    ["851830", "851830"],
  ])("ignores separators in %j", (input, expected) => {
    expect(normalizeHsCode(input)).toBe(expected);
  });

  it.each(["", "...", "85A8.30", "8518_30", "8518,30", "８５１８", "8518\t30", "1".repeat(65)])(
    "is not a code: %j",
    (input) => {
      expect(normalizeHsCode(input)).toBeUndefined();
    },
  );
});

describe("formatHsCode", () => {
  it.each([
    ["85", "85"],
    ["8518", "8518"],
    ["851830", "8518.30"],
    ["85183000", "8518.30.00"],
    ["8518300000", "8518.30.0000"],
    ["851830000000", "8518.30.000000"],
  ])("formats %s as %s", (digits, expected) => {
    expect(formatHsCode(digits)).toBe(expected);
  });
});

describe("checkImportCode", () => {
  it.each([
    ["US_HTS", "8518.30.0000", "8518300000"],
    ["EU_CN", "8518.30.00", "85183000"],
    ["EU_CN", "8518.30.0000", "8518300000"],
    ["UK_UKGT", "8518 30 0000", "8518300000"],
    ["CA_CCT", "8518300000", "8518300000"],
    ["AU_WT", "8518-30-0000", "8518300000"],
    ["TR_GTIP", "8518.30.000000", "851830000000"],
  ] as const)("accepts %s %s", (jurisdiction, input, digits) => {
    expect(checkImportCode(jurisdiction, input)).toEqual({ isValid: true, digits });
  });

  it.each([
    ["US_HTS", "8518.30", "Code must have 10 digits"],
    ["US_HTS", "8518.30.00", "Code must have 10 digits"],
    ["US_HTS", "8518.30.000000", "Code must have 10 digits"],
    ["EU_CN", "8518.30", "Code must have 8 or 10 digits"],
    ["EU_CN", "8518.30.000", "Code must have 8 or 10 digits"],
    ["TR_GTIP", "8518.30.0000", "Code must have 12 digits"],
    ["US_HTS", "85x8.30.0000", "Invalid code format"],
    ["US_HTS", "", "Invalid code format"],
  ] as const)("refuses %s %j: %s", (jurisdiction, input, message) => {
    expect(checkImportCode(jurisdiction, input)).toEqual({ isValid: false, message });
  });
});

describe("sample codes", () => {
  it("pads the real first 6 digits with placeholder national digits", () => {
    expect(toSampleImportCode("851830", "US_HTS")).toBe("8518300000");
    expect(toSampleImportCode("851830", "EU_CN")).toBe("8518300000");
    expect(toSampleImportCode("851830", "TR_GTIP")).toBe("851830000000");
  });

  it("gives a code that the destination's own length rule accepts", () => {
    for (const jurisdiction of [
      "US_HTS",
      "EU_CN",
      "UK_UKGT",
      "CA_CCT",
      "AU_WT",
      "TR_GTIP",
    ] as const) {
      const code = toSampleImportCode("090121", jurisdiction);
      expect(code).toHaveLength(importCodeLength(jurisdiction));
      expect(checkImportCode(jurisdiction, code).isValid).toBe(true);
    }
  });
});
