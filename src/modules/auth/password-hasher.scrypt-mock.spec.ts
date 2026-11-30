import { Logger } from "@nestjs/common";
import { loadEnv } from "../../config/load-env.js";
import { PasswordHashError, PasswordHasher } from "./password-hasher.service.js";

interface ScryptOptionsSeen {
  N: number;
  r: number;
  p: number;
}

const control = vi.hoisted(() => ({
  inFlight: 0,
  maxInFlight: 0,
  calls: [] as Array<{ N: number; r: number; p: number }>,
  failWith: undefined as Error | undefined,
}));

// Wraps the real scrypt so a test can count calls, hold them open to measure
// overlap, or make them fail.
vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  const wrapped = (
    password: Buffer,
    salt: Buffer,
    keyLength: number,
    options: ScryptOptionsSeen & { maxmem: number },
    callback: (error: Error | null, key: Buffer) => void,
  ): void => {
    control.calls.push({ N: options.N, r: options.r, p: options.p });
    control.inFlight += 1;
    control.maxInFlight = Math.max(control.maxInFlight, control.inFlight);
    const failure = control.failWith;
    if (failure !== undefined) {
      setTimeout(() => {
        control.inFlight -= 1;
        callback(failure, Buffer.alloc(0));
      }, 1);
      return;
    }
    actual.scrypt(password, salt, keyLength, options, (error, key) => {
      setTimeout(() => {
        control.inFlight -= 1;
        callback(error, key);
      }, 5);
    });
  };
  return { ...actual, scrypt: wrapped };
});

const DB_URL = "postgresql://u:p@localhost:5432/db";

function createHasher(): PasswordHasher {
  return new PasswordHasher(loadEnv({ DATABASE_URL: DB_URL, PASSWORD_HASH_LOG_N: "10" }));
}

beforeEach(() => {
  control.inFlight = 0;
  control.maxInFlight = 0;
  control.calls = [];
  control.failWith = undefined;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PasswordHasher concurrency", () => {
  it("runs at most 2 scrypt calls at once and finishes all of them", async () => {
    const hasher = createHasher();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) => hasher.hash(`password-${index}`)),
    );
    expect(results).toHaveLength(6);
    expect(control.calls).toHaveLength(6);
    expect(control.maxInFlight).toBe(2);
  });

  it("shares the 2 slots between hash, verify and the dummy", async () => {
    const hasher = createHasher();
    const stored = await hasher.hash("shared");
    control.maxInFlight = 0;
    await Promise.all([
      hasher.verify("shared", stored),
      hasher.verify("other", stored),
      hasher.verifyAgainstDummy("shared"),
      hasher.verifyAgainstDummy("other"),
      hasher.hash("another"),
    ]);
    expect(control.maxInFlight).toBe(2);
  });
});

describe("PasswordHasher scrypt calls", () => {
  it("verifyAgainstDummy runs one scrypt at the configured cost, like verify", async () => {
    const hasher = createHasher();
    const stored = await hasher.hash("pw");
    control.calls = [];
    await hasher.verify("pw", stored);
    await hasher.verifyAgainstDummy("pw");
    expect(control.calls).toEqual([
      { N: 1024, r: 8, p: 1 },
      { N: 1024, r: 8, p: 1 },
    ]);
  });

  it("does not run scrypt for a malformed hash or parameters over the limit", async () => {
    const hasher = createHasher();
    const salt = "A".repeat(22);
    const key = "A".repeat(43);
    await hasher.verify("pw", "garbage");
    await hasher.verify("pw", `$scrypt$ln=31,r=8,p=1$${salt}$${key}`);
    await hasher.verify("pw", `$scrypt$ln=10,r=1000,p=1$${salt}$${key}`);
    await hasher.verify("pw", `$scrypt$ln=10,r=8,p=100$${salt}$${key}`);
    expect(control.calls).toEqual([]);
  });

  it("does not run scrypt for a password over the length guard", async () => {
    const hasher = createHasher();
    const stored = await hasher.hash("pw");
    control.calls = [];
    await hasher.verify("x".repeat(1025), stored);
    await hasher.verifyAgainstDummy("x".repeat(1025));
    expect(control.calls).toEqual([]);
  });
});

describe("PasswordHasher failures", () => {
  const PASSWORD = "my-secret-password-123";

  function failWithSecrets(): Error {
    return Object.assign(new Error(`scrypt broke for ${PASSWORD} with salt SALTSALT`), {
      code: "ERR_TEST_FAILURE",
    });
  }

  it("hash throws a fixed error with no cause and logs only the code", async () => {
    const hasher = createHasher();
    const errorLog = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    control.failWith = failWithSecrets();

    const error = await hasher.hash(PASSWORD).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PasswordHashError);
    if (!(error instanceof PasswordHashError)) {
      return;
    }
    expect(error.message).toBe("Password hashing failed");
    expect(error.cause).toBeUndefined();
    expect(`${error.stack ?? ""}`).not.toContain(PASSWORD);
    expect(errorLog).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(PASSWORD);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("SALTSALT");
    expect(JSON.stringify(errorLog.mock.calls)).toContain("ERR_TEST_FAILURE");
  });

  it("verify and the dummy return quietly and log no secret", async () => {
    const hasher = createHasher();
    const stored = await hasher.hash(PASSWORD);
    const errorLog = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    control.failWith = failWithSecrets();

    await expect(hasher.verify(PASSWORD, stored)).resolves.toEqual({
      isValid: false,
      needsRehash: false,
    });
    await expect(hasher.verifyAgainstDummy(PASSWORD)).resolves.toBeUndefined();

    expect(errorLog).toHaveBeenCalledTimes(2);
    const logged = JSON.stringify(errorLog.mock.calls);
    expect(logged).not.toContain(PASSWORD);
    expect(logged).not.toContain("SALTSALT");
    expect(logged).not.toContain(stored);
  });

  it("frees the slot after a failure, so later hashes still run", async () => {
    const hasher = createHasher();
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    control.failWith = failWithSecrets();
    await Promise.allSettled([hasher.hash("a"), hasher.hash("b"), hasher.hash("c")]);
    control.failWith = undefined;
    const stored = await hasher.hash("works-again");
    expect((await hasher.verify("works-again", stored)).isValid).toBe(true);
  });
});
