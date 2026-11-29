import { parseWorkspaceId } from "./workspace-id.js";

const VALID = "3f2b8c1e-5d4a-4b7e-9c3d-1a2b3c4d5e6f";

describe("parseWorkspaceId", () => {
  it("returns a lowercase UUID v4 unchanged", () => {
    expect(parseWorkspaceId(VALID)).toBe(VALID);
  });

  it.each([
    ["an empty string", ""],
    ["not a uuid", "workspace-1"],
    ["uppercase", VALID.toUpperCase()],
    ["uuid v1", "3f2b8c1e-5d4a-1b7e-9c3d-1a2b3c4d5e6f"],
    ["a bad variant", "3f2b8c1e-5d4a-4b7e-1c3d-1a2b3c4d5e6f"],
    ["surrounding spaces", ` ${VALID} `],
    ["a number", 42],
    ["undefined", undefined],
    ["null", null],
    ["an object", { id: VALID }],
  ])("rejects %s", (_label, value) => {
    expect(() => parseWorkspaceId(value)).toThrow(TypeError);
  });

  it("does not put the rejected value in the error message", () => {
    expect(() => parseWorkspaceId("secret-value")).toThrow(/^Invalid workspace id$/);
  });
});
