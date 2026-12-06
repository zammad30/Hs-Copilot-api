import { readBatchCsv } from "./batch-csv.js";
import type { BatchMapping } from "./batch-csv.js";

const MAPPING: BatchMapping = { description: "Description", sku: "SKU", material: "Material" };
const HEADER = "SKU,Description,Material\n";

function read(text: string, mapping: BatchMapping = MAPPING) {
  return readBatchCsv(new TextEncoder().encode(text), mapping);
}

describe("readBatchCsv", () => {
  it("maps the columns by header name, trims, and treats blank sku and material as absent", () => {
    expect(read(`${HEADER}A1, Headphones ,plastic\n, Shoes , \n`)).toEqual({
      kind: "ok",
      rows: [
        { row: 2, description: "Headphones", sku: "A1", material: "plastic" },
        { row: 3, description: "Shoes", sku: undefined, material: undefined },
      ],
    });
  });

  it("needs only the description mapping", () => {
    expect(read("Description\nx\n", { description: "Description" })).toEqual({
      kind: "ok",
      rows: [{ row: 2, description: "x", sku: undefined, material: undefined }],
    });
  });

  it.each([
    [
      "a mapped header that is not in the file",
      `Other\nx\n`,
      [
        { row: 1, message: 'Column "Description" is not in the file' },
        { row: 1, message: 'Column "SKU" is not in the file' },
        { row: 1, message: 'Column "Material" is not in the file' },
      ],
    ],
    [
      "a repeated header",
      `Description,Description\nx,y\n`,
      [
        { row: 1, message: 'Column "Description" appears more than once' },
        { row: 1, message: 'Column "SKU" is not in the file' },
        { row: 1, message: 'Column "Material" is not in the file' },
      ],
    ],
    ["an empty file", "", [{ row: 1, message: "File is empty" }]],
    ["no data rows", `${HEADER}`, [{ row: 1, message: "File has no data rows" }]],
    [
      "a row with too few fields",
      `${HEADER}A,x\n`,
      [{ row: 2, message: "Row has 2 fields, the header has 3" }],
    ],
    ["an empty description", `${HEADER}A,  ,m\n`, [{ row: 2, message: "Description is empty" }]],
    [
      "a long description",
      `${HEADER}A,${"d".repeat(1001)},m\n`,
      [{ row: 2, message: "Description is longer than 1000 characters" }],
    ],
    [
      "a long sku",
      `${HEADER}${"s".repeat(101)},d,m\n`,
      [{ row: 2, message: "SKU is longer than 100 characters" }],
    ],
    [
      "a long material",
      `${HEADER}A,d,${"m".repeat(201)}\n`,
      [{ row: 2, message: "Material is longer than 200 characters" }],
    ],
  ])("is invalid for %s", (_name, text, issues) => {
    expect(read(text)).toEqual({ kind: "invalid", issues });
  });

  it("is invalid for invalid UTF-8 and for a binary file", () => {
    expect(readBatchCsv(new Uint8Array([0xff, 0xfe, 0x00]), MAPPING).kind).toBe("invalid");
  });

  it("reports the issues in row order and at most 20", () => {
    const rows = Array.from({ length: 30 }, () => "A, ,m\n").join("");
    const result = read(`${HEADER}${rows}`);
    expect(result.kind).toBe("invalid");
    if (result.kind === "invalid") {
      expect(result.issues).toHaveLength(20);
      expect(result.issues.map((issue) => issue.row)).toEqual(
        Array.from({ length: 20 }, (_, i) => i + 2),
      );
    }
  });

  it("reports a file over 500 rows as too many rows, but a 422 issue wins", () => {
    const rows = "A,d,m\n".repeat(600);
    expect(read(`${HEADER}${rows}`)).toEqual({ kind: "too_many_rows", rowCount: 501 });
    expect(read(`${HEADER}A, ,m\n${rows}`).kind).toBe("invalid");
    expect(read(`${HEADER}${"A,d,m\n".repeat(500)}`).kind).toBe("ok");
  });
});
