import { batchStatusOf, createBatchSchema } from "./batches.schemas.js";

function issuePaths(value: unknown): string[] {
  const result = createBatchSchema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
}

describe("createBatchSchema", () => {
  it("parses the mapping JSON text and trims header names", () => {
    expect(
      createBatchSchema.parse({
        mapping: JSON.stringify({ description: " Desc ", sku: "SKU" }),
        jurisdiction: "US_HTS",
      }),
    ).toEqual({ mapping: { description: "Desc", sku: "SKU" }, jurisdiction: "US_HTS" });
  });

  it.each([
    ["not JSON", { mapping: "{nope", jurisdiction: "US_HTS" }, ["mapping"]],
    ["a JSON string", { mapping: '"x"', jurisdiction: "US_HTS" }, ["mapping"]],
    ["no description", { mapping: "{}", jurisdiction: "US_HTS" }, ["mapping.description"]],
    [
      "intendedUse",
      { mapping: '{"description":"d","intendedUse":"u"}', jurisdiction: "US_HTS" },
      ["mapping.intendedUse"],
    ],
    [
      "a blank header name",
      { mapping: '{"description":"  "}', jurisdiction: "US_HTS" },
      ["mapping.description"],
    ],
    ["no mapping", { jurisdiction: "US_HTS" }, ["mapping"]],
    ["a bad destination", { mapping: '{"description":"d"}', jurisdiction: "XX" }, ["jurisdiction"]],
    [
      "an unknown field",
      { mapping: '{"description":"d"}', jurisdiction: "US_HTS", sku: "x" },
      ["sku"],
    ],
  ])("is 422 for %s", (_name, body, paths) => {
    expect(issuePaths(body)).toEqual(paths);
  });
});

describe("batchStatusOf", () => {
  it.each([
    [{ total: 3, classified: 1, failed: 0, isPaused: false }, "processing"],
    [{ total: 3, classified: 1, failed: 0, isPaused: true }, "paused"],
    [{ total: 3, classified: 2, failed: 1, isPaused: false }, "complete"],
    [{ total: 3, classified: 2, failed: 1, isPaused: true }, "complete"],
  ])("%j is %s", (row, status) => {
    expect(batchStatusOf(row)).toBe(status);
  });
});
