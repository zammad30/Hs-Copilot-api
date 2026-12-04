import { isCsvUpload, sanitizeFilename } from "./batch-upload.js";

describe("isCsvUpload", () => {
  it.each([
    ["items.csv", "application/octet-stream", true],
    ["ITEMS.CSV", "", true],
    ["items.txt", "text/csv", true],
    ["items.txt", "text/csv; charset=utf-8", true],
    ["items.xls", "application/vnd.ms-excel", true],
    ["items.txt", "text/plain", true],
    ["items.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", false],
    ["items.csv.exe", "application/octet-stream", false],
    ["items", "image/png", false],
  ])("%s with %s is %s", (name, type, expected) => {
    expect(isCsvUpload(name, type)).toBe(expected);
  });
});

describe("sanitizeFilename", () => {
  it.each([
    ["items.csv", "items.csv"],
    ["C:\\Users\\me\\items.csv", "items.csv"],
    ["../../etc/items.csv", "items.csv"],
    ["it\u0000ems\n.csv", "items.csv"],
    ["  ", "upload.csv"],
    ["dir/", "upload.csv"],
    ["tüt.csv", "tüt.csv"],
  ])("cleans %j to %j", (input, expected) => {
    expect(sanitizeFilename(input)).toBe(expected);
  });

  it("cuts the name to 255 characters", () => {
    expect(Array.from(sanitizeFilename(`${"a".repeat(300)}.csv`))).toHaveLength(255);
  });
});
