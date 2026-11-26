import { mapIssues } from "./validation-issues.js";

describe("mapIssues", () => {
  it("joins path segments with dots", () => {
    expect(mapIssues([{ message: "Too long", path: ["attributes", "origin"] }])).toEqual([
      { path: "attributes.origin", message: "Too long" },
    ]);
  });

  it("writes array indexes as path segments", () => {
    expect(mapIssues([{ message: "Bad", path: ["items", 2, "code"] }])).toEqual([
      { path: "items.2.code", message: "Bad" },
    ]);
  });

  it("reads the key of an object segment", () => {
    expect(mapIssues([{ message: "Bad", path: [{ key: "name" }] }])).toEqual([
      { path: "name", message: "Bad" },
    ]);
  });

  it("uses an empty path for the whole body", () => {
    expect(mapIssues([{ message: "Expected object" }])).toEqual([
      { path: "", message: "Expected object" },
    ]);
  });

  it("keeps one entry per issue", () => {
    expect(
      mapIssues([
        { message: "A", path: ["a"] },
        { message: "B", path: ["b"] },
      ]),
    ).toHaveLength(2);
  });
});
