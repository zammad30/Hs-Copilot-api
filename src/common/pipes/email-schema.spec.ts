import { emailSchema } from "./email-schema.js";

describe("emailSchema", () => {
  it("trims and lowercases", () => {
    expect(emailSchema.parse("  Person@Example.TEST \t")).toBe("person@example.test");
  });

  it("accepts an address of 254 characters and refuses 255", () => {
    const domain = `${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(56)}.test`;
    const at254 = `${"a".repeat(64)}@${domain}`;
    expect(at254).toHaveLength(254);
    expect(emailSchema.safeParse(at254).success).toBe(true);
    expect(emailSchema.safeParse(`a${at254}`).success).toBe(false);
  });

  it("counts the length after trimming", () => {
    const domain = `${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(56)}.test`;
    const at254 = `${"a".repeat(64)}@${domain}`;
    expect(emailSchema.safeParse(`  ${at254}  `).success).toBe(true);
  });

  it.each(["", "   ", "plain", "a@", "@b.test", "a b@c.test", "a@@b.test"])(
    "refuses %j",
    (value) => {
      expect(emailSchema.safeParse(value).success).toBe(false);
    },
  );

  it.each([5, null, undefined, {}, ["a@b.test"]])("refuses the non-string %j", (value) => {
    expect(emailSchema.safeParse(value).success).toBe(false);
  });
});
