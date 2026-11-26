import { shouldLoadEnvFile } from "./env-file.js";

describe("shouldLoadEnvFile", () => {
  it("loads the file when NODE_ENV is unset, empty or development", () => {
    expect(shouldLoadEnvFile({})).toBe(true);
    expect(shouldLoadEnvFile({ NODE_ENV: "" })).toBe(true);
    expect(shouldLoadEnvFile({ NODE_ENV: "development" })).toBe(true);
  });

  it("never loads the file in production, test or anything else", () => {
    expect(shouldLoadEnvFile({ NODE_ENV: "production" })).toBe(false);
    expect(shouldLoadEnvFile({ NODE_ENV: "test" })).toBe(false);
    expect(shouldLoadEnvFile({ NODE_ENV: "staging" })).toBe(false);
  });
});
