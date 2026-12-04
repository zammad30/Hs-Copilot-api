import { decisionSchema } from "./classification-decisions.schemas.js";

function issuesOf(value: unknown): { path: string; message: string }[] {
  const result = decisionSchema.safeParse(value);
  return result.success
    ? []
    : result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

const ASSIGNEE = "00000000-0000-4000-8000-0000000000aa";

describe("decisionSchema", () => {
  it.each([
    [{ action: "approve" }, { action: "approve" }],
    [
      { action: "approve", code: " 8518.30.0000 " },
      { action: "approve", code: "8518.30.0000" },
    ],
    [
      { action: "reject", reason: "  Wrong product  " },
      { action: "reject", reason: "Wrong product" },
    ],
    [
      { action: "override", code: "8518300000", reason: "  Note 2 applies " },
      { action: "override", code: "8518300000", reason: "Note 2 applies" },
    ],
    [
      { action: "override", code: "8518300000" },
      { action: "override", code: "8518300000" },
    ],
    [
      { action: "override", code: "8518300000", reason: "   " },
      { action: "override", code: "8518300000", reason: undefined },
    ],
    [
      { action: "request_info", assigneeId: ASSIGNEE, note: " ask them " },
      { action: "request_info", assigneeId: ASSIGNEE, note: "ask them" },
    ],
    [
      { action: "request_info", assigneeId: ASSIGNEE },
      { action: "request_info", assigneeId: ASSIGNEE },
    ],
    [{ action: "undo" }, { action: "undo" }],
  ])("accepts and cleans %j", (input, expected) => {
    expect(decisionSchema.parse(input)).toEqual(expected);
  });

  it.each([
    [{}, ["action"]],
    [{ action: "delete" }, ["action"]],
    [{ action: "reject" }, ["reason"]],
    [{ action: "reject", reason: "  " }, ["reason"]],
    [{ action: "override", reason: "x" }, ["code"]],
    [{ action: "request_info" }, ["assigneeId"]],
    [{ action: "undo", code: "8518300000" }, ["code"]],
    [{ action: "approve", reason: "x" }, ["reason"]],
    [{ action: "reject", reason: "a\0b" }, ["reason"]],
  ])("rejects %j with the issue at %j", (input, paths) => {
    expect(issuesOf(input).map((issue) => issue.path)).toEqual(paths);
  });

  it("uses the contract messages for an unknown field and a NUL character", () => {
    expect(issuesOf({ action: "undo", code: "8518300000" })).toEqual([
      { path: "code", message: "Unknown field" },
    ]);
    expect(issuesOf({ action: "reject", reason: "a\0b" })).toEqual([
      { path: "reason", message: "Invalid character" },
    ]);
  });

  it("counts the limits after trimming, in UTF-16 units", () => {
    expect(issuesOf({ action: "reject", reason: ` ${"a".repeat(1000)} ` })).toEqual([]);
    expect(issuesOf({ action: "reject", reason: "a".repeat(1001) })).toHaveLength(1);
    expect(
      issuesOf({ action: "request_info", assigneeId: ASSIGNEE, note: ` ${"a".repeat(500)} ` }),
    ).toEqual([]);
    expect(
      issuesOf({ action: "request_info", assigneeId: ASSIGNEE, note: "a".repeat(501) }),
    ).toHaveLength(1);
  });

  it.each([null, "approve", 5, true, ["approve"]])("rejects the non-object %j", (input) => {
    expect(decisionSchema.safeParse(input).success).toBe(false);
  });
});
