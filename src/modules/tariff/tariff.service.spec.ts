import { TariffService } from "./tariff.service.js";

const service = new TariffService();

describe("TariffService", () => {
  it("is sample only for every destination, until Phase 7 brings verified data", () => {
    for (const jurisdiction of [
      "US_HTS",
      "EU_CN",
      "UK_UKGT",
      "CA_CCT",
      "AU_WT",
      "TR_GTIP",
    ] as const) {
      expect(service.isSampleOnly(jurisdiction)).toBe(true);
    }
  });

  it("checks the length rule of the destination and hands back the digits", () => {
    expect(service.checkImportCode("US_HTS", "8518.30.0000")).toEqual({
      isValid: true,
      digits: "8518300000",
    });
    expect(service.checkImportCode("TR_GTIP", "8518.30.0000")).toEqual({
      isValid: false,
      message: "Code must have 12 digits",
    });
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
