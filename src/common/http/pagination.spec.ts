import { buildListResponse, listResponseSchema, pageQuerySchema, toOffset } from "./pagination.js";
import { z } from "zod";

function issuePaths(input: unknown): string[] {
  const result = pageQuerySchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
}

describe("pageQuerySchema", () => {
  it("defaults to page 1 and page size 20", () => {
    expect(pageQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
  });

  it("turns digit strings into numbers", () => {
    expect(pageQuerySchema.parse({ page: "3", pageSize: "500" })).toEqual({
      page: 3,
      pageSize: 500,
    });
  });

  it("ignores unknown parameters", () => {
    expect(pageQuerySchema.parse({ sort: "-name", search: "x", status: "a,b" })).toEqual({
      page: 1,
      pageSize: 20,
    });
  });

  it.each(["", "0", "-1", "1.5", "+1", "1e3", " 1", "01", "abc", "9007199254740993"])(
    "refuses page %j",
    (value) => {
      expect(issuePaths({ page: value })).toEqual(["page"]);
    },
  );

  it.each(["", "0", "501", "x", "20.0"])("refuses pageSize %j", (value) => {
    expect(issuePaths({ pageSize: value })).toEqual(["pageSize"]);
  });

  it("refuses a repeated parameter", () => {
    expect(issuePaths({ page: ["1", "2"] })).toEqual(["page"]);
  });

  it("reports both bad values", () => {
    expect(issuePaths({ page: "0", pageSize: "0" }).sort()).toEqual(["page", "pageSize"]);
  });
});

describe("toOffset", () => {
  it("skips the earlier pages", () => {
    expect(toOffset(1, 20)).toBe(0);
    expect(toOffset(3, 20)).toBe(40);
  });

  it("gives undefined when the offset is not a safe integer", () => {
    expect(toOffset(Number.MAX_SAFE_INTEGER, 500)).toBeUndefined();
  });
});

describe("list envelope", () => {
  it("builds items, total, page and pageSize", () => {
    expect(buildListResponse(["a"], 7, { page: 2, pageSize: 5 })).toEqual({
      items: ["a"],
      total: 7,
      page: 2,
      pageSize: 5,
    });
  });

  it("parses an envelope and drops unknown item keys", () => {
    const schema = listResponseSchema(z.object({ id: z.string() }));
    expect(
      schema.parse({ items: [{ id: "1", secret: "x" }], total: 1, page: 1, pageSize: 20 }),
    ).toEqual({ items: [{ id: "1" }], total: 1, page: 1, pageSize: 20 });
  });
});
