import { isUuidV4 } from "./uuid.js";

describe("isUuidV4", () => {
  it("accepts a lowercase UUID v4", () => {
    expect(isUuidV4("0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22")).toBe(true);
    expect(isUuidV4(crypto.randomUUID())).toBe(true);
  });

  it.each([
    "0C2F6A52-6F1D-4D1C-8D55-6A3F1F0C9B22",
    "0c2f6a52-6f1d-1d1c-8d55-6a3f1f0c9b22",
    "0c2f6a52-6f1d-4d1c-cd55-6a3f1f0c9b22",
    "0c2f6a526f1d4d1c8d556a3f1f0c9b22",
    " 0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22",
    "0c2f6a52-6f1d-4d1c-8d55-6a3f1f0c9b22\n",
    "not-a-uuid",
    "",
  ])("refuses %j", (value) => {
    expect(isUuidV4(value)).toBe(false);
  });

  it("refuses values that are not strings", () => {
    expect(isUuidV4(undefined)).toBe(false);
    expect(isUuidV4(42)).toBe(false);
    expect(isUuidV4(null)).toBe(false);
  });
});
