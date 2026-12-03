import { generateToken, hashToken } from "./opaque-token.js";

describe("generateToken", () => {
  it("returns 43 base64url characters and a different value each time", () => {
    const first = generateToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(first);
  });
});

describe("hashToken", () => {
  it("returns 64 lowercase hex characters", () => {
    expect(hashToken("AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic and differs per token", () => {
    expect(hashToken("a")).toBe(hashToken("a"));
    expect(hashToken("a")).not.toBe(hashToken("b"));
  });

  it("matches the known SHA-256 of a fixed input", () => {
    expect(hashToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
