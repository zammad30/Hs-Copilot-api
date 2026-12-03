import { describeErrorForLog } from "./describe-error-for-log.js";

const EMAIL = "alice@example.test";
const HASH = "$scrypt$ln=17,r=8,p=1$fakesalt$fakehash";
const SQL = 'insert into "users" ("email", "password_hash") values ($1, $2)';

class DrizzleQueryError extends Error {
  constructor(
    readonly query: string,
    readonly params: unknown[],
    cause: Error,
  ) {
    super(`Failed query: ${query}\nparams: ${params.join(",")}`, { cause });
  }
}

function pgError(code: string, constraint?: string): Error {
  return Object.assign(new Error(`duplicate key value "${EMAIL}" ${HASH}`), {
    code,
    severity: "ERROR",
    ...(constraint === undefined ? {} : { constraint }),
  });
}

function expectSafe(text: string): void {
  expect(text).not.toContain(EMAIL);
  expect(text).not.toContain(HASH);
  expect(text).not.toContain("Failed query");
  expect(text).not.toContain("insert into");
  expect(text).not.toContain(SQL);
  expect(text).not.toContain("duplicate key");
  expect(text).not.toContain("    at ");
}

describe("describeErrorForLog", () => {
  it("describes a Drizzle error by class, code and constraint only", () => {
    const error = new DrizzleQueryError(SQL, [EMAIL, HASH], pgError("23505", "users_email_key"));
    const text = describeErrorForLog(error);
    expect(text).toBe("DrizzleQueryError (database error) code=23505 constraint=users_email_key");
    expectSafe(text);
  });

  it("describes a bare driver error", () => {
    const text = describeErrorForLog(pgError("HS001"));
    expect(text).toBe("Error (database error) code=HS001");
    expectSafe(text);
  });

  it("recognises a database error by its code alone", () => {
    const text = describeErrorForLog(Object.assign(new Error(EMAIL), { code: "42P01" }));
    expect(text).toBe("Error (database error) code=42P01");
  });

  it("recognises a socket error and logs its code, never the address in the message", () => {
    const error = Object.assign(new Error("connect ECONNREFUSED 10.1.2.3:5432"), {
      code: "ECONNREFUSED",
      syscall: "connect",
      address: "10.1.2.3",
      port: 5432,
    });
    const text = describeErrorForLog(error);
    expect(text).toBe("Error (database error) code=ECONNREFUSED");
    expect(text).not.toContain("10.1.2.3");
  });

  it("follows a cause chain to the code and the constraint", () => {
    const error = new Error("outer", {
      cause: new Error("middle", { cause: pgError("23505", "users_email_key") }),
    });
    const text = describeErrorForLog(error);
    expect(text).toBe("Error (database error) code=23505 constraint=users_email_key");
    expectSafe(text);
  });

  it("stops at the depth bound: a marker below it is not seen", () => {
    let error: Error = pgError("23505", "users_email_key");
    for (let level = 0; level < 4; level += 1) {
      error = new Error(`level ${level}`, { cause: error });
    }
    const text = describeErrorForLog(error);
    expect(text).toContain("level 3");
    expect(text).not.toContain("(database error)");
  });

  it("ends on a cause that points back to itself", () => {
    const error = new Error("loop");
    Object.assign(error, { cause: error });
    expect(describeErrorForLog(error)).toContain("loop");
  });

  it("leaves out a code or a constraint that is not a plain identifier", () => {
    const error = Object.assign(new Error("x"), {
      code: "42P01 ; DROP",
      severity: "ERROR",
      constraint: `a b "${EMAIL}"`,
    });
    expect(describeErrorForLog(error)).toBe("Error (database error)");
  });

  it("uses Error as the class when the class name is not a plain identifier", () => {
    class Odd extends Error {}
    Object.defineProperty(Odd, "name", { value: `Odd ${EMAIL}` });
    const error = Object.assign(new Odd("x"), { code: "23505", severity: "ERROR" });
    expect(describeErrorForLog(error)).toBe("Error (database error) code=23505");
  });

  it("keeps the stack of an error that is not a database error", () => {
    const error = new Error("boom");
    expect(describeErrorForLog(error)).toBe(error.stack);
  });

  it("describes a value that is not an error as a string, as before", () => {
    expect(describeErrorForLog("plain text")).toBe("plain text");
    expect(describeErrorForLog(undefined)).toBe("undefined");
    expect(describeErrorForLog(null)).toBe("null");
  });

  it("keeps the stack of a plain error even with an unrelated code", () => {
    const error = Object.assign(new Error("boom"), { code: "custom_code" });
    expect(describeErrorForLog(error)).toBe(error.stack);
  });
});
