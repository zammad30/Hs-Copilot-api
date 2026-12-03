import { classifyDatabaseUnavailable } from "./database-unavailable.js";

function withCode(code: string, message = "driver text with host 10.1.2.3"): Error {
  return Object.assign(new Error(message), { code });
}

describe("classifyDatabaseUnavailable", () => {
  describe("codes that mean the database cannot be reached", () => {
    it.each([
      "ECONNREFUSED",
      "ECONNRESET",
      "ETIMEDOUT",
      "ENOTFOUND",
      "EAI_AGAIN",
      "EPIPE",
      "57P01",
      "57P02",
      "57P03",
      "53300",
      "08000",
      "08001",
      "08003",
      "08004",
      "08006",
      "08007",
      "08P01",
    ])("returns the code %s as the label", (code) => {
      expect(classifyDatabaseUnavailable(withCode(code))).toBe(code);
    });
  });

  describe("messages of the pg driver and pg-pool that carry no code", () => {
    it.each([
      ["timeout exceeded when trying to connect", "pool_timeout"],
      ["Connection terminated due to connection timeout", "connect_timeout"],
      ["timeout expired", "connect_timeout"],
      ["Connection terminated unexpectedly", "connection_terminated"],
    ])("maps %j to the label %s", (message, label) => {
      expect(classifyDatabaseUnavailable(new Error(message))).toBe(label);
    });

    it("never returns the message itself", () => {
      const label = classifyDatabaseUnavailable(
        new Error("timeout exceeded when trying to connect"),
      );
      expect(label).not.toContain("timeout exceeded");
    });

    it("needs the exact message: no prefix, suffix, other case or extra text", () => {
      for (const message of [
        "timeout exceeded when trying to connect to 10.1.2.3",
        "Timeout exceeded when trying to connect",
        " timeout expired",
        "Connection terminated",
        "Connection terminated unexpectedly while reading",
      ]) {
        expect(classifyDatabaseUnavailable(new Error(message))).toBeUndefined();
      }
    });

    it("does not read the message of a value that is not an Error", () => {
      expect(classifyDatabaseUnavailable({ message: "timeout expired" })).toBeUndefined();
      expect(classifyDatabaseUnavailable("timeout expired")).toBeUndefined();
    });
  });

  describe("errors that stay 500", () => {
    it.each([
      ["a unique violation", withCode("23505")],
      ["an undefined table", withCode("42P01")],
      ["a last admin error", withCode("HS001")],
      ["a serialization failure", withCode("40001")],
      ["a code that only starts like class 08", withCode("0800")],
      ["a class 08 look-alike that is too long", withCode("080000")],
      ["an unrelated Node code", withCode("ENOENT")],
      ["a plain error", new Error("boom")],
      ["a pool closed with end()", new Error("Cannot use a pool after calling end on the pool")],
      ["end() called twice", new Error("Called end on pool more than once")],
      ["a client that was closed", new Error("Client was closed and is not queryable")],
    ])("returns undefined for %s", (_label, error) => {
      expect(classifyDatabaseUnavailable(error)).toBeUndefined();
    });

    it("returns undefined for values that are not errors", () => {
      for (const value of [undefined, null, 5, "ECONNREFUSED", {}, []]) {
        expect(classifyDatabaseUnavailable(value)).toBeUndefined();
      }
    });

    it("ignores a code that is not a plain identifier", () => {
      expect(classifyDatabaseUnavailable(withCode("08000 ; DROP TABLE x"))).toBeUndefined();
    });
  });

  describe("cause chains", () => {
    it("finds a code in the cause of a wrapped error", () => {
      const error = new Error("Failed query: select ... params: a@b.test", {
        cause: withCode("ECONNREFUSED"),
      });
      expect(classifyDatabaseUnavailable(error)).toBe("ECONNREFUSED");
    });

    it("finds a message in the cause", () => {
      const error = new Error("Failed query", {
        cause: new Error("Connection terminated unexpectedly"),
      });
      expect(classifyDatabaseUnavailable(error)).toBe("connection_terminated");
    });

    it("finds a marker at the deepest allowed level", () => {
      const error = new Error("0", {
        cause: new Error("1", { cause: new Error("2", { cause: withCode("57P01") }) }),
      });
      expect(classifyDatabaseUnavailable(error)).toBe("57P01");
    });

    it("does not look below the depth bound", () => {
      const error = new Error("0", {
        cause: new Error("1", {
          cause: new Error("2", { cause: new Error("3", { cause: withCode("57P01") }) }),
        }),
      });
      expect(classifyDatabaseUnavailable(error)).toBeUndefined();
    });

    it("stops on a cause that points back to itself", () => {
      const error = new Error("loop");
      Object.assign(error, { cause: error });
      expect(classifyDatabaseUnavailable(error)).toBeUndefined();
    });

    it("a non-connection error on top does not hide a connection cause", () => {
      const error = Object.assign(new Error("wrapped"), {
        code: "23505",
        cause: withCode("ECONNRESET"),
      });
      expect(classifyDatabaseUnavailable(error)).toBe("ECONNRESET");
    });
  });
});
