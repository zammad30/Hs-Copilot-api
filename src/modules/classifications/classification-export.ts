import { formatHsCode } from "../../common/hs-code/hs-code.js";
import type { ClassificationRow } from "./classifications.repository.js";

// One record of the export, every cell already text. The key order is not the column
// order: the export module owns the columns (contract, Export).
export interface ClassificationExportRecord {
  readonly id: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sku: string;
  readonly description: string;
  readonly material: string;
  readonly intendedUse: string;
  readonly origin: string;
  readonly jurisdiction: string;
  readonly suggestedCode: string;
  readonly finalCode: string;
  readonly overridden: string;
  readonly confidence: string;
  readonly status: string;
  readonly createdBy: string;
}

function dotted(code: string | null): string {
  return code === null || code === "" ? "" : formatHsCode(code);
}

// Absent values are empty cells. Codes are dotted like in the API, dates are the
// ISO strings of the API, a boolean is `true` or `false`.
export function toExportRecord(row: ClassificationRow): ClassificationExportRecord {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sku: row.sku ?? "",
    description: row.description,
    material: row.material ?? "",
    intendedUse: row.intendedUse ?? "",
    origin: row.origin ?? "",
    jurisdiction: row.jurisdiction,
    suggestedCode: dotted(row.suggestedCode),
    finalCode: dotted(row.finalCode),
    overridden: row.overridden ? "true" : "false",
    confidence: String(row.confidence),
    status: row.status,
    createdBy: row.createdBy,
  };
}
