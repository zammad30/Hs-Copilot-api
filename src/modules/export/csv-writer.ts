// Pure CSV writer for the export (contract, Export): RFC 4180 quoting, CRLF line
// ends, and a guard against spreadsheet formulas.

export const CSV_BOM = "﻿";
export const CSV_LINE_END = "\r\n";

const FORMULA_STARTS = new Set(["=", "+", "-", "@", "\t", "\r"]);

// A cell that starts with one of these characters can run as a formula in a
// spreadsheet, so it gets a leading apostrophe. The guard runs before the quoting,
// so the apostrophe sits inside the quotes.
function guardFormula(value: string): string {
  const first = value.charAt(0);
  return FORMULA_STARTS.has(first) ? `'${value}` : value;
}

// A cell is quoted when it holds a comma, a quote or a line break. A quote inside
// is doubled.
export function escapeCsvCell(value: string): string {
  const guarded = guardFormula(value);
  if (!/[",\r\n]/.test(guarded)) {
    return guarded;
  }
  return `"${guarded.replaceAll('"', '""')}"`;
}

export function csvLine(cells: readonly string[]): string {
  return `${cells.map(escapeCsvCell).join(",")}${CSV_LINE_END}`;
}
