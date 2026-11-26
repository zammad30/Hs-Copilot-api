import { parseCorsOrigins } from "./cors.js";

describe("parseCorsOrigins", () => {
  it("returns an empty list when the value is missing or empty", () => {
    expect(parseCorsOrigins(undefined)).toEqual([]);
    expect(parseCorsOrigins("")).toEqual([]);
  });

  it("splits on commas and trims spaces", () => {
    expect(parseCorsOrigins(" https://a.test , https://b.test")).toEqual([
      "https://a.test",
      "https://b.test",
    ]);
  });

  it("drops empty entries such as a trailing comma", () => {
    expect(parseCorsOrigins("https://a.test,,")).toEqual(["https://a.test"]);
  });

  it("removes duplicates", () => {
    expect(parseCorsOrigins("https://a.test,https://a.test")).toEqual(["https://a.test"]);
  });
});
