import { IdGenerator } from "./id-generator.js";
import { parseWorkspaceId } from "./workspace-id.js";

describe("IdGenerator", () => {
  it("makes lowercase UUID v4 strings", () => {
    expect(new IdGenerator().newId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("makes a different id every time", () => {
    const generator = new IdGenerator();
    const ids = new Set(Array.from({ length: 50 }, () => generator.newId()));
    expect(ids.size).toBe(50);
  });

  it("makes ids that parseWorkspaceId accepts", () => {
    const id = new IdGenerator().newId();
    expect(parseWorkspaceId(id)).toBe(id);
  });
});
