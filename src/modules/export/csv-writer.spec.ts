import { parseCsv } from "../batches/csv-parser.js";
import { CSV_BOM, csvLine, escapeCsvCell } from "./csv-writer.js";

describe("escapeCsvCell", () => {
  it.each([
    ["", ""],
    ["plain text", "plain text"],
    ["8518.30.0000", "8518.30.0000"],
    ["a,b", '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ["line\nbreak", '"line\nbreak"'],
    ["line\r\nbreak", '"line\r\nbreak"'],
    ["café, naïve", '"café, naïve"'],
  ])("quotes %j as %j", (input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected);
  });

  it.each([
    ["=SUM(A1)", "'=SUM(A1)"],
    ["+1", "'+1"],
    ["-1", "'-1"],
    ["@cmd", "'@cmd"],
    ["\tTabbed", "'\tTabbed"],
    ["\rReturn", `"'\rReturn"`],
    ["=1,2", `"'=1,2"`],
    ['=HYPERLINK("x")', `"'=HYPERLINK(""x"")"`],
  ])("guards %j before quoting: %j", (input, expected) => {
    expect(escapeCsvCell(input)).toBe(expected);
  });

  it.each(["a=b", "x-y", " =spaced", "'quoted"])("leaves %j alone", (input) => {
    expect(escapeCsvCell(input)).toBe(input);
  });
});

describe("csvLine", () => {
  it("joins the cells with commas and ends with CRLF", () => {
    expect(csvLine(["a", "b,c", ""])).toBe('a,"b,c",\r\n');
  });

  it("writes an empty cell list as an empty line", () => {
    expect(csvLine([])).toBe("\r\n");
  });
});

describe("round trip with the batch CSV parser", () => {
  const header = ["id", "description", "note"];
  const records = [
    ["1", "Wireless headphones, over-ear", 'He said "ok"'],
    ["2", "Line one\nline two", "carriage\r\nreturn"],
    ["3", "Ünïcödé 日本語", ""],
    ["4", "semi;colon", "tail"],
  ];

  it("reads back what it wrote, with spreadsheet row numbers", () => {
    const text = [header, ...records].map(csvLine).join("");

    const parsed = parseCsv(text);

    expect(parsed.issues).toEqual([]);
    expect(parsed.delimiter).toBe(",");
    expect(parsed.header?.fields).toEqual(header);
    expect(parsed.rows.map((row) => row.fields)).toEqual(records);
    expect(parsed.rows.map((row) => row.row)).toEqual([2, 3, 4, 5]);
  });

  it("reads a guarded cell back with its apostrophe", () => {
    const lines = [csvLine(["a", "b"]), csvLine(["=1+1", "-5"])];

    const parsed = parseCsv(lines.join(""));

    expect(parsed.rows[0]?.fields).toEqual(["'=1+1", "'-5"]);
  });

  it("exposes the byte order mark as one character", () => {
    expect(CSV_BOM).toBe("﻿");
    expect(CSV_BOM).toHaveLength(1);
  });
});
