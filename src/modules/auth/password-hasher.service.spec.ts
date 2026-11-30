import { loadEnv } from "../../config/load-env.js";
import { PasswordHashError, PasswordHasher } from "./password-hasher.service.js";

const DB_URL = "postgresql://u:p@localhost:5432/db";

function createHasher(logN = 10): PasswordHasher {
  return new PasswordHasher(loadEnv({ DATABASE_URL: DB_URL, PASSWORD_HASH_LOG_N: String(logN) }));
}

const PHC_PATTERN = /^\$scrypt\$ln=10,r=8,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;

describe("PasswordHasher", () => {
  const hasher = createHasher();

  describe("hash and verify", () => {
    it("round trips and writes a PHC string", async () => {
      const stored = await hasher.hash("correct horse battery staple");
      expect(stored).toMatch(PHC_PATTERN);
      await expect(hasher.verify("correct horse battery staple", stored)).resolves.toEqual({
        isValid: true,
        needsRehash: false,
      });
    });

    it("rejects a wrong password without a rehash flag", async () => {
      const stored = await hasher.hash("right-password");
      await expect(hasher.verify("wrong-password", stored)).resolves.toEqual({
        isValid: false,
        needsRehash: false,
      });
    });

    it("makes a different hash each time (random salt)", async () => {
      const first = await hasher.hash("same-password");
      const second = await hasher.hash("same-password");
      expect(first).not.toBe(second);
      expect((await hasher.verify("same-password", second)).isValid).toBe(true);
    });

    it("hashes the empty string and a 128 character password", async () => {
      const long = "x".repeat(128);
      expect((await hasher.verify("", await hasher.hash(""))).isValid).toBe(true);
      expect((await hasher.verify(long, await hasher.hash(long))).isValid).toBe(true);
    });

    it("does not trim the password", async () => {
      const stored = await hasher.hash(" spaced ");
      expect((await hasher.verify("spaced", stored)).isValid).toBe(false);
      expect((await hasher.verify(" spaced ", stored)).isValid).toBe(true);
    });
  });

  describe("NFKC normalization", () => {
    it("treats composed and decomposed forms as the same password", async () => {
      const composed = "café";
      const decomposed = "café";
      expect(composed).not.toBe(decomposed);
      expect((await hasher.verify(decomposed, await hasher.hash(composed))).isValid).toBe(true);
      expect((await hasher.verify(composed, await hasher.hash(decomposed))).isValid).toBe(true);
    });

    it("folds compatibility characters", async () => {
      const stored = await hasher.hash("ﬁnance");
      expect((await hasher.verify("finance", stored)).isValid).toBe(true);
    });

    it("still tells different passwords apart", async () => {
      const stored = await hasher.hash("café");
      expect((await hasher.verify("cafe", stored)).isValid).toBe(false);
    });
  });

  describe("malformed and hostile stored hashes", () => {
    it.each([
      "",
      "plain text",
      "$scrypt$",
      "$scrypt$ln=10,r=8,p=1$AAAA$AAAA",
      "$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA",
      "$scrypt$ln=10,r=8,p=1$" + "A".repeat(5000),
    ])("returns invalid and does not throw for %j", async (stored) => {
      await expect(hasher.verify("anything", stored)).resolves.toEqual({
        isValid: false,
        needsRehash: false,
      });
    });

    it("refuses parameters over the limit", async () => {
      const salt = "A".repeat(22);
      const key = "A".repeat(43);
      for (const parameters of [
        "ln=19,r=8,p=1",
        "ln=31,r=8,p=1",
        "ln=10,r=1000,p=1",
        "ln=10,r=8,p=100",
      ]) {
        const stored = `$scrypt$${parameters}$${salt}$${key}`;
        await expect(hasher.verify("anything", stored)).resolves.toEqual({
          isValid: false,
          needsRehash: false,
        });
      }
    });
  });

  describe("rehash flag", () => {
    it("is set when the stored cost is lower than the current cost", async () => {
      const stored = await createHasher(10).hash("pw-value");
      await expect(createHasher(11).verify("pw-value", stored)).resolves.toEqual({
        isValid: true,
        needsRehash: true,
      });
    });

    it("is set when the stored cost is higher than the current cost", async () => {
      const stored = await createHasher(11).hash("pw-value");
      await expect(createHasher(10).verify("pw-value", stored)).resolves.toEqual({
        isValid: true,
        needsRehash: true,
      });
    });

    it("is not set after a wrong password", async () => {
      const stored = await createHasher(10).hash("pw-value");
      await expect(createHasher(11).verify("other", stored)).resolves.toEqual({
        isValid: false,
        needsRehash: false,
      });
    });
  });

  describe("verifyAgainstDummy", () => {
    it("resolves with nothing for any password", async () => {
      await expect(hasher.verifyAgainstDummy("anything")).resolves.toBeUndefined();
      await expect(hasher.verifyAgainstDummy("")).resolves.toBeUndefined();
    });
  });

  describe("input guard", () => {
    const tooLong = "x".repeat(1025);

    it("throws a fixed error from hash", async () => {
      await expect(hasher.hash(tooLong)).rejects.toBeInstanceOf(PasswordHashError);
    });

    it("returns invalid from verify", async () => {
      const stored = await hasher.hash("short");
      await expect(hasher.verify(tooLong, stored)).resolves.toEqual({
        isValid: false,
        needsRehash: false,
      });
    });
  });

  it("works at the production default cost (memory limit is large enough)", async () => {
    const production = createHasher(17);
    const stored = await production.hash("production-cost");
    expect(stored.startsWith("$scrypt$ln=17,r=8,p=1$")).toBe(true);
    await expect(production.verify("production-cost", stored)).resolves.toEqual({
      isValid: true,
      needsRehash: false,
    });
  }, 30000);
});
