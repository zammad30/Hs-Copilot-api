import { hashSessionToken } from "./session-token.js";

describe("hashSessionToken", () => {
  it("returns 64 lowercase hex characters", () => {
    expect(hashSessionToken("AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE")).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("is deterministic and differs per token", () => {
    expect(hashSessionToken("a")).toBe(hashSessionToken("a"));
    expect(hashSessionToken("a")).not.toBe(hashSessionToken("b"));
  });

  it("matches the known SHA-256 of a fixed input", () => {
    expect(hashSessionToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
