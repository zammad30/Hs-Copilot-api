import {
  ATTRIBUTE_MAX,
  BATCH_MAX_ROWS,
  DESCRIPTION_MAX,
  SKU_MAX,
} from "../../common/classification/classification-constants.js";
import { CSV_MAX_ISSUES, decodeCsvBytes, parseCsv } from "./csv-parser.js";
import type { CsvIssue } from "./csv-parser.js";

// Every value is a CSV header name (contract, Batches and CSV). Only description is
// required. intendedUse and origin cannot be mapped.
export interface BatchMapping {
  readonly description: string;
  readonly sku?: string | undefined;
  readonly material?: string | undefined;
}

export interface BatchCsvRow {
  // The row number as a spreadsheet shows it (the header is row 1).
  readonly row: number;
  readonly description: string;
  readonly sku: string | undefined;
  readonly material: string | undefined;
}

export type BatchCsvResult =
  | { readonly kind: "invalid"; readonly issues: readonly CsvIssue[] }
  // More than BATCH_MAX_ROWS data rows: a 403 batch_rows, not a 422. `rowCount` is
  // the number of rows that were read, which is at least one over the limit.
  | { readonly kind: "too_many_rows"; readonly rowCount: number }
  | { readonly kind: "ok"; readonly rows: readonly BatchCsvRow[] };

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

// Decodes, parses and checks one upload against its mapping. The result is either
// the issues (all of them first, at most 20, in row order), the row count of a file
// that is over the limit, or the clean rows. Order inside the 422: the structure of
// the file first, then the mapping against the header, then each row. A file over
// the row limit is only reported as such when it has no issue in the rows read.
export function readBatchCsv(bytes: Uint8Array, mapping: BatchMapping): BatchCsvResult {
  const decoded = decodeCsvBytes(bytes);
  if (!decoded.isValid) {
    return { kind: "invalid", issues: [{ row: 1, message: decoded.message }] };
  }
  const parsed = parseCsv(decoded.text);
  const issues: CsvIssue[] = [...parsed.issues];
  const { header } = parsed;

  if (header === undefined) {
    return { kind: "invalid", issues: [{ row: 1, message: "File is empty" }] };
  }

  const positions = new Map<string, number>();
  if (header.fields.length > 0) {
    const seen = new Set<string>();
    header.fields.forEach((cell, index) => {
      const name = cell.trim();
      if (seen.has(name)) {
        issues.push({ row: header.row, message: `Column "${name}" appears more than once` });
      }
      seen.add(name);
      if (!positions.has(name)) {
        positions.set(name, index);
      }
    });
  }
  const mapped = [
    ["description", mapping.description],
    ["sku", mapping.sku],
    ["material", mapping.material],
  ] as const;
  const columnOf = (key: "description" | "sku" | "material"): number | undefined => {
    const entry = mapped.find(([name]) => name === key)?.[1];
    return entry === undefined ? undefined : positions.get(entry.trim());
  };
  if (header.fields.length > 0) {
    for (const [, name] of mapped) {
      if (name !== undefined && !positions.has(name.trim())) {
        issues.push({ row: header.row, message: `Column "${name.trim()}" is not in the file` });
      }
    }
  }
  const descriptionColumn = columnOf("description");
  const skuColumn = columnOf("sku");
  const materialColumn = columnOf("material");

  if (parsed.rows.length === 0) {
    issues.push({ row: header.row, message: "File has no data rows" });
  }

  const rows: BatchCsvRow[] = [];
  for (const record of parsed.rows.slice(0, BATCH_MAX_ROWS)) {
    // A broken record has no fields and its problem is already in the issues.
    if (record.fields.length === 0) {
      continue;
    }
    if (header.fields.length > 0 && record.fields.length !== header.fields.length) {
      issues.push({
        row: record.row,
        message: `Row has ${record.fields.length} fields, the header has ${header.fields.length}`,
      });
      continue;
    }
    const description =
      descriptionColumn === undefined ? "" : (record.fields[descriptionColumn] ?? "").trim();
    const sku = optional(skuColumn === undefined ? undefined : record.fields[skuColumn]);
    const material = optional(
      materialColumn === undefined ? undefined : record.fields[materialColumn],
    );
    // A description column that is not in the header is already one issue at the
    // header, not one per row.
    if (descriptionColumn !== undefined && description === "") {
      issues.push({ row: record.row, message: "Description is empty" });
    } else if (descriptionColumn !== undefined && description.length > DESCRIPTION_MAX) {
      issues.push({
        row: record.row,
        message: `Description is longer than ${DESCRIPTION_MAX} characters`,
      });
    }
    if (sku !== undefined && sku.length > SKU_MAX) {
      issues.push({ row: record.row, message: `SKU is longer than ${SKU_MAX} characters` });
    }
    if (material !== undefined && material.length > ATTRIBUTE_MAX) {
      issues.push({
        row: record.row,
        message: `Material is longer than ${ATTRIBUTE_MAX} characters`,
      });
    }
    rows.push({ row: record.row, description, sku, material });
  }

  if (issues.length > 0) {
    const sorted = [...issues].sort((a, b) => a.row - b.row).slice(0, CSV_MAX_ISSUES);
    return { kind: "invalid", issues: sorted };
  }
  if (parsed.isOverRowLimit) {
    return { kind: "too_many_rows", rowCount: parsed.rows.length };
  }
  return { kind: "ok", rows };
}
