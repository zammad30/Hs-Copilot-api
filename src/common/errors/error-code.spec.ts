import { readDatabaseErrorCode, readErrorCode } from "./error-code.js";

function withCode(code: unknown): Error {
  return Object.assign(new Error("x"), { code });
}

describe("readErrorCode", () => {
  it("reads a string code and ignores everything else", () => {
    expect(readErrorCode(withCode("23505"))).toBe("23505");
    expect(readErrorCode(withCode(23505))).toBeUndefined();
    expect(readErrorCode(new Error("x"))).toBeUndefined();
    expect(readErrorCode("23505")).toBeUndefined();
    expect(readErrorCode(null)).toBeUndefined();
  });

  it("does not look at the cause", () => {
    expect(readErrorCode(new Error("x", { cause: withCode("23505") }))).toBeUndefined();
  });
});

describe("readDatabaseErrorCode", () => {
  it("reads the code of the error itself first", () => {
    const error = new Error("x", { cause: withCode("OTHER") });
    expect(readDatabaseErrorCode(Object.assign(error, { code: "23505" }))).toBe("23505");
  });

  it("follows the cause chain, as with a Drizzle wrapped pg error", () => {
    const wrapped = new Error("Failed query", { cause: withCode("23505") });
    expect(readDatabaseErrorCode(wrapped)).toBe("23505");
    expect(readDatabaseErrorCode(new Error("a", { cause: wrapped }))).toBe("23505");
  });

  it("gives up after a few levels and on a cause loop", () => {
    const loop = new Error("loop");
    Object.assign(loop, { cause: loop });
    expect(readDatabaseErrorCode(loop)).toBeUndefined();
    const deep = [1, 2, 3, 4].reduce<Error>(
      (inner) => new Error("wrap", { cause: inner }),
      withCode("DEEP"),
    );
    expect(readDatabaseErrorCode(deep)).toBeUndefined();
  });

  it("returns undefined for values without a code", () => {
    expect(readDatabaseErrorCode(new Error("x"))).toBeUndefined();
    expect(readDatabaseErrorCode(undefined)).toBeUndefined();
    expect(readDatabaseErrorCode("boom")).toBeUndefined();
  });
});
