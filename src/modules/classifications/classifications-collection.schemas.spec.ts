import { listClassificationsQuerySchema } from "./classifications-collection.schemas.js";

function parse(query: Record<string, unknown>) {
  return listClassificationsQuerySchema.safeParse(query);
}

function paths(query: Record<string, unknown>): string[] {
  const result = parse(query);
  return result.success ? [] : result.error.issues.map((issue) => issue.path.join("."));
}

describe("listClassificationsQuerySchema", () => {
  it("has the defaults of the contract: page 1, 20 per page, -updatedAt, no filter", () => {
    expect(listClassificationsQuerySchema.parse({})).toEqual({
      page: 1,
      pageSize: 20,
      sort: { field: "updatedAt", descending: true },
      status: undefined,
      search: undefined,
      expiring: false,
    });
  });

  it.each([
    ["updatedAt", "updatedAt", false],
    ["-updatedAt", "updatedAt", true],
    ["createdAt", "createdAt", false],
    ["-createdAt", "createdAt", true],
    ["confidence", "confidence", false],
    ["-confidence", "confidence", true],
    ["", "updatedAt", true],
  ])("reads sort=%j as %s, descending %s", (sort, field, descending) => {
    expect(listClassificationsQuerySchema.parse({ sort }).sort).toEqual({ field, descending });
  });

  it.each([
    "status",
    "-status",
    "updatedat",
    "+updatedAt",
    "updatedAt,createdAt",
    "--updatedAt",
    " updatedAt",
  ])("refuses the sort %j", (sort) => {
    expect(paths({ sort })).toContain("sort");
  });

  it("reads comma separated statuses, an empty value is no filter, a bad value is 422", () => {
    expect(listClassificationsQuerySchema.parse({ status: "approved,pending" }).status).toEqual([
      "approved",
      "pending",
    ]);
    expect(listClassificationsQuerySchema.parse({ status: "needs_review" }).status).toEqual([
      "needs_review",
    ]);
    expect(listClassificationsQuerySchema.parse({ status: "" }).status).toBeUndefined();
    for (const status of ["done", "approved,done", "approved, rejected", ",", "approved,"]) {
      expect(paths({ status }).some((path) => path.startsWith("status"))).toBe(true);
    }
  });

  it.each([
    ["done", ["status.0"]],
    ["approved,done", ["status.1"]],
    ["approved,done,nope", ["status.1", "status.2"]],
  ])("reports a bad status value %j at its position in the list: %j", (status, expected) => {
    expect(paths({ status })).toEqual(expected);
  });

  it("trims the search, treats blank as no filter, and refuses 201 characters and NUL", () => {
    expect(listClassificationsQuerySchema.parse({ search: "  head  " }).search).toBe("head");
    expect(listClassificationsQuerySchema.parse({ search: "   " }).search).toBeUndefined();
    expect(listClassificationsQuerySchema.parse({ search: "" }).search).toBeUndefined();
    expect(parse({ search: "a".repeat(200) }).success).toBe(true);
    expect(paths({ search: "a".repeat(201) })).toContain("search");
    expect(paths({ search: "a\u0000b" })).toContain("search");
  });

  it("reads expiring: true filters, false and empty do not, anything else is 422", () => {
    expect(listClassificationsQuerySchema.parse({ expiring: "true" }).expiring).toBe(true);
    expect(listClassificationsQuerySchema.parse({ expiring: "false" }).expiring).toBe(false);
    expect(listClassificationsQuerySchema.parse({ expiring: "" }).expiring).toBe(false);
    for (const expiring of ["TRUE", "1", "yes", "True"]) {
      expect(paths({ expiring })).toContain("expiring");
    }
  });

  it("refuses a repeated parameter (an array) for every field", () => {
    for (const field of ["page", "pageSize", "sort", "status", "search", "expiring"]) {
      expect(paths({ [field]: ["1", "2"] })).toContain(field);
    }
  });

  it("shares the paging rules of the contract and ignores unknown parameters", () => {
    expect(paths({ page: "0" })).toContain("page");
    expect(paths({ pageSize: "501" })).toContain("pageSize");
    expect(parse({ pageSize: "500", page: "3", unknown: "x" }).success).toBe(true);
  });
});
