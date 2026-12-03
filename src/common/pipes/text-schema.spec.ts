import { personNameSchema, textSchema } from "./text-schema.js";

describe("textSchema", () => {
  const schema = textSchema({ max: 5 });

  it("trims before it counts", () => {
    expect(schema.parse("  abcde  ")).toBe("abcde");
  });

  it("refuses an empty or whitespace only value", () => {
    expect(schema.safeParse("").success).toBe(false);
    expect(schema.safeParse("   ").success).toBe(false);
  });

  it("refuses a value over the maximum", () => {
    expect(schema.safeParse("abcdef").success).toBe(false);
  });

  it("refuses a NUL character anywhere, with the message Invalid character", () => {
    for (const value of ["\0", "a\0", "\0a", "ab\0cd"]) {
      const result = schema.safeParse(value);
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe("Invalid character");
    }
  });

  it("does not treat a trailing NUL as whitespace to trim", () => {
    expect(schema.safeParse("ab\0").success).toBe(false);
  });

  it("refuses a non-string", () => {
    expect(schema.safeParse(5).success).toBe(false);
    expect(schema.safeParse(null).success).toBe(false);
  });
});

describe("personNameSchema", () => {
  it("accepts 100 characters after trimming and refuses 101", () => {
    expect(personNameSchema.safeParse(` ${"a".repeat(100)} `).success).toBe(true);
    expect(personNameSchema.safeParse("a".repeat(101)).success).toBe(false);
  });

  it("refuses a NUL character", () => {
    expect(personNameSchema.safeParse("Mi\0na").success).toBe(false);
  });
});
