import { buildSearchTerms } from "./classification-search.js";

describe("buildSearchTerms", () => {
  it("makes a contains pattern for the description", () => {
    expect(buildSearchTerms("headphones")).toEqual({ descriptionPattern: "%headphones%" });
  });

  it.each([
    ["100%", "%100\\%%"],
    ["a_b", "%a\\_b%"],
    ["back\\slash", "%back\\\\slash%"],
    ["%_\\", "%\\%\\_\\\\%"],
  ])("escapes the wildcards of %j so they match themselves", (term, pattern) => {
    expect(buildSearchTerms(term).descriptionPattern).toBe(pattern);
  });

  it.each([
    ["8518", "8518"],
    ["8518.30", "851830"],
    ["8518 30 0000", "8518300000"],
    ["8518-30", "851830"],
    [" 85.18 ", "8518"],
  ])("also matches the stored codes for the code-like term %j (digits %s)", (term, digits) => {
    expect(buildSearchTerms(term).codeDigits).toBe(digits);
  });

  it.each(["...", "- -", "8518a", "ab12", "12,5", "SKU-12"])(
    "does not match codes for %j",
    (term) => {
      expect(buildSearchTerms(term).codeDigits).toBeUndefined();
    },
  );

  it("keeps the raw term in the description pattern even for a code-like term", () => {
    expect(buildSearchTerms("8518.30").descriptionPattern).toBe("%8518.30%");
  });
});
