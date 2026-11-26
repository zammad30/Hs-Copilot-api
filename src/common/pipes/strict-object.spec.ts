import { z } from "zod";
import { strictObject } from "./strict-object.js";

const schema = strictObject({ name: z.string(), age: z.number().optional() });
const zodStrict = z.strictObject({ name: z.string(), age: z.number().optional() });

describe("strictObject", () => {
  it("keeps the inferred type clean, the same as z.strictObject", () => {
    expectTypeOf<z.infer<typeof schema>>().toEqualTypeOf<z.infer<typeof zodStrict>>();
    expectTypeOf<z.infer<typeof schema>["name"]>().toEqualTypeOf<string>();
  });

  it("accepts known keys", () => {
    expect(schema.safeParse({ name: "a" }).success).toBe(true);
  });

  it("reports one Unknown field issue per unknown key, at the key path", () => {
    const result = schema.safeParse({ name: "a", plan: "team", extra: 1 });
    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }
    expect(result.error.issues.map((issue) => [issue.path, issue.message])).toEqual([
      [["plan"], "Unknown field"],
      [["extra"], "Unknown field"],
    ]);
  });

  it("still reports normal issues for known keys", () => {
    const result = schema.safeParse({ name: 1 });
    expect(result.success).toBe(false);
  });
});
