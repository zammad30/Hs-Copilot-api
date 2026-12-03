import { createPreparedPassword, readPreparedHash } from "./prepared-password.js";

describe("PreparedPassword", () => {
  it("gives the hash back to the reader", () => {
    expect(readPreparedHash(createPreparedPassword("$scrypt$x"))).toBe("$scrypt$x");
  });

  it("does not show the hash in JSON, strings, keys or inspection", () => {
    const prepared = createPreparedPassword("$scrypt$secret-hash");
    expect(JSON.stringify(prepared)).not.toContain("secret-hash");
    expect(JSON.stringify({ prepared })).not.toContain("secret-hash");
    expect(String(prepared)).not.toContain("secret-hash");
    expect(`${prepared.toString()}`).not.toContain("secret-hash");
    expect(Object.values(prepared)).not.toContain("$scrypt$secret-hash");
    expect(Object.keys(prepared)).toEqual([]);
  });

  it("refuses an object that was not made by createPreparedPassword", () => {
    const fake = JSON.parse('{"nominal":true}') as never;
    expect(() => readPreparedHash(fake)).toThrow(TypeError);
  });
});
