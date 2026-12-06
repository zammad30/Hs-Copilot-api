import {
  CSV_MAX_COLUMNS,
  CSV_MAX_ISSUES,
  CSV_MAX_SCANNED_RECORDS,
  decodeCsvBytes,
  parseCsv,
} from "./csv-parser.js";

function fieldsOf(text: string) {
  const parsed = parseCsv(text);
  return { header: parsed.header?.fields, rows: parsed.rows.map((row) => row.fields) };
}

describe("parseCsv", () => {
  it.each([
    ["a,b\n1,2\n", { header: ["a", "b"], rows: [["1", "2"]] }],
    ["a,b\r\n1,2\r\n", { header: ["a", "b"], rows: [["1", "2"]] }],
    ["a,b\r1,2\r", { header: ["a", "b"], rows: [["1", "2"]] }],
    ["a,b\n1,2", { header: ["a", "b"], rows: [["1", "2"]] }],
    ["a;b\n1;2\n", { header: ["a", "b"], rows: [["1", "2"]] }],
    ["a,b\n1;x,2\n", { header: ["a", "b"], rows: [["1;x", "2"]] }],
    ['a,b\n"x,y","he said ""hi"""\n', { header: ["a", "b"], rows: [["x,y", 'he said "hi"']] }],
    ['a,b\n"line\nbreak",2\n', { header: ["a", "b"], rows: [["line\nbreak", "2"]] }],
    ["a,b\n,\n", { header: ["a", "b"], rows: [["", ""]] }],
    ["a,b\n1,\n", { header: ["a", "b"], rows: [["1", ""]] }],
    ['"a;b",c\n1,2\n', { header: ["a;b", "c"], rows: [["1", "2"]] }],
    ["only\nx\n", { header: ["only"], rows: [["x"]] }],
  ])("reads %j", (text, expected) => {
    expect(fieldsOf(text)).toEqual(expected);
    expect(parseCsv(text).issues).toEqual([]);
  });

  it("picks the more frequent delimiter of the header line, a tie is a comma", () => {
    expect(parseCsv("a;b;c,d\n").delimiter).toBe(";");
    expect(parseCsv("a,b;c\n").delimiter).toBe(",");
    expect(parseCsv("abc\n").delimiter).toBe(",");
    expect(parseCsv('"a;b;c",d\n').delimiter).toBe(",");
  });

  it("numbers rows like a spreadsheet: blank lines count, a quoted line break does not", () => {
    const parsed = parseCsv('d\n\n"a\nb"\n   \nc\n');
    expect(parsed.header?.row).toBe(1);
    expect(parsed.rows.map((row) => [row.row, row.fields[0]])).toEqual([
      [3, "a\nb"],
      [5, "c"],
    ]);
  });

  it("takes the first non-blank record as the header and counts the blank lines before it", () => {
    const parsed = parseCsv("\n\nd\nx\n");
    expect(parsed.header?.row).toBe(3);
    expect(parsed.rows[0]?.row).toBe(4);
  });

  it("has no header for an empty file or only blank lines", () => {
    expect(parseCsv("").header).toBeUndefined();
    expect(parseCsv("\n\n  \n").header).toBeUndefined();
  });

  it.each([
    ['a,b\n1,"open\n', 2, "Quoted field is not closed"],
    ['a,b\n1,"x"y\n', 2, "Unexpected text after a closing quote"],
    ['a,b\nab"c,2\n', 2, "Unexpected quote in an unquoted field"],
    ['a,b\n1,2\nab"c,2\n', 3, "Unexpected quote in an unquoted field"],
  ])("reports %j as one issue at row %i", (text, row, message) => {
    expect(parseCsv(text).issues).toEqual([{ row, message }]);
  });

  it("keeps the row numbers right after a broken record", () => {
    const parsed = parseCsv('a,b\nx"y,2\nok,3\n');
    expect(parsed.issues).toHaveLength(1);
    expect(parsed.rows.map((row) => row.row)).toEqual([2, 3]);
    expect(parsed.rows[0]?.fields).toEqual([]);
    expect(parsed.rows[1]?.fields).toEqual(["ok", "3"]);
  });

  it("caps the issues at 20", () => {
    const text = `a,b\n${'x"y,1\n'.repeat(30)}`;
    expect(parseCsv(text).issues).toHaveLength(CSV_MAX_ISSUES);
  });

  it("keeps at most 501 data rows and says the file is over the limit", () => {
    const text = `d\n${"x\n".repeat(600)}`;
    const parsed = parseCsv(text);
    expect(parsed.isOverRowLimit).toBe(true);
    expect(parsed.rows).toHaveLength(501);
    expect(parseCsv(`d\n${"x\n".repeat(500)}`).isOverRowLimit).toBe(false);
  });

  it("stops at the scan limit: an issue for blank lines, none when the rows are already over the limit", () => {
    const blanks = parseCsv(`d\n${"\n".repeat(CSV_MAX_SCANNED_RECORDS + 10)}`);
    expect(blanks.issues.map((issue) => issue.message)).toEqual([
      `File has more than ${CSV_MAX_SCANNED_RECORDS} lines`,
    ]);
    const rows = parseCsv(`d\n${"x\n".repeat(CSV_MAX_SCANNED_RECORDS + 10)}`);
    expect(rows.issues).toEqual([]);
    expect(rows.isOverRowLimit).toBe(true);
  });

  it("refuses more than 50 columns in the header and in a row", () => {
    const wide = Array.from({ length: CSV_MAX_COLUMNS + 1 }, (_, index) => `c${index}`).join(",");
    expect(parseCsv(`${wide}\n`).issues).toEqual([{ row: 1, message: "More than 50 columns" }]);
    expect(parseCsv(`a\n${wide}\n`).issues).toEqual([{ row: 2, message: "More than 50 columns" }]);
  });
});

describe("decodeCsvBytes", () => {
  it("drops a UTF-8 BOM and keeps other characters", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("a,é\n")]);
    expect(decodeCsvBytes(bytes)).toEqual({ isValid: true, text: "a,é\n" });
  });

  it.each([
    ["invalid UTF-8", new Uint8Array([0x61, 0xff, 0xfe])],
    ["a NUL byte", new Uint8Array([0x61, 0x00, 0x62])],
  ])("refuses %s", (_name, bytes) => {
    expect(decodeCsvBytes(bytes).isValid).toBe(false);
  });
});
