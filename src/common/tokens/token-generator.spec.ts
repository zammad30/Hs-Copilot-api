import { TokenGenerator } from "./token-generator.js";

describe("TokenGenerator", () => {
  it("makes 43 base64url characters and a new token each time", () => {
    const generator = new TokenGenerator();
    const first = generator.newToken();
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generator.newToken()).not.toBe(first);
  });
});
