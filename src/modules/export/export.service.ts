import { Injectable } from "@nestjs/common";
import type { AuthenticatedUser } from "../../common/http/request-user.js";
import { Clock } from "../../common/time/clock.js";
import type { ClassificationExportRecord } from "../classifications/classification-export.js";
import type { ExportClassificationsQuery } from "../classifications/classifications-collection.schemas.js";
import { ClassificationsCollectionService } from "../classifications/classifications-collection.service.js";
import { CSV_BOM, csvLine } from "./csv-writer.js";
import { ExportLimits } from "./export-limits.js";

// The columns of the contract (Export), in order.
export const EXPORT_COLUMNS = [
  "id",
  "createdAt",
  "updatedAt",
  "sku",
  "description",
  "material",
  "intendedUse",
  "origin",
  "jurisdiction",
  "suggestedCode",
  "finalCode",
  "overridden",
  "confidence",
  "status",
  "createdBy",
] as const satisfies readonly (keyof ClassificationExportRecord)[];

export interface CsvDownload {
  readonly filename: string;
  readonly isTruncated: boolean;
  // The text of the file in pieces. The first piece (BOM, header and the first
  // chunk of rows) is already read when this is returned.
  readonly body: AsyncIterable<string>;
}

function rowsToText(records: readonly ClassificationExportRecord[]): string {
  return records.map((record) => csvLine(EXPORT_COLUMNS.map((column) => record[column]))).join("");
}

async function* writeFile(
  first: string,
  rest: AsyncGenerator<ClassificationExportRecord[]>,
): AsyncGenerator<string> {
  yield first;
  for await (const records of rest) {
    yield rowsToText(records);
  }
}

@Injectable()
export class ExportService {
  constructor(
    private readonly collection: ClassificationsCollectionService,
    private readonly clock: Clock,
    private readonly limits: ExportLimits,
  ) {}

  // The first chunk is read here, before the caller sends any header, so a failure
  // of the first query is a normal error response. A failure of a later chunk
  // happens while streaming and the caller ends the connection.
  async open(user: AuthenticatedUser, query: ExportClassificationsQuery): Promise<CsvDownload> {
    const scope = await this.collection.openExport(user, query);
    const { maxRows, chunkSize } = this.limits;
    const chunks = scope.chunks(chunkSize, maxRows);
    const firstChunk = await chunks.next();
    const head = CSV_BOM + csvLine(EXPORT_COLUMNS);
    const first = firstChunk.done === true ? head : head + rowsToText(firstChunk.value);
    const date = this.clock.now().toISOString().slice(0, 10);
    return {
      filename: `hs-copilot-classifications-${date}.csv`,
      isTruncated: scope.total > maxRows,
      body: writeFile(first, chunks),
    };
  }
}
