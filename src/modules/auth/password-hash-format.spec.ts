import {
  KEY_BYTES,
  SALT_BYTES,
  formatHash,
  needsRehash,
  parseHash,
} from "./password-hash-format.js";

const SALT = Buffer.alloc(SALT_BYTES, 7);
const KEY = Buffer.alloc(KEY_BYTES, 9);
const SALT_TEXT = SALT.toString("base64").replace(/=+$/, "");
const KEY_TEXT = KEY.toString("base64").replace(/=+$/, "");

function hashWith(parameters: string, salt = SALT_TEXT, key = KEY_TEXT): string {
  return `$scrypt$${parameters}$${salt}$${key}`;
}

describe("formatHash and parseHash", () => {
  it("writes the PHC form with unpadded base64", () => {
    const text = formatHash(17, SALT, KEY);
    expect(text).toBe(`$scrypt$ln=17,r=8,p=1$${SALT_TEXT}$${KEY_TEXT}`);
    expect(text.split("$").slice(3).join("")).not.toContain("=");
  });

  it("parses what it wrote", () => {
    const parsed = parseHash(formatHash(14, SALT, KEY));
    expect(parsed?.logN).toBe(14);
    expect(parsed?.salt.equals(SALT)).toBe(true);
    expect(parsed?.key.equals(KEY)).toBe(true);
  });

  it.each([
    ["empty", ""],
    ["another algorithm", `$argon2id$ln=17,r=8,p=1$${SALT_TEXT}$${KEY_TEXT}`],
    ["no prefix", `scrypt$ln=17,r=8,p=1$${SALT_TEXT}$${KEY_TEXT}`],
    ["missing key", `$scrypt$ln=17,r=8,p=1$${SALT_TEXT}`],
    ["extra part", `${hashWith("ln=17,r=8,p=1")}$extra`],
    ["parameters in another order", hashWith("r=8,ln=17,p=1")],
    ["ln below the minimum", hashWith("ln=9,r=8,p=1")],
    ["ln above the maximum", hashWith("ln=19,r=8,p=1")],
    ["huge ln", hashWith("ln=99,r=8,p=1")],
    ["ln with a leading zero", hashWith("ln=017,r=8,p=1")],
    ["ln not a number", hashWith("ln=x,r=8,p=1")],
    ["r not 8", hashWith("ln=17,r=9,p=1")],
    ["huge r", hashWith("ln=17,r=99,p=1")],
    ["p not 1", hashWith("ln=17,r=8,p=2")],
    ["huge p", hashWith("ln=17,r=8,p=99")],
    ["salt too short", hashWith("ln=17,r=8,p=1", "AAAA")],
    ["key too short", hashWith("ln=17,r=8,p=1", SALT_TEXT, "AAAA")],
    ["salt not base64", hashWith("ln=17,r=8,p=1", "!!!!!!!!!!!!!!!!!!!!!!")],
    ["salt with padding", hashWith("ln=17,r=8,p=1", SALT.toString("base64"))],
    ["key not canonical", hashWith("ln=17,r=8,p=1", SALT_TEXT, KEY_TEXT.slice(0, -1) + "B")],
    ["very long text", "$scrypt$".padEnd(5000, "a")],
  ])("returns undefined for %s", (_name, text) => {
    expect(parseHash(text)).toBeUndefined();
  });
});

describe("needsRehash", () => {
  it("is true only when the cost differs from the current cost", () => {
    const parsed = parseHash(formatHash(15, SALT, KEY));
    if (parsed === undefined) {
      throw new Error("expected a parsed hash");
    }
    expect(needsRehash(parsed, 15)).toBe(false);
    expect(needsRehash(parsed, 17)).toBe(true);
    expect(needsRehash(parsed, 12)).toBe(true);
  });
});
