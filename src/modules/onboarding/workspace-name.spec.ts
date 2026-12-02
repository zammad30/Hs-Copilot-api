import { deriveWorkspaceName } from "./workspace-name.js";

const EMOJI = "\u{1F600}";

describe("deriveWorkspaceName", () => {
  it("builds the name from the person's name", () => {
    expect(deriveWorkspaceName("Mina")).toBe("Mina's workspace");
  });

  it("keeps exactly 80 characters", () => {
    const name = "a".repeat(80 - "'s workspace".length);
    const derived = deriveWorkspaceName(name);
    expect(Array.from(derived)).toHaveLength(80);
    expect(derived).toBe(`${name}'s workspace`);
  });

  it("cuts a longer name at 80 characters", () => {
    const derived = deriveWorkspaceName("a".repeat(100));
    expect(Array.from(derived)).toHaveLength(80);
    expect(derived).toBe("a".repeat(80));
  });

  it("keeps a surrogate pair that ends exactly at the cut", () => {
    // 79 letters, then an emoji (one code point, two UTF-16 units) at position 80.
    const derived = deriveWorkspaceName(`${"a".repeat(79)}${EMOJI}`);
    expect(derived).toBe(`${"a".repeat(79)}${EMOJI}`);
    expect(Array.from(derived)).toHaveLength(80);
    expect(derived.length).toBe(81);
  });

  it("drops a whole emoji that starts after position 80, never half of it", () => {
    const derived = deriveWorkspaceName(`${"a".repeat(80)}${EMOJI}`);
    expect(derived).toBe("a".repeat(80));
    expect(derived).not.toMatch(/[\ud800-\udfff]/);
  });

  it("trims the end when the cut leaves a space at position 80", () => {
    const derived = deriveWorkspaceName(`${"a".repeat(79)} tail`);
    expect(derived).toBe("a".repeat(79));
  });

  it("trims several trailing spaces and keeps inner spaces", () => {
    const derived = deriveWorkspaceName(`${"a".repeat(76)}  x y z`);
    // 76 letters, 2 spaces, "x" is position 79, the space after it is position 80.
    expect(derived).toBe(`${"a".repeat(76)}  x`);
    expect(derived.endsWith(" ")).toBe(false);
  });
});
