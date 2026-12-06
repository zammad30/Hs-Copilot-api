import { BATCH_MAX_ROWS } from "../../common/classification/classification-constants.js";

// A hand-written RFC 4180 reader for the batch upload (docs/decisions.md,
// 2026-12-05). One pure function, no dependency. The contract rules it applies:
// UTF-8 with an optional BOM, a comma or a semicolon as delimiter (decided from the
// header line), quoted fields (with "" for a quote and delimiters or line breaks
// inside), fully blank lines ignored. Row numbers are the numbers a spreadsheet
// shows, so the header is row 1 when the file starts with it, a blank line is a row
// and a quoted line break does not start a new row.

export const CSV_MAX_SCANNED_RECORDS = 2000;
export const CSV_MAX_COLUMNS = 50;
export const CSV_MAX_ISSUES = 20;

export interface CsvIssue {
  readonly row: number;
  readonly message: string;
}

export interface CsvRow {
  // The row number as a spreadsheet shows it.
  readonly row: number;
  readonly fields: readonly string[];
}

export interface ParsedCsv {
  readonly delimiter: "," | ";";
  // The first non-blank record, or undefined for an empty file.
  readonly header: CsvRow | undefined;
  // Data rows, blank lines left out. At most BATCH_MAX_ROWS + 1 are kept: a file
  // over the row limit is a 403 and its rows are not read further.
  readonly rows: readonly CsvRow[];
  readonly isOverRowLimit: boolean;
  // Structural problems, in file order, at most CSV_MAX_ISSUES.
  readonly issues: readonly CsvIssue[];
}

export type DecodedCsv =
  | { readonly isValid: true; readonly text: string }
  | { readonly isValid: false; readonly message: string };

// Strict UTF-8 (a BOM is dropped by the decoder). A NUL byte is refused: it means
// the file is binary (a spreadsheet saved under a .csv name), and the database
// cannot store it.
export function decodeCsvBytes(bytes: Uint8Array): DecodedCsv {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { isValid: false, message: "File is not valid UTF-8 text" };
  }
  if (text.includes("\0")) {
    return { isValid: false, message: "File is not a text file" };
  }
  return { isValid: true, text };
}

// The delimiter is the more frequent one of comma and semicolon outside quotes in
// the first record. A tie, or a header with neither, is a comma.
function detectDelimiter(text: string): "," | ";" {
  let commas = 0;
  let semicolons = 0;
  let isQuoted = false;
  for (const char of text) {
    if (char === '"') {
      isQuoted = !isQuoted;
    } else if (!isQuoted) {
      if (char === ",") {
        commas += 1;
      } else if (char === ";") {
        semicolons += 1;
      } else if (char === "\n" || char === "\r") {
        break;
      }
    }
  }
  return semicolons > commas ? ";" : ",";
}

interface RawRecord {
  readonly row: number;
  readonly fields: string[];
  // True for a line that holds nothing, or only white space, and no quotes.
  readonly isBlank: boolean;
}

export function parseCsv(text: string): ParsedCsv {
  const delimiter = detectDelimiter(text);
  const issues: CsvIssue[] = [];
  const addIssue = (row: number, message: string): void => {
    if (issues.length < CSV_MAX_ISSUES) {
      issues.push({ row, message });
    }
  };

  const records: RawRecord[] = [];
  let position = 0;
  let rowNumber = 0;
  let isTruncated = false;

  while (position < text.length) {
    if (rowNumber >= CSV_MAX_SCANNED_RECORDS) {
      isTruncated = true;
      break;
    }
    rowNumber += 1;
    const fields: string[] = [];
    let isBlank = true;
    let hasProblem = false;

    // One record: fields until a line break outside quotes, or the end.
    for (;;) {
      let field = "";
      if (text[position] === '"') {
        isBlank = false;
        position += 1;
        let isClosed = false;
        while (position < text.length) {
          const char = text[position];
          if (char === '"') {
            if (text[position + 1] === '"') {
              field += '"';
              position += 2;
              continue;
            }
            position += 1;
            isClosed = true;
            break;
          }
          field += char;
          position += 1;
        }
        if (!isClosed) {
          addIssue(rowNumber, "Quoted field is not closed");
          hasProblem = true;
        } else {
          const next = text[position];
          if (next !== undefined && next !== delimiter && next !== "\n" && next !== "\r") {
            addIssue(rowNumber, "Unexpected text after a closing quote");
            hasProblem = true;
          }
        }
      } else {
        while (position < text.length) {
          const char = text[position];
          if (char === delimiter || char === "\n" || char === "\r") {
            break;
          }
          if (char === '"') {
            if (!hasProblem) {
              addIssue(rowNumber, "Unexpected quote in an unquoted field");
            }
            hasProblem = true;
          }
          field += char;
          position += 1;
        }
        if (field.trim() !== "") {
          isBlank = false;
        }
      }

      if (hasProblem) {
        // Skip to the end of the line so one broken record is one issue.
        while (position < text.length && text[position] !== "\n" && text[position] !== "\r") {
          position += 1;
        }
      }
      fields.push(field);

      const next = text[position];
      if (next === delimiter && !hasProblem) {
        position += 1;
        isBlank = false;
        continue;
      }
      break;
    }

    // The line break: CRLF, LF or a lone CR.
    if (text[position] === "\r") {
      position += 1;
      if (text[position] === "\n") {
        position += 1;
      }
    } else if (text[position] === "\n") {
      position += 1;
    }
    records.push({ row: rowNumber, fields, isBlank: isBlank && fields.length === 1 });
    if (hasProblem) {
      // A broken record has unreliable fields. It stays a record so the row
      // numbers after it are right, but its fields are not used.
      records[records.length - 1] = { row: rowNumber, fields: [], isBlank: false };
    }
  }

  const nonBlank = records.filter((record) => !record.isBlank);
  const headerRecord = nonBlank[0];
  const header: CsvRow | undefined =
    headerRecord === undefined ? undefined : { row: headerRecord.row, fields: headerRecord.fields };
  const dataRecords = nonBlank.slice(1);
  const isOverRowLimit = dataRecords.length > BATCH_MAX_ROWS;
  // Stopping at the scan limit is only a problem when the rows read are not already
  // over the row limit, which is a 403 on every plan (contract, Batches and CSV).
  if (isTruncated && !isOverRowLimit) {
    addIssue(rowNumber + 1, `File has more than ${CSV_MAX_SCANNED_RECORDS} lines`);
  }
  const rows: CsvRow[] = dataRecords
    .slice(0, BATCH_MAX_ROWS + 1)
    .map((record) => ({ row: record.row, fields: record.fields }));

  if (header !== undefined && header.fields.length > CSV_MAX_COLUMNS) {
    addIssue(header.row, `More than ${CSV_MAX_COLUMNS} columns`);
  }
  for (const record of rows) {
    if (record.fields.length > CSV_MAX_COLUMNS) {
      addIssue(record.row, `More than ${CSV_MAX_COLUMNS} columns`);
    }
  }

  return {
    delimiter,
    header,
    rows,
    isOverRowLimit,
    issues: [...issues].sort((a, b) => a.row - b.row),
  };
}
